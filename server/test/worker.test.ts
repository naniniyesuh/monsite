import { normalizeCodes, codeAccepted, applyCodes } from "../src/codes.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { FakeD1 } from "./fake-d1.ts";
import { anchorFor, isDue, nextRun, normalizeInterval, tickOf } from "../src/schedule.ts";
import { formatDuration, inQuietHours, localTime } from "../src/messages.ts";
import { makeJwt, resetTokenCache } from "../src/apns.ts";
import { handle, normalizeHost, normalizeImport, normalizeUrl } from "../src/api.ts";
import { dueForTr } from "../src/agent.ts";
import { sha256Hex } from "../src/data.ts";
import { handleBatch, scheduled } from "../src/cron.ts";
import { makeBatches } from "../src/monitor.ts";
import type { CheckJob, Env } from "../src/types.ts";

const T = (iso: string) => Date.parse(iso);

// ---------------------------------------------------------------- zamanlama

test("aralık doğrulama: hazır seçenekler, eski uzun aralıklar 60'a iner", () => {
  for (const n of [2, 3, 5, 15, 30, 60]) assert.equal(normalizeInterval(n), n);
  assert.equal(normalizeInterval(360), 60);
  assert.equal(normalizeInterval(1440), 60);
  for (const n of [0, 1, 4, 7, 10, 4.5]) assert.equal(normalizeInterval(n), null, String(n));
  assert.equal(normalizeInterval("15"), null);
});

test("isDue ve nextRun: saat başına hizalı", () => {
  const added = T("2026-11-19T11:07:20Z");
  const q = anchorFor(15, added);
  assert.ok(!isDue(15, q, tickOf(T("2026-11-19T11:00:00Z"))), "eklenmeden önce planlı kontrol yok");
  for (const hhmm of ["11:15", "11:30", "11:45", "12:00"]) assert.ok(isDue(15, q, tickOf(T(`2026-11-19T${hhmm}:00Z`))), hhmm);
  assert.ok(!isDue(15, q, tickOf(T("2026-11-19T11:16:00Z"))));
  assert.ok(isDue(15, q, tickOf(T("2026-11-19T11:59:45Z"))), "cron gecikmesi/erken tetik toleransı");
  assert.equal(nextRun(15, q, T("2026-11-19T11:15:10Z")) * 60_000, T("2026-11-19T11:30:00Z"));

  const three = anchorFor(3, added);
  for (const hhmm of ["11:09", "11:12", "11:57", "12:00", "12:03"]) assert.ok(isDue(3, three, tickOf(T(`2026-11-19T${hhmm}:00Z`))), hhmm);
  assert.ok(!isDue(3, three, tickOf(T("2026-11-19T11:10:00Z"))));
  assert.equal(nextRun(3, three, T("2026-11-19T11:10:00Z")) * 60_000, T("2026-11-19T11:12:00Z"));

  const two = anchorFor(2, added);
  assert.ok(isDue(2, two, tickOf(T("2026-11-19T11:08:00Z"))));
  assert.ok(!isDue(2, two, tickOf(T("2026-11-19T11:09:00Z"))));
  assert.equal(nextRun(60, anchorFor(60, added), T("2026-11-19T11:07:20Z")) * 60_000, T("2026-11-19T12:00:00Z"));
});

// ---------------------------------------------------------------- mesajlar

test("sessiz saatler ve süre biçimi", () => {
  const tz = "Europe/Istanbul";
  assert.equal(localTime(T("2026-11-19T20:30:00Z"), tz), "23:30");
  assert.ok(inQuietHours(T("2026-11-19T20:30:00Z"), tz, "23:00", "07:00"));
  assert.ok(inQuietHours(T("2026-11-20T03:00:00Z"), tz, "23:00", "07:00"));
  assert.ok(!inQuietHours(T("2026-11-20T05:00:00Z"), tz, "23:00", "07:00"));
  assert.ok(!inQuietHours(T("2026-11-20T05:00:00Z"), tz, null, null));
  assert.equal(formatDuration(30 * 60_000, "tr"), "30 dakika");
  assert.equal(formatDuration(95 * 60_000, "tr"), "1 saat 35 dakika");
  assert.equal(formatDuration(26 * 3_600_000, "en"), "1 day 2 hours");
});

test("normalizeUrl", () => {
  assert.equal(normalizeUrl("alpp.studio"), "https://alpp.studio/");
  assert.equal(normalizeUrl(" http://Example.com/a#x "), "http://example.com/a");
  assert.equal(normalizeUrl("localhost"), null);
  assert.equal(normalizeUrl("192.168.1.1"), null);
  assert.equal(normalizeUrl("ftp://example.com"), null);
  assert.equal(normalizeUrl("https://user:pw@example.com"), null);
});

// ---------------------------------------------------------------- APNs JWT

async function p8Pair() {
  const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const der = new Uint8Array(await crypto.subtle.exportKey("pkcs8", kp.privateKey));
  const b64 = Buffer.from(der).toString("base64").replace(/(.{64})/g, "$1\n");
  return { pem: `-----BEGIN PRIVATE KEY-----\n${b64}\n-----END PRIVATE KEY-----\n`, pub: kp.publicKey };
}

test("APNs JWT ES256 imzası doğrulanıyor", async () => {
  const { pem, pub } = await p8Pair();
  const jwt = await makeJwt(pem, "ABC123DEFG", "TEAM123456", 1_800_000_000);
  const [h, c, s] = jwt.split(".");
  const dec = (x: string) => JSON.parse(Buffer.from(x, "base64url").toString());
  assert.deepEqual(dec(h), { alg: "ES256", kid: "ABC123DEFG" });
  assert.deepEqual(dec(c), { iss: "TEAM123456", iat: 1_800_000_000 });
  const ok = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, pub, Buffer.from(s, "base64url"), new TextEncoder().encode(`${h}.${c}`));
  assert.ok(ok);
});

// ---------------------------------------------------------------- uçtan uca

interface Harness {
  env: Env;
  db: FakeD1;
  pushes: { token: string; host: string; headers: Record<string, string>; body: any }[];
  siteStatus: Map<string, number | "timeout">;
  /** DNS yanıtları: her sorguda sıradaki yanıt döner (GSLB taklidi); yoksa 192.0.2.1 */
  dns: Map<string, string[][]>;
  probes: { host: string; at: number }[];
  fetchFn: (input: string, init?: RequestInit) => Promise<Response>;
  waits: Promise<unknown>[];
  apnsStatus: { code: number; reason?: string };
  apnsByHost?: Record<string, { code: number; reason?: string }>;
  /** Eski testler için: true değilse kontrol/ajan çağrılarından önce paketlerin onay sayısı 1'e indirilir
   *  (ilk başarısız kontrolde kesinti). Kesinti onayı testleri bunu true yapar. */
  realConfirm?: boolean;
}

function fastConfirm(h: Harness) {
  if (!h.realConfirm) h.db.db.prepare("UPDATE packages SET retries = 1 WHERE retries = 5").run();
}

async function harness(): Promise<Harness> {
  resetTokenCache();
  const db = new FakeD1();
  const { pem } = await p8Pair();
  const h: Harness = {
    db, pushes: [], siteStatus: new Map(), dns: new Map(), probes: [], waits: [], apnsStatus: { code: 200 },
    env: { DB: db, APNS_KEY: pem, APNS_KEY_ID: "KEYID12345", APNS_TEAM_ID: "TEAMID1234", APNS_TOPIC: "studio.alpp.monsite", INTERNAL_KEY: "k".repeat(24) },
    fetchFn: async () => new Response(null),
  };
  h.fetchFn = async (input, init) => {
    const u = new URL(input);
    if (u.hostname.endsWith("push.apple.com")) {
      const headers: Record<string, string> = {};
      new Headers(init?.headers).forEach((v, k) => { headers[k] = v; });
      h.pushes.push({ token: u.pathname.split("/").pop() as string, host: u.hostname, headers, body: JSON.parse(String(init?.body)) });
      const st = h.apnsByHost?.[u.hostname] ?? h.apnsStatus;
      return new Response(st.reason ? JSON.stringify({ reason: st.reason }) : null, { status: st.code });
    }
    if (u.hostname === "www.cloudflare.com" && u.pathname === "/cdn-cgi/trace") {
      return new Response("fl=1\nh=www.cloudflare.com\nip=104.0.0.1\ncolo=FRA\nloc=DE\n");
    }
    if (u.hostname === "cloudflare-dns.com") {
      const name = u.searchParams.get("name") as string;
      const list = h.dns.get(name);
      let ips = ["192.0.2.1"];
      if (list) { ips = list.shift() as string[]; list.push(ips); }
      if (u.searchParams.get("type") !== "A") ips = [];
      const Answer = [{ name, type: 5, data: "gslb.example.net." }, ...ips.map((data) => ({ name, type: 1, data }))];
      return Response.json({ Status: 0, Answer });
    }
    h.probes.push({ host: u.hostname, at: Date.now() });
    const s = h.siteStatus.get(u.hostname) ?? 200;
    if (s === "timeout") { const e = new Error("The operation was aborted due to timeout"); e.name = "TimeoutError"; throw e; }
    return new Response("ok", { status: s });
  };
  return h;
}

const DEV = "dev-0001-aaaa";
const SECRET = "s3cr3t_s3cr3t_s3cr3t_s3cr3t";
const AUTH = { authorization: `Bearer ${DEV}.${SECRET}` };

async function call(h: Harness, method: string, path: string, body?: unknown, nowMs = T("2026-11-19T11:07:00Z"), headers: Record<string, string> = AUTH) {
  const req = new Request(`https://api.test${path}`, {
    method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const ctx = { waitUntil: (p: Promise<unknown>) => { h.waits.push(p); } };
  if (!path.startsWith("/v1/packages") || method !== "POST") fastConfirm(h);
  const res = await handle(h.env, req, ctx, { fetchFn: h.fetchFn, retryWaitMs: 0, nowMs });
  await Promise.all(h.waits.splice(0));
  return { status: res.status, json: await res.json() as any };
}

async function tick(h: Harness, iso: string) {
  fastConfirm(h);
  const ctx = { waitUntil: (p: Promise<unknown>) => { h.waits.push(p); } };
  const r = await scheduled(h.env, ctx, T(iso), { fetchFn: h.fetchFn, retryWaitMs: 0 });
  await Promise.all(h.waits.splice(0));
  return r;
}

test("kayıt, kimlik doğrulama ve site ekleme", async () => {
  const h = await harness();
  assert.equal((await call(h, "GET", "/v1/state", undefined, undefined, {})).status, 401);
  assert.equal((await call(h, "POST", "/v1/register", { deviceId: DEV, secret: SECRET }, undefined, {})).status, 201);
  assert.equal((await call(h, "POST", "/v1/register", { deviceId: DEV, secret: SECRET }, undefined, {})).status, 200);
  assert.equal((await call(h, "POST", "/v1/register", { deviceId: DEV, secret: "x".repeat(30) }, undefined, {})).status, 409);
  assert.equal((await call(h, "GET", "/v1/state", undefined, undefined, { authorization: `Bearer ${DEV}.${"y".repeat(30)}` })).status, 401);

  const add = await call(h, "POST", "/v1/sites", { url: "shop.example.com", intervalMin: 15 });
  assert.equal(add.status, 201);
  assert.equal(add.json.url, "https://shop.example.com/");
  assert.equal(add.json.name, "shop.example.com");
  assert.equal(add.json.nextCheckAt, T("2026-11-19T11:15:00Z"));
  assert.equal((await call(h, "POST", "/v1/sites", { url: "https://shop.example.com" })).status, 409);
  assert.equal((await call(h, "POST", "/v1/sites", { url: "not a url" })).status, 400);

  const st = await call(h, "GET", "/v1/state");
  assert.equal(st.json.sites.length, 1);
  assert.equal(st.json.sites[0].status, "up", "ilk kontrol hemen yapıldı");
  assert.equal(h.pushes.length, 0, "unknown → up bildirim göndermez");
});

test("kesinti ve düzelme: bildirimler, olaylar ve geçmiş", async () => {
  const h = await harness();
  await call(h, "POST", "/v1/register", { deviceId: DEV, secret: SECRET }, undefined, {});
  await call(h, "PUT", "/v1/device", { apnsToken: "ab".repeat(32), apnsEnv: "sandbox", lang: "tr", tz: "Europe/Istanbul", retries: 2 });
  const site = (await call(h, "POST", "/v1/sites", { url: "shop.example.com", name: "Mağaza", intervalMin: 15 })).json;

  h.siteStatus.set("shop.example.com", 503);
  const r1 = await tick(h, "2026-11-19T11:15:00Z");
  assert.equal(r1.due, 1);
  assert.equal(h.pushes.length, 1);
  const p = h.pushes[0];
  assert.equal(p.host, "api.sandbox.push.apple.com");
  assert.equal(p.headers["apns-topic"], "studio.alpp.monsite");
  assert.equal(p.headers["apns-push-type"], "alert");
  assert.match(p.headers.authorization, /^bearer [\w-]+\.[\w-]+\.[\w-]+$/);
  assert.equal(p.body.aps.alert.title, "Mağaza erişilemiyor");
  // Tekrar deneme 2: ilk kontrol şüpheli, 30 sn sonraki ikinci kontrol de başarısız → kesinti
  assert.equal(p.body.aps.alert.body, "HTTP 503 · 14:15 itibarıyla 2 kontrolde yanıt alınamadı.");
  assert.equal(p.body.aps.sound, "default");
  assert.equal(p.body.siteId, site.id);

  await tick(h, "2026-11-19T11:30:00Z");
  assert.equal(h.pushes.length, 1, "kesinti sürerken tekrar bildirim yok");

  h.siteStatus.set("shop.example.com", 200);
  await tick(h, "2026-11-19T11:45:00Z");
  assert.equal(h.pushes.length, 2);
  assert.equal(h.pushes[1].body.aps.alert.title, "Mağaza tekrar erişilebilir");
  assert.equal(h.pushes[1].body.aps.alert.body, "Kesinti 30 dakika sürdü.");

  const st = (await call(h, "GET", "/v1/state", undefined, T("2026-11-19T11:50:00Z"))).json;
  const s = st.sites[0];
  assert.equal(s.status, "up");
  assert.equal(s.lastCheckAt, T("2026-11-19T11:45:00Z"));
  assert.equal(s.nextCheckAt, T("2026-11-19T12:00:00Z"));
  assert.deepEqual(s.recent.map((x: number[]) => x[1]), [200, 503, 503, 200]);
  assert.equal(st.lastCronAt, T("2026-11-19T11:45:00Z"));

  const hist = (await call(h, "GET", `/v1/sites/${site.id}/history?days=7`, undefined, T("2026-11-19T11:50:00Z"))).json;
  assert.equal(hist.checks.length, 4);
  assert.deepEqual(hist.events.map((e: any) => e.kind), ["up", "down"]);
});

test("zaman aşımı, sessiz saat, İngilizce ve geçersiz jeton", async () => {
  const h = await harness();
  await call(h, "POST", "/v1/register", { deviceId: DEV, secret: SECRET }, undefined, {});
  await call(h, "PUT", "/v1/device", { apnsToken: "cd".repeat(32), lang: "en", tz: "Europe/Istanbul", retries: 0, quietStart: "00:00", quietEnd: "23:59" });
  await call(h, "POST", "/v1/sites", { url: "api.example.com", intervalMin: 30 });
  h.siteStatus.set("api.example.com", "timeout");
  h.apnsStatus = { code: 410, reason: "Unregistered" };
  await tick(h, "2026-11-19T11:30:00Z");
  assert.equal(h.pushes.length, 1);
  const p = h.pushes[0];
  assert.equal(p.host, "api.push.apple.com");
  assert.equal(p.body.aps.alert.title, "api.example.com is down");
  assert.equal(p.body.aps.alert.body, "Timed out · no response at the 14:30 check.", "tekrar deneme 0 → en az 1: ilk başarısız kontrolde kesinti");
  assert.equal(p.body.aps["interruption-level"], "passive");
  assert.equal(p.body.aps.sound, undefined);
  const dev = h.db.db.prepare("SELECT apns_token FROM devices").get() as { apns_token: string | null };
  assert.equal(dev.apns_token, null, "geçersiz jeton silindi");
});

test("duraklatılan site kontrol edilmez, aralığı gelmeyen site atlanır", async () => {
  const h = await harness();
  await call(h, "POST", "/v1/register", { deviceId: DEV, secret: SECRET }, undefined, {});
  const a = (await call(h, "POST", "/v1/sites", { url: "a.example.com", intervalMin: 15 })).json;
  await call(h, "POST", "/v1/sites", { url: "b.example.com", intervalMin: 60 });
  await call(h, "PATCH", `/v1/sites/${a.id}`, { paused: true });
  assert.equal((await tick(h, "2026-11-19T11:15:00Z")).due, 0);
  assert.equal((await tick(h, "2026-11-19T12:00:00Z")).due, 1);
});

test("gruplara bölme ve kendini çağırma", async () => {
  const h = await harness();
  await call(h, "POST", "/v1/register", { deviceId: DEV, secret: SECRET }, undefined, {});
  await call(h, "PUT", "/v1/device", { retries: 2 });
  for (let i = 0; i < 25; i++) await call(h, "POST", "/v1/sites", { url: `s${i}.example.com`, intervalMin: 15 });
  let selfCalls = 0;
  h.env.SELF = {
    fetch: async (input: Request | string, init?: RequestInit) => {
      selfCalls += 1;
      const req = new Request(typeof input === "string" ? input : input.url, init);
      return handleBatch(h.env, req, { fetchFn: h.fetchFn, retryWaitMs: 0 });
    },
  };
  const before = h.db.count("runs");
  const r = await tick(h, "2026-11-19T11:15:00Z");
  assert.equal(r.due, 25);
  assert.equal(r.batches, 2, "her kontrol tek deneme: site başı maliyet 3 (deneme + DNS + bildirim) → 13'erli gruplar");
  assert.equal(selfCalls, 2);
  assert.equal(h.db.count("runs") - before, 1, "aynı dakikadaki gruplar tek satırda birleşir");
  const st = (await call(h, "GET", "/v1/state", undefined, T("2026-11-19T11:16:00Z"))).json;
  assert.ok(st.sites.every((s: any) => s.lastCheckAt === T("2026-11-19T11:15:00Z")));

  const forbidden = await handleBatch(h.env, new Request("https://x/internal/batch", { method: "POST", body: "{}" }));
  assert.equal(forbidden.status, 403);
});

test("makeBatches maliyet hesabı", () => {
  const job = (retries: number, members = 1) => ({ site: { id: "x" }, pkg: { retries }, members }) as unknown as CheckJob;
  assert.equal(makeBatches(Array.from({ length: 45 }, () => job(0))).length, 4);
  const down = { site: { id: "x", status: "down" }, pkg: { retries: 3 }, members: 1 } as unknown as CheckJob;
  assert.equal(makeBatches(Array.from({ length: 13 }, () => down)).length, 1);
  assert.equal(makeBatches(Array.from({ length: 10 }, () => job(5))).length, 1, "onay sayısı maliyeti artırmaz: her kontrol tek deneme");
  assert.equal(makeBatches(Array.from({ length: 4 }, () => job(2, 20))).length, 4, "kalabalık pakette her site kendi grubunda");
});

test("şimdi kontrol et, test bildirimi, geçmişi ve verileri silme", async () => {
  const h = await harness();
  await call(h, "POST", "/v1/register", { deviceId: DEV, secret: SECRET }, undefined, {});
  const site = (await call(h, "POST", "/v1/sites", { url: "c.example.com" })).json;
  assert.equal((await call(h, "POST", "/v1/push/test")).status, 409, "jeton yokken test bildirimi gönderilemez");
  await call(h, "PUT", "/v1/device", { apnsToken: "ef".repeat(32) });
  const t = await call(h, "POST", "/v1/push/test");
  assert.equal(t.status, 200);
  assert.equal(h.pushes.at(-1)?.body.aps.alert.title, "UpSite test bildirimi");

  h.siteStatus.set("c.example.com", 500);
  // Tekrar deneme 2: ilk başarısız kontrol "şüpheli", ikincisi kesinti
  const first = await call(h, "POST", `/v1/sites/${site.id}/check`, undefined, T("2026-11-19T11:20:00Z"));
  assert.equal(first.json.status, "up");
  assert.equal(first.json.failCount, 1);
  assert.equal(first.json.nextCheckAt, T("2026-11-19T11:20:30Z"));
  const now = await call(h, "POST", `/v1/sites/${site.id}/check`, undefined, T("2026-11-19T11:20:30Z"));
  assert.equal(now.json.status, "down");
  assert.equal(now.json.lastCode, 500);
  assert.equal(now.json.failCount, 0);

  assert.equal((await call(h, "DELETE", "/v1/history")).status, 200);
  assert.equal(h.db.count("runs"), 0);
  assert.equal(h.db.count("events"), 0);
  assert.equal((await call(h, "DELETE", "/v1/device")).status, 200);
  assert.equal(h.db.count("devices"), 0);
  assert.equal(h.db.count("sites"), 0);
});

test("yanlış ortamdaki jeton: diğer ortam denenir, jeton silinmez, sonuç kaydedilir", async () => {
  const h = await harness();
  await call(h, "POST", "/v1/register", { deviceId: DEV, secret: SECRET }, undefined, {});
  // Uygulama "production" dedi ama jeton aslında Xcode (sandbox) jetonu
  await call(h, "PUT", "/v1/device", { apnsToken: "ef".repeat(32), apnsEnv: "production", retries: 0 });
  await call(h, "POST", "/v1/sites", { url: "api.example.com", intervalMin: 5 });
  h.siteStatus.set("api.example.com", 503);
  h.apnsByHost = { "api.push.apple.com": { code: 400, reason: "BadDeviceToken" } };
  await tick(h, "2026-11-19T11:15:00Z");
  assert.deepEqual(h.pushes.map((p) => p.host), ["api.push.apple.com", "api.sandbox.push.apple.com"]);
  const dev = h.db.db.prepare("SELECT apns_token, apns_env, push_result FROM devices").get() as any;
  assert.equal(dev.apns_token, "ef".repeat(32));
  assert.equal(dev.apns_env, "sandbox");
  assert.equal(dev.push_result, "sent");
  const st = (await call(h, "GET", "/v1/state", undefined, T("2026-11-19T11:16:00Z"))).json;
  assert.equal(st.lastPush.result, "sent");

  // Anahtar hatası gibi bir sorun kaydedilir ve Ayarlar'da görünür
  h.apnsByHost = undefined;
  h.apnsStatus = { code: 403, reason: "InvalidProviderToken" };
  const r = await call(h, "POST", "/v1/push/test", {}, T("2026-11-19T11:20:00Z"));
  assert.equal(r.status, 200);
  assert.equal(r.json.reason, "InvalidProviderToken");
  h.env.MIN_APP_BUILD = "4";
  const st2 = (await call(h, "GET", "/v1/state", undefined, T("2026-11-19T11:21:00Z"))).json;
  assert.equal(st2.minBuild, 4);
  assert.equal(st2.lastPush.result, "403 InvalidProviderToken");
});

// ---------------------------------------------------------------- paketler

const DEV2 = "dev-0002-bbbb";
const AUTH2 = { authorization: `Bearer ${DEV2}.${SECRET}` };

test("paket: oluştur, anahtarla katıl, ortak kontrol, kişisel bildirim tercihi", async () => {
  const h = await harness();
  await call(h, "POST", "/v1/register", { deviceId: DEV, secret: SECRET }, undefined, {});
  await call(h, "POST", "/v1/register", { deviceId: DEV2, secret: SECRET }, undefined, {});
  await call(h, "PUT", "/v1/device", { apnsToken: "aa".repeat(32), lang: "tr" });
  await call(h, "PUT", "/v1/device", { apnsToken: "bb".repeat(32), lang: "en" }, undefined, AUTH2);

  const pkg = (await call(h, "POST", "/v1/packages", { name: "Ekip" })).json;
  assert.equal(pkg.name, "Ekip");
  assert.equal(pkg.isOwner, true);
  assert.match(pkg.key, /^[2-9A-HJ-NP-Z]{12}$/);

  const site = (await call(h, "POST", "/v1/sites", { packageId: pkg.id, url: "shop.example.com", intervalMin: 15 })).json;
  assert.equal(site.packageId, pkg.id);

  // Yanlış anahtar, sonra tireli/küçük harfli doğru anahtar
  assert.equal((await call(h, "POST", "/v1/packages/join", { key: "XXXX-XXXX-XXXX" }, undefined, AUTH2)).status, 404);
  const pretty = pkg.key.toLowerCase().replace(/(.{4})(?=.)/g, "$1-");
  const joined = await call(h, "POST", "/v1/packages/join", { key: pretty }, undefined, AUTH2);
  assert.equal(joined.status, 200);
  assert.equal(joined.json.members, 2);
  assert.equal(joined.json.isOwner, false);
  assert.equal((await call(h, "POST", "/v1/packages/join", { key: pkg.key }, undefined, AUTH2)).status, 409);

  // İkinci üyenin eklediği site ilk üyede de görünür
  await call(h, "POST", "/v1/sites", { packageId: pkg.id, url: "api.example.com", intervalMin: 15 }, undefined, AUTH2);
  const st1 = (await call(h, "GET", "/v1/state")).json;
  assert.equal(st1.packages.length, 1);
  assert.equal(st1.packages[0].members, 2);
  assert.deepEqual(st1.sites.map((x: any) => x.url).sort(), ["https://api.example.com/", "https://shop.example.com/"]);

  // İkinci üye bu sitenin kesinti bildirimini kapatır; ilki açık bırakır
  await call(h, "PATCH", `/v1/sites/${site.id}`, { notifyDown: false }, undefined, AUTH2);
  const st2 = (await call(h, "GET", "/v1/state", undefined, undefined, AUTH2)).json;
  assert.equal(st2.sites.find((x: any) => x.id === site.id).notifyDown, false);
  assert.equal((await call(h, "GET", "/v1/state")).json.sites.find((x: any) => x.id === site.id).notifyDown, true);

  // Ortak kontrol: iki site, iki üye → tek tur, site başına bir kontrol
  h.siteStatus.set("shop.example.com", 503);
  h.siteStatus.set("api.example.com", 503);
  const before = h.db.count("runs");
  const r = await tick(h, "2026-11-19T11:15:00Z");
  assert.equal(r.due, 2);
  assert.equal(h.db.count("runs") - before, 1);
  // shop: yalnızca 1. üye; api: iki üye (ikincisi İngilizce)
  const titles = h.pushes.map((p) => `${p.token.slice(0, 2)}:${p.body.aps.alert.title}`).sort();
  assert.deepEqual(titles, ["aa:api.example.com erişilemiyor", "aa:shop.example.com erişilemiyor", "bb:api.example.com is down"]);

  // Paket ayarları ortak: tekrar deneme sayısı
  const patched = (await call(h, "PATCH", `/v1/packages/${pkg.id}`, { retries: 0, timeoutS: 99, name: "Web ekibi" }, undefined, AUTH2)).json;
  assert.equal(patched.retries, 1, "en az 1 kontrol");
  assert.equal(patched.timeoutS, 30);
  assert.equal(patched.name, "Web ekibi");

  // Anahtarı yalnızca sahibi yeniler; eski anahtar geçersiz olur
  assert.equal((await call(h, "POST", `/v1/packages/${pkg.id}/key`, {}, undefined, AUTH2)).status, 403);
  const rotated = (await call(h, "POST", `/v1/packages/${pkg.id}/key`, {})).json;
  assert.notEqual(rotated.key, pkg.key);

  // Sahibi ayrılınca sahiplik diğer üyeye geçer; siteler kalır
  assert.equal((await call(h, "POST", `/v1/packages/${pkg.id}/leave`, {})).status, 200);
  const st3 = (await call(h, "GET", "/v1/state", undefined, undefined, AUTH2)).json;
  assert.equal(st3.packages[0].isOwner, true);
  assert.equal(st3.packages[0].members, 1);
  assert.equal(st3.sites.length, 2);
  assert.equal((await call(h, "GET", "/v1/state")).json.packages.length, 0);

  // Uygulamasını silen son üye: paket ve siteler gider
  assert.equal((await call(h, "DELETE", "/v1/device", undefined, undefined, AUTH2)).status, 200);
  assert.equal(h.db.count("packages"), 0);
  assert.equal(h.db.count("sites"), 0);
});

test("paket sınırları ve yönetici ekranı", async () => {
  const h = await harness();
  h.env.MAX_PACKAGES_PER_DEVICE = "2";
  h.env.MAX_MEMBERS = "1";
  await call(h, "POST", "/v1/register", { deviceId: DEV, secret: SECRET }, undefined, {});
  await call(h, "POST", "/v1/register", { deviceId: DEV2, secret: SECRET }, undefined, {});
  const a = (await call(h, "POST", "/v1/packages", { name: "A" })).json;
  await call(h, "POST", "/v1/packages", {});
  assert.equal((await call(h, "POST", "/v1/packages", { name: "C" })).status, 403);
  assert.equal((await call(h, "POST", "/v1/packages/join", { key: a.key }, undefined, AUTH2)).status, 403, "üye sınırı");
  await call(h, "POST", "/v1/sites", { packageId: a.id, url: "alpp.studio" });

  assert.equal((await call(h, "GET", "/v1/admin")).status, 403);
  h.env.ADMIN_DEVICE_IDS = `x, ${DEV}`;
  assert.equal((await call(h, "GET", "/v1/state")).json.isAdmin, true);
  const adm = (await call(h, "GET", "/v1/admin")).json;
  assert.equal(adm.totals.packages, 2);
  assert.equal(adm.totals.devices, 2);
  assert.deepEqual(adm.packages.map((p: any) => p.name).sort(), ["A", "Sitelerim"]);
  assert.equal(adm.packages.find((p: any) => p.name === "A").sites[0].url, "https://alpp.studio/");
  assert.deepEqual(adm.log.map((l: any) => l.kind), ["created", "created"]);

  assert.equal((await call(h, "DELETE", `/v1/packages/${a.id}`)).status, 200);
  const adm2 = (await call(h, "GET", "/v1/admin")).json;
  assert.equal(adm2.log[0].kind, "deleted");
  assert.equal(adm2.log[0].text, "A");
});

test("geçiş 0003: mevcut siteler kişisel pakete taşınır, geçmiş ve tercihler korunur", async () => {
  const db = new FakeD1({ before: "0003" });
  db.db.exec(`
    INSERT INTO devices (id, secret_hash, lang, retries, timeout_s, created_at, last_seen) VALUES ('d1', 'h', 'tr', 1, 20, 1, 1), ('d2', 'h', 'en', 2, 15, 2, 2), ('d3', 'h', 'tr', 2, 15, 3, 3);
    INSERT INTO sites (id, device_id, url, name, interval_min, anchor_min, notify_down, notify_up, created_at) VALUES
      ('s1', 'd1', 'https://a.com/', 'a', 15, 0, 1, 0, 1), ('s2', 'd1', 'https://b.com/', 'b', 5, 0, 1, 1, 1), ('s3', 'd2', 'https://c.com/', 'c', 60, 0, 1, 1, 1);
    INSERT INTO runs (device_id, at_min, data) VALUES ('d1', 100, '{"s1":200,"s2":503}'), ('d2', 100, '{"s3":200}');
  `);
  db.migrate((f) => f >= "0003");
  const pk = db.db.prepare("SELECT id, name, owner_id, retries, timeout_s, length(join_key) AS kl FROM packages ORDER BY id").all() as any[];
  assert.deepEqual(pk.map((p) => [p.id, p.name, p.owner_id, p.retries, p.timeout_s, p.kl]), [
    ["p-d1", "Sitelerim", "d1", 5, 20, 12], ["p-d2", "My sites", "d2", 5, 15, 12],
  ], "sitesi olmayan d3 için paket yok (0009: tekrar deneme en az 5)");
  assert.equal(db.count("members"), 2);
  assert.deepEqual((db.db.prepare("SELECT package_id FROM sites ORDER BY id").all() as any[]).map((r) => r.package_id), ["p-d1", "p-d1", "p-d2"]);
  assert.deepEqual(db.db.prepare("SELECT site_id, notify_down, notify_up FROM site_prefs").all().map((r: any) => ({ ...r })), [{ site_id: "s1", notify_down: 1, notify_up: 0 }]);
  assert.deepEqual((db.db.prepare("SELECT package_id FROM runs ORDER BY package_id").all() as any[]).map((r) => r.package_id), ["p-d1", "p-d2"]);
  assert.equal(db.count("admin_log"), 2);
  // Cihaz silinince ortak paketteki siteleri artık otomatik silinmez (CASCADE kalktı)
  db.db.exec("DELETE FROM devices WHERE id = 'd1'");
  assert.equal(db.count("sites"), 3);
});

test("çözülen IP ve GSLB dağılımı", async () => {
  const h = await harness();
  await call(h, "POST", "/v1/register", { deviceId: DEV, secret: SECRET }, undefined, {});
  h.dns.set("gslb.example.com", [["198.51.100.1"], ["203.0.113.7"], ["198.51.100.1"], ["198.51.100.1"], ["203.0.113.7"]]);
  const site = (await call(h, "POST", "/v1/sites", { url: "gslb.example.com", intervalMin: 15 })).json;
  // Siteyi eklerken yapılan ilk kontrol 1. yanıtı aldı; dört kez "şimdi kontrol et".
  const seen: string[][] = [];
  for (let i = 0; i < 4; i++) {
    const r = await call(h, "POST", `/v1/sites/${site.id}/check`, undefined, T("2026-11-19T11:20:00Z") + i * 1000);
    seen.push(r.json.ips);
  }
  assert.deepEqual(seen, [["203.0.113.7"], ["198.51.100.1"], ["198.51.100.1"], ["203.0.113.7"]], "her kontrolde o anki yanıt");
  const hist = (await call(h, "GET", `/v1/sites/${site.id}/history?days=7`, undefined, T("2026-11-19T11:21:00Z"))).json;
  assert.deepEqual(hist.ips, [{ ip: "198.51.100.1", hits: 3 }, { ip: "203.0.113.7", hits: 2 }]);
  const st = (await call(h, "GET", "/v1/state", undefined, T("2026-11-19T11:21:00Z"))).json;
  assert.deepEqual(st.sites[0].ips, ["203.0.113.7"]);

  // Birden fazla A kaydı sırasıyla döner; dağılımda ilk IP sayılır.
  h.dns.set("gslb.example.com", [["203.0.113.7", "198.51.100.1"]]);
  const multi = (await call(h, "POST", `/v1/sites/${site.id}/check`, undefined, T("2026-11-19T11:22:00Z"))).json;
  assert.deepEqual(multi.ips, ["203.0.113.7", "198.51.100.1"]);

  assert.equal((await call(h, "DELETE", `/v1/sites/${site.id}`)).status, 200);
  assert.equal(h.db.count("ip_hits"), 0, "site silinince IP sayaçları da silinir");
});

test("kesinti onayı: 5 kontrol 30 sn arayla (≈2 dk), tek bildirim; kesintide 30 sn'de bir", async () => {
  const h = await harness();
  h.realConfirm = true;
  await call(h, "POST", "/v1/register", { deviceId: DEV, secret: SECRET }, undefined, {});
  await call(h, "PUT", "/v1/device", { apnsToken: "ab".repeat(32), lang: "tr", tz: "Europe/Istanbul" });
  const pkg = (await call(h, "POST", "/v1/packages", { name: "P" })).json;
  assert.equal(pkg.retries, 5, "varsayılan 5 kontrol");
  const site = (await call(h, "POST", "/v1/sites", { packageId: pkg.id, url: "slow.example.com", name: "Saatlik", intervalMin: 60 })).json;

  h.siteStatus.set("slow.example.com", 502);
  h.probes = [];
  const r1 = await tick(h, "2026-11-19T12:00:00Z");
  assert.equal(r1.due, 1);
  assert.equal(h.probes.length, 2, "dakika başı + 30. saniye, her biri tek deneme");
  assert.equal(h.pushes.length, 0, "henüz şüpheli");
  let st = (await call(h, "GET", "/v1/state", undefined, T("2026-11-19T12:00:40Z"))).json;
  assert.equal(st.sites[0].status, "up");
  assert.equal(st.sites[0].failCount, 2);
  assert.equal(st.sites[0].failSince, T("2026-11-19T12:00:00Z"));
  assert.equal(st.sites[0].nextCheckAt, T("2026-11-19T12:01:00Z"), "şüpheli: 30 sn içinde yeniden");

  // Sıklık 1 saat olsa da şüpheliyken her 30 sn'de bakılır: 3. ve 4. kontrol
  await tick(h, "2026-11-19T12:01:00Z");
  assert.equal(h.pushes.length, 0);
  // 5. kontrol (12:02) başarısız → kesinti, tek bildirim
  h.probes = [];
  await tick(h, "2026-11-19T12:02:00Z");
  assert.equal(h.pushes.length, 1);
  assert.equal(h.pushes[0].body.aps.alert.title, "Saatlik erişilemiyor");
  assert.equal(h.pushes[0].body.aps.alert.body, "HTTP 502 · 15:00–15:02 arası 5 kontrolde yanıt alınamadı.");
  const ev1 = h.db.db.prepare("SELECT at, kind FROM events").all() as { at: number; kind: string }[];
  assert.deepEqual(ev1.map((e) => [e.kind, e.at]), [["down", T("2026-11-19T12:02:00Z")]]);
  assert.equal(h.probes.length, 2, "kesintide de dakika başı + 30. saniye");
  assert.equal(h.pushes.length, 1, "kesinti sürerken tekrar bildirim yok");

  // 12:03 dakika başı hâlâ kapalı, 30. saniyede düzeliyor
  let calls = 0;
  const base = h.fetchFn;
  h.fetchFn = async (input, init) => {
    const res = await base(input, init);
    if (new URL(input).hostname === "slow.example.com" && ++calls === 1) h.siteStatus.set("slow.example.com", 200);
    return res;
  };
  await tick(h, "2026-11-19T12:03:00Z");
  assert.equal(h.pushes.length, 2);
  assert.equal(h.pushes[1].body.aps.alert.title, "Saatlik tekrar erişilebilir");
  assert.equal(h.pushes[1].body.aps.alert.body, "Kesinti 2 dakika sürdü.");

  // Düzeldikten sonra normal sıklığa döner, sayaç sıfırlandı
  h.fetchFn = base;
  assert.equal((await tick(h, "2026-11-19T12:04:00Z")).due, 0);
  st = (await call(h, "GET", "/v1/state", undefined, T("2026-11-19T12:04:10Z"))).json;
  assert.equal(st.sites[0].failCount, 0);
  assert.equal(st.sites[0].nextCheckAt, T("2026-11-19T13:00:00Z"));
  assert.equal(site.intervalMin, 60);
});

test("kısa aksama bildirim üretmez: onaydan önce başarılı kontrol şüpheyi kaldırır", async () => {
  const h = await harness();
  h.realConfirm = true;
  await call(h, "POST", "/v1/register", { deviceId: DEV, secret: SECRET }, undefined, {});
  await call(h, "PUT", "/v1/device", { apnsToken: "ab".repeat(32) });
  const pkg = (await call(h, "POST", "/v1/packages", { name: "P" })).json;
  await call(h, "POST", "/v1/sites", { packageId: pkg.id, url: "blip.example.com", intervalMin: 15 });
  h.siteStatus.set("blip.example.com", 503);
  await tick(h, "2026-11-19T11:15:00Z");
  await tick(h, "2026-11-19T11:16:00Z");
  let st = (await call(h, "GET", "/v1/state", undefined, T("2026-11-19T11:16:40Z"))).json;
  assert.equal(st.sites[0].failCount, 4);
  h.siteStatus.set("blip.example.com", 200);
  await tick(h, "2026-11-19T11:17:00Z");
  assert.equal(h.pushes.length, 0);
  assert.equal(h.db.count("events"), 0);
  st = (await call(h, "GET", "/v1/state", undefined, T("2026-11-19T11:17:40Z"))).json;
  assert.equal(st.sites[0].status, "up");
  assert.equal(st.sites[0].failCount, 0);
  assert.equal(st.sites[0].nextCheckAt, T("2026-11-19T11:30:00Z"));
});

test("uzun süren kontrol bir sonraki dakikayla çakışırsa tek bildirim", async () => {
  const h = await harness();
  await call(h, "POST", "/v1/register", { deviceId: DEV, secret: SECRET }, undefined, {});
  await call(h, "PUT", "/v1/device", { apnsToken: "ab".repeat(32), retries: 2 });
  await call(h, "POST", "/v1/sites", { url: "lap.example.com", intervalMin: 2 });
  h.siteStatus.set("lap.example.com", 500);
  const ctx = { waitUntil: (p: Promise<unknown>) => { h.waits.push(p); } };
  const opts = { fetchFn: h.fetchFn, retryWaitMs: 0, outageRecheckMs: 0 };
  // Önceki dakikanın kontrolü bitmeden yenisi başladı: ikisi de siteyi "açık" okudu, ikisi de kapalı buldu.
  await Promise.all([
    scheduled(h.env, ctx, T("2026-11-19T11:16:00Z"), opts),
    scheduled(h.env, ctx, T("2026-11-19T11:16:00Z") + 1000, opts),
  ]);
  await Promise.all(h.waits.splice(0));
  assert.equal(h.pushes.length, 1);
  assert.equal(h.db.count("events"), 1);
});

test("alan adı ayrıştırma (dosyadan toplu ekleme)", () => {
  assert.equal(normalizeHost("https://www.Example.com/a/b?c=1#x"), "www.example.com");
  assert.equal(normalizeHost("  shop.example.com.  "), "shop.example.com");
  assert.equal(normalizeHost("http://user:pw@api.example.com:8443/x"), "api.example.com");
  assert.equal(normalizeHost("*.example.org"), "example.org");
  assert.equal(normalizeHost("example.com, açıklama"), "example.com");
  assert.equal(normalizeHost("bücher.de"), "xn--bcher-kva.de");
  for (const bad of ["", "# yorum", "localhost", "10.0.0.1", "intranet", "foo..com", "printer.local"]) assert.equal(normalizeHost(bad), null, bad);
});

test("paket izleme anahtarı ve dosyadan toplu ekleme", async () => {
  const h = await harness();
  h.env.MAX_MONITORED_PER_PACKAGE = "3";
  await call(h, "POST", "/v1/register", { deviceId: DEV, secret: SECRET }, undefined, {});
  await call(h, "PUT", "/v1/device", { apnsToken: "aa".repeat(32) });

  // İzlemesi kapalı paket: büyük liste eklenebilir, hiçbiri kontrol edilmez
  const pkg = (await call(h, "POST", "/v1/packages", { name: "Alan adları", monitoring: false })).json;
  assert.equal(pkg.monitoring, false);
  const lines = ["# kurum siteleri", "https://a.example.com/x", "b.example.com", "B.EXAMPLE.COM", "c.example.com:443", "olmaz", "", "d.example.com", "e.example.com"];
  const imp = await call(h, "POST", `/v1/packages/${pkg.id}/sites`, { domains: lines, intervalMin: 15 });
  assert.equal(imp.status, 200);
  assert.deepEqual(imp.json, { added: 5, duplicates: 1, invalid: 1, overLimit: 0 });
  // Yol içeren satır tam adresiyle eklendi; yalnızca alan adı olan satır ondan ayrı bir site
  const again = (await call(h, "POST", `/v1/packages/${pkg.id}/sites`, { domains: ["b.example.com", "f.example.com"] })).json;
  assert.deepEqual(again, { added: 1, duplicates: 1, invalid: 0, overLimit: 0 });

  const st = (await call(h, "GET", "/v1/state")).json;
  assert.equal(st.packages[0].monitoring, false);
  assert.equal(st.packages[0].sites, 6);
  assert.ok(st.sites.every((s: any) => s.monitored === false));
  assert.equal(st.sites.find((s: any) => s.url === "https://a.example.com/x").name, "a.example.com/x");
  assert.equal(st.sites.find((s: any) => s.url === "https://c.example.com/").name, "c.example.com");

  for (const host of ["a", "b", "c", "d", "e", "f"]) h.siteStatus.set(`${host}.example.com`, 503);
  const r = await tick(h, "2026-11-19T12:00:00Z");
  assert.equal(r.due, 0, "izleme kapalı: kontrol yok");
  assert.equal(h.pushes.length, 0);
  const one = st.sites[0];
  assert.equal((await call(h, "POST", `/v1/sites/${one.id}/check`, {})).status, 409);

  // 6 site > 3: izleme açılamaz
  const no = await call(h, "PATCH", `/v1/packages/${pkg.id}`, { monitoring: true });
  assert.equal(no.status, 403);
  assert.equal(no.json.error, "monitor-limit");

  // İzlemesi açık pakete sınırı aşan toplu ekleme reddedilir
  const mon = (await call(h, "POST", "/v1/packages", { name: "İzlenen" })).json;
  assert.equal(mon.monitoring, true);
  const over = await call(h, "POST", `/v1/packages/${mon.id}/sites`, { domains: ["x1.example.com", "x2.example.com", "x3.example.com", "x4.example.com"] });
  assert.equal(over.status, 403);
  assert.equal(over.json.error, "monitor-limit");
  assert.equal((await call(h, "POST", `/v1/packages/${mon.id}/sites`, { domains: ["x1.example.com", "x2.example.com"], intervalMin: 15 })).json.added, 2);

  // Kapatınca kontrol durur, açınca durumlar sıfırlanıp yeniden başlar
  h.siteStatus.set("x1.example.com", 503);
  h.siteStatus.set("x2.example.com", 200);
  assert.equal((await tick(h, "2026-11-19T12:15:00Z")).due, 2);
  assert.equal(h.pushes.length, 1, "x1 erişilemiyor bildirimi");
  const off = (await call(h, "PATCH", `/v1/packages/${mon.id}`, { monitoring: false })).json;
  assert.equal(off.monitoring, false);
  assert.equal((await tick(h, "2026-11-19T12:30:00Z")).due, 0);
  const on = await call(h, "PATCH", `/v1/packages/${mon.id}`, { monitoring: true });
  assert.equal(on.status, 200);
  const st2 = (await call(h, "GET", "/v1/state")).json;
  assert.ok(st2.sites.filter((s: any) => s.packageId === mon.id).every((s: any) => s.status === "unknown" && s.monitored));
  h.siteStatus.set("x1.example.com", 200);
  await tick(h, "2026-11-19T12:45:00Z");
  assert.equal(h.pushes.length, 1, "açılışta sahte 'düzeldi' bildirimi yok");

  const adm = h.db.db.prepare("SELECT kind, text FROM admin_log WHERE kind = 'imported' ORDER BY id").all() as any[];
  assert.deepEqual(adm.map((a) => a.text), ["Alan adları · 5", "Alan adları · 1", "İzlenen · 2"]);
});


// ---------------------------------------------------------------- 2.3.1

test("dosyadan ekleme: yol içeren satırda tam adres korunur", () => {
  assert.equal(normalizeImport("ornek.gov.tr"), "https://ornek.gov.tr/");
  assert.equal(normalizeImport("https://Ornek.gov.tr/"), "https://ornek.gov.tr/");
  assert.equal(normalizeImport("ornek.gov.tr/portal/giris"), "https://ornek.gov.tr/portal/giris");
  assert.equal(normalizeImport("http://ornek.gov.tr/a?b=1#x"), "http://ornek.gov.tr/a?b=1");
  assert.equal(normalizeImport("https://ornek.gov.tr:8443/x, açıklama"), "https://ornek.gov.tr/x");
  assert.equal(normalizeImport("http://ornek.gov.tr"), "https://ornek.gov.tr/", "yalnızca alan adı: sertifika için https");
  assert.equal(normalizeImport("ornek.gov.tr/o'neil"), "https://ornek.gov.tr/o'neil");
  assert.equal(normalizeImport("bücher.de/kitap"), "https://xn--bcher-kva.de/kitap");
  for (const bad of ["", "# yorum", "localhost/x", "10.0.0.1/a", "olmaz"]) assert.equal(normalizeImport(bad), null, bad);
});

test("dosyadan ekleme: tırnak içeren yol güvenle yazılır", async () => {
  const h = await harness();
  await call(h, "POST", "/v1/register", { deviceId: DEV, secret: SECRET }, undefined, {});
  const pkg = (await call(h, "POST", "/v1/packages", { name: "Liste", monitoring: false })).json;
  const r = (await call(h, "POST", `/v1/packages/${pkg.id}/sites`, { domains: ["a.example.com/o'neil", "a.example.com/x');DROP TABLE sites;--"] })).json;
  assert.equal(r.added, 2);
  assert.equal(h.db.count("sites"), 2);
  const urls = (h.db.db.prepare("SELECT url FROM sites ORDER BY url").all() as { url: string }[]).map((x) => x.url);
  assert.ok(urls.includes("https://a.example.com/o'neil"));
});

const AGENT = "f".repeat(64);
async function agentCall(h: Harness, method: string, path: string, body: unknown, iso: string, token = AGENT) {
  return call(h, method, path, body, T(iso), { authorization: `Bearer ${token}`, "x-agent-version": "1.0" });
}

test("Türkiye kontrol noktası: geçiş, sahiplenme, ana durum, yurt dışı bilgisi, internet sorunu", async () => {
  const h = await harness();
  h.env.AGENT_TOKEN_SHA256 = await sha256Hex(AGENT);
  await call(h, "POST", "/v1/register", { deviceId: DEV, secret: SECRET }, undefined, {});
  await call(h, "PUT", "/v1/device", { apnsToken: "ab".repeat(32), lang: "tr", tz: "Europe/Istanbul" });
  // Yurt dışına kapalı site: Cloudflare'den 403
  h.siteStatus.set("geo.example.com", 403);
  const geo = (await call(h, "POST", "/v1/sites", { url: "geo.example.com", name: "Kurum", intervalMin: 5 })).json;
  const shop = (await call(h, "POST", "/v1/sites", { url: "shop.example.com", intervalMin: 15 })).json;
  // Ajan henüz bağlanmadı: eski düzen (Cloudflare ana durum)
  await tick(h, "2026-11-19T11:10:00Z");
  assert.equal(h.pushes.length, 1, "ajan yokken Cloudflare kesintisi bildirildi");
  let st = (await call(h, "GET", "/v1/state", undefined, T("2026-11-19T11:10:30Z"))).json;
  assert.equal(st.probe.mode, "global");
  assert.equal(st.sites[0].abroad, null);

  // Yetkisiz ajan
  assert.equal((await agentCall(h, "GET", "/v1/agent/jobs", undefined, "2026-11-19T11:11:00Z", "0".repeat(64))).status, 401);
  assert.equal((await call(h, "GET", "/v1/agent/jobs", undefined, T("2026-11-19T11:11:00Z"), AUTH)).status, 401);

  // İlk bağlantı: ana durum Türkiye'ye geçer, durumlar sıfırlanır, Cloudflare durumu yurt dışına taşınır
  const j1 = (await agentCall(h, "GET", "/v1/agent/jobs", undefined, "2026-11-19T11:11:00Z")).json;
  assert.deepEqual(j1.jobs.map((j: any) => j.url).sort(), ["https://geo.example.com/", "https://shop.example.com/"]);
  assert.deepEqual(j1.jobs.map((j: any) => [j.retries, j.rounds]), [[0, 1], [0, 1]], "her kontrol tek deneme");
  assert.equal((await agentCall(h, "GET", "/v1/agent/jobs", undefined, "2026-11-19T11:11:05Z")).json.jobs.length, 0, "sahiplenilen iş tekrar verilmez");
  st = (await call(h, "GET", "/v1/state", undefined, T("2026-11-19T11:11:06Z"))).json;
  assert.equal(st.probe.mode, "tr");
  assert.equal(st.probe.online, true);
  const g = st.sites.find((x: any) => x.id === geo.id);
  assert.equal(g.status, "unknown");
  assert.equal(g.abroad.status, "down");

  // Türkiye'den ikisi de açık: bilinmiyor → açık, bildirim yok ("düzeldi" yanlış alarmı gitmez)
  const res = await agentCall(h, "POST", "/v1/agent/results", { net: { ok: true }, results: [
    { id: geo.id, ok: true, code: 200, attempts: 1, ips: ["198.51.100.7"], ms: 120 },
    { id: shop.id, ok: true, code: 200, attempts: 1 },
    { id: "bogus-id-0000", ok: false },
  ] }, "2026-11-19T11:11:08Z");
  assert.deepEqual(res.json, { accepted: 2, changes: 2 });
  assert.equal(h.pushes.length, 1);
  st = (await call(h, "GET", "/v1/state", undefined, T("2026-11-19T11:11:10Z"))).json;
  assert.equal(st.sites.find((x: any) => x.id === geo.id).status, "up");
  assert.deepEqual(st.sites.find((x: any) => x.id === geo.id).ips, ["198.51.100.7"]);

  // Cron artık yalnızca yurt dışı kontrolü yapar: geo yurt dışından kapalı ama bildirim yok, ana durum açık
  h.probes = [];
  await tick(h, "2026-11-19T11:15:00Z");
  assert.equal(h.pushes.length, 1);
  assert.ok(h.probes.length >= 2, "yurt dışı kontrolleri yapıldı");
  st = (await call(h, "GET", "/v1/state", undefined, T("2026-11-19T11:15:10Z"))).json;
  const g2 = st.sites.find((x: any) => x.id === geo.id);
  assert.equal(g2.status, "up");
  assert.equal(g2.abroad.status, "down");
  assert.equal(g2.abroad.code, 403);

  // Planlı kontrol: 11:15'te ikisi de sırada
  const j2 = (await agentCall(h, "GET", "/v1/agent/jobs", undefined, "2026-11-19T11:15:02Z")).json;
  assert.equal(j2.jobs.length, 2);
  // Ajanın kendi interneti gitti: sonuçlar uygulanmaz, işler yeniden verilir
  const bad = await agentCall(h, "POST", "/v1/agent/results", { net: { ok: false }, results: j2.jobs.map((j: any) => ({ id: j.id, ok: false, error: "timeout" })) }, "2026-11-19T11:15:40Z");
  assert.deepEqual(bad.json, { accepted: 0, discarded: 2 });
  assert.equal(h.pushes.length, 1, "internet sorunu yanlış alarm üretmez");
  assert.equal(h.db.count("events"), 1, "yalnızca ajan öncesi Cloudflare olayı");
  const j3 = (await agentCall(h, "GET", "/v1/agent/jobs", undefined, "2026-11-19T11:15:45Z")).json;
  assert.equal(j3.jobs.length, 0, "aynı dakikanın planlı kontrolü bir kez");

  // Türkiye'den gerçek kesinti (paketin onay sayısı 2): ilk başarısızlık şüpheli, 30 sn sonra ikincisi kesinti
  const j4 = (await agentCall(h, "GET", "/v1/agent/jobs", undefined, "2026-11-19T11:20:01Z")).json;
  assert.deepEqual(j4.jobs.map((j: any) => j.id), [geo.id]);
  await agentCall(h, "POST", "/v1/agent/results", { net: { ok: true }, results: [{ id: geo.id, ok: false, code: 502 }] }, "2026-11-19T11:20:20Z");
  assert.equal(h.pushes.length, 1, "henüz şüpheli");
  assert.equal((await agentCall(h, "GET", "/v1/agent/jobs", undefined, "2026-11-19T11:20:40Z")).json.jobs.length, 0, "30 sn dolmadı");
  const j5 = (await agentCall(h, "GET", "/v1/agent/jobs", undefined, "2026-11-19T11:20:51Z")).json;
  assert.deepEqual(j5.jobs.map((j: any) => [j.id, j.retries, j.rounds]), [[geo.id, 0, 1]]);
  await agentCall(h, "POST", "/v1/agent/results", { net: { ok: true }, results: [{ id: geo.id, ok: false, code: 502 }] }, "2026-11-19T11:20:55Z");
  assert.equal(h.pushes.length, 2);
  assert.equal(h.pushes[1].body.aps.alert.title, "Kurum erişilemiyor (İstanbul)");
  assert.equal(h.pushes[1].body.aps.alert.body, "HTTP 502 · 14:20 itibarıyla 2 kontrolde yanıt alınamadı.");
  const j6 = (await agentCall(h, "GET", "/v1/agent/jobs", undefined, "2026-11-19T11:21:26Z")).json;
  assert.deepEqual(j6.jobs.map((j: any) => j.id), [geo.id], "kesintide 30 sn'de bir");
  await agentCall(h, "POST", "/v1/agent/results", { net: { ok: true }, results: [{ id: geo.id, ok: true, code: 200 }] }, "2026-11-19T11:21:30Z");
  assert.equal(h.pushes.length, 3);
  assert.equal(h.pushes[2].body.aps.alert.title, "Kurum tekrar erişilebilir (İstanbul)");

  // Şimdi kontrol et: ajana iletilir
  const chk = (await call(h, "POST", `/v1/sites/${shop.id}/check`, {}, T("2026-11-19T11:22:00Z"))).json;
  assert.equal(chk.checkPending, true);
  assert.deepEqual((await agentCall(h, "GET", "/v1/agent/jobs", undefined, "2026-11-19T11:22:03Z")).json.jobs.map((j: any) => j.id), [shop.id]);
});

test("Türkiye kontrol noktası çevrimdışı: yöneticilere bir kez haber, geri gelince tekrar", async () => {
  const h = await harness();
  h.env.AGENT_TOKEN_SHA256 = await sha256Hex(AGENT);
  h.env.ADMIN_DEVICE_IDS = DEV;
  await call(h, "POST", "/v1/register", { deviceId: DEV, secret: SECRET }, undefined, {});
  await call(h, "PUT", "/v1/device", { apnsToken: "ab".repeat(32), lang: "tr" });
  await call(h, "POST", "/v1/sites", { url: "shop.example.com", intervalMin: 15 });
  await agentCall(h, "GET", "/v1/agent/jobs", undefined, "2026-11-19T11:10:00Z");
  await tick(h, "2026-11-19T11:12:00Z");
  assert.equal(h.pushes.length, 0);
  await tick(h, "2026-11-19T11:14:00Z");
  assert.equal(h.pushes.length, 1);
  assert.equal(h.pushes[0].body.aps.alert.title, "Türkiye kontrol noktası çevrimdışı");
  await tick(h, "2026-11-19T11:15:00Z");
  assert.equal(h.pushes.length, 1, "bir kez");
  let st = (await call(h, "GET", "/v1/state", undefined, T("2026-11-19T11:15:10Z"))).json;
  assert.equal(st.probe.online, false);
  await agentCall(h, "GET", "/v1/agent/jobs", undefined, "2026-11-19T11:16:00Z");
  assert.equal(h.pushes.length, 2);
  assert.equal(h.pushes[1].body.aps.alert.title, "Türkiye kontrol noktası yeniden çevrimiçi");
  st = (await call(h, "GET", "/v1/state", undefined, T("2026-11-19T11:16:10Z"))).json;
  assert.equal(st.probe.online, true);
});

test("dueForTr: planlı, bilinmeyen, kesinti ve sahiplenme", () => {
  const now = T("2026-11-19T11:15:20Z");
  const mk = (over: Record<string, unknown>) => ({ site: { id: "s", interval_min: 15, anchor_min: 0, status: "up", tr_at: now - 60_000, tr_tick: 0, tr_claim: 0, tr_force: 0, ...over }, pkg: {}, members: 1 }) as unknown as CheckJob;
  assert.equal(dueForTr([mk({})], now).due.length, 1, "11:15 planlı");
  assert.equal(dueForTr([mk({ tr_tick: Math.floor(now / 60_000) })], now).due.length, 0, "bu dakika yapıldı");
  assert.equal(dueForTr([mk({ interval_min: 60 })], now).due.length, 0);
  assert.equal(dueForTr([mk({ interval_min: 60, status: "down", tr_at: now - 31_000 })], now).due.length, 1);
  assert.equal(dueForTr([mk({ interval_min: 60, status: "down", tr_at: now - 10_000 })], now).due.length, 0);
  assert.equal(dueForTr([mk({ interval_min: 60, status: "unknown", tr_at: null })], now).due.length, 1);
  assert.equal(dueForTr([mk({ tr_claim: now + 1000 })], now).due.length, 0, "sahiplenilmiş");
  assert.equal(dueForTr([mk({ interval_min: 60, tr_force: 1 })], now).due.length, 1);
  assert.equal(dueForTr([mk({ interval_min: 60, fail_count: 2, tr_at: now - 31_000 })], now).due.length, 1, "şüpheli: 30 sn'de bir");
  assert.equal(dueForTr([mk({ interval_min: 60, fail_count: 2, tr_at: now - 10_000 })], now).due.length, 0);
});

test("bakım modu: bakımdaki kesinti ve düzelme yutulur, sonrası doğru değerlendirilir", async () => {
  const h = await harness();
  await call(h, "POST", "/v1/register", { deviceId: DEV, secret: SECRET }, undefined, {});
  await call(h, "POST", "/v1/register", { deviceId: DEV2, secret: SECRET }, undefined, {});
  await call(h, "PUT", "/v1/device", { apnsToken: "aa".repeat(32), lang: "tr" });
  await call(h, "PUT", "/v1/device", { apnsToken: "bb".repeat(32), lang: "tr" }, undefined, AUTH2);
  const pkg = (await call(h, "POST", "/v1/packages", { name: "Kurum" })).json;
  await call(h, "POST", "/v1/packages/join", { key: pkg.key }, undefined, AUTH2);
  await call(h, "POST", "/v1/sites", { packageId: pkg.id, url: "a.example.com", intervalMin: 5 });
  await call(h, "POST", "/v1/sites", { packageId: pkg.id, url: "b.example.com", intervalMin: 5 });

  // İkinci üye bakımı açar: tüm üyeler için geçerli
  const on = (await call(h, "PATCH", `/v1/packages/${pkg.id}`, { maintenance: true }, T("2026-11-19T11:08:00Z"), AUTH2)).json;
  assert.equal(on.maintenance, true);
  assert.equal(on.maintenanceSince, T("2026-11-19T11:08:00Z"));
  let st = (await call(h, "GET", "/v1/state", undefined, T("2026-11-19T11:08:10Z"))).json;
  assert.equal(st.packages[0].maintenance, true);

  h.siteStatus.set("a.example.com", 503);
  h.siteStatus.set("b.example.com", 503);
  await tick(h, "2026-11-19T11:10:00Z");
  assert.equal(h.pushes.length, 0, "bakımda kesinti bildirimi yok");
  h.siteStatus.set("b.example.com", 200);
  await tick(h, "2026-11-19T11:15:00Z");
  assert.equal(h.pushes.length, 0, "bakımda düzelme bildirimi yok");
  st = (await call(h, "GET", "/v1/state", undefined, T("2026-11-19T11:15:10Z"))).json;
  assert.equal(st.sites.find((x: any) => x.url === "https://a.example.com/").status, "down", "durum yine de görünür");

  // Bakım kapatıldı: 5 dakika daha sessiz
  const off = (await call(h, "PATCH", `/v1/packages/${pkg.id}`, { maintenance: false }, T("2026-11-19T11:16:00Z"))).json;
  assert.equal(off.maintenance, false);
  assert.equal(off.quietUntil, T("2026-11-19T11:21:00Z"));
  h.siteStatus.set("a.example.com", 200);
  h.siteStatus.set("b.example.com", 503);
  await tick(h, "2026-11-19T11:20:00Z");
  assert.equal(h.pushes.length, 0, "sessiz süre içinde bildirim yok");

  // Sessiz süre doldu: durumlar sıfırlanır ve hemen yeniden değerlendirilir. a açık (bildirim yok);
  // b bakımdan sonra da erişilemiyor: bu gerçek bir kesinti, iki üyeye de bildirilir.
  await tick(h, "2026-11-19T11:21:00Z");
  const titles = h.pushes.map((p) => `${p.token.slice(0, 2)}:${p.body.aps.alert.title}`).sort();
  assert.deepEqual(titles, ["aa:b.example.com erişilemiyor", "bb:b.example.com erişilemiyor"]);
  st = (await call(h, "GET", "/v1/state", undefined, T("2026-11-19T11:21:10Z"))).json;
  assert.equal(st.packages[0].quietUntil, null);
  const log = (h.db.db.prepare("SELECT kind FROM admin_log WHERE kind LIKE 'maintenance%' ORDER BY id").all() as any[]).map((x) => x.kind);
  assert.deepEqual(log, ["maintenance-on", "maintenance-off"]);
});

test("sessize alma: site ve paket düzeyinde, telefona özel", async () => {
  const h = await harness();
  await call(h, "POST", "/v1/register", { deviceId: DEV, secret: SECRET }, undefined, {});
  await call(h, "POST", "/v1/register", { deviceId: DEV2, secret: SECRET }, undefined, {});
  await call(h, "PUT", "/v1/device", { apnsToken: "aa".repeat(32), lang: "tr" });
  await call(h, "PUT", "/v1/device", { apnsToken: "bb".repeat(32), lang: "tr" }, undefined, AUTH2);
  const pkg = (await call(h, "POST", "/v1/packages", { name: "Ekip" })).json;
  await call(h, "POST", "/v1/packages/join", { key: pkg.key }, undefined, AUTH2);
  const a = (await call(h, "POST", "/v1/sites", { packageId: pkg.id, url: "a.example.com", intervalMin: 5 })).json;

  const m = (await call(h, "PATCH", `/v1/sites/${a.id}`, { muted: true })).json;
  assert.equal(m.muted, true);
  assert.equal(m.notifyDown, true, "diğer tercihler korunur");
  assert.equal((await call(h, "GET", "/v1/state", undefined, undefined, AUTH2)).json.sites[0].muted, false);
  h.siteStatus.set("a.example.com", 503);
  await tick(h, "2026-11-19T11:10:00Z");
  assert.deepEqual(h.pushes.map((p) => p.token.slice(0, 2)), ["bb"], "yalnızca sessize almayan üye");

  // Paket sessize: ikinci üye
  const pm = (await call(h, "PATCH", `/v1/packages/${pkg.id}`, { muted: true }, undefined, AUTH2)).json;
  assert.equal(pm.muted, true);
  assert.equal((await call(h, "GET", "/v1/state", undefined, undefined, AUTH2)).json.packages[0].muted, true);
  assert.equal((await call(h, "GET", "/v1/state")).json.packages[0].muted, false);
  h.siteStatus.set("a.example.com", 200);
  await tick(h, "2026-11-19T11:15:00Z");
  assert.equal(h.pushes.length, 1, "ikisi de sessiz: düzelme bildirimi yok");

  // Sesi açınca bildirimler geri gelir
  await call(h, "PATCH", `/v1/sites/${a.id}`, { muted: false });
  h.siteStatus.set("a.example.com", 503);
  await tick(h, "2026-11-19T11:20:00Z");
  assert.deepEqual(h.pushes.map((p) => p.token.slice(0, 2)), ["bb", "aa"]);
});

test("adres düzeltme: site yeni eklenmiş gibi sıfırlanır", async () => {
  const h = await harness();
  await call(h, "POST", "/v1/register", { deviceId: DEV, secret: SECRET }, undefined, {});
  await call(h, "PUT", "/v1/device", { apnsToken: "aa".repeat(32), lang: "tr" });
  h.siteStatus.set("shop.example.com", 404);
  const s = (await call(h, "POST", "/v1/sites", { url: "shop.example.com/eski", intervalMin: 15 })).json;
  const other = (await call(h, "POST", "/v1/sites", { url: "api.example.com", intervalMin: 15 })).json;
  await tick(h, "2026-11-19T11:15:00Z");
  assert.equal(h.db.count("events"), 1);

  assert.equal((await call(h, "PATCH", `/v1/sites/${s.id}`, { url: "api.example.com" })).status, 409);
  assert.equal((await call(h, "PATCH", `/v1/sites/${s.id}`, { url: "ftp://x" })).status, 400);

  h.siteStatus.set("shop.example.com", 200);
  const r = await call(h, "PATCH", `/v1/sites/${s.id}`, { url: "https://shop.example.com/yeni" }, T("2026-11-19T11:16:00Z"));
  assert.equal(r.status, 200);
  assert.equal(r.json.url, "https://shop.example.com/yeni");
  assert.equal(r.json.name, "shop.example.com/yeni", "varsayılan ad yeni adrese göre");
  const hist = (await call(h, "GET", `/v1/sites/${s.id}/history`, undefined, T("2026-11-19T11:16:30Z"))).json;
  assert.equal(hist.events.length, 0, "olaylar silindi");
  assert.deepEqual(hist.checks.map((c: number[]) => c[1]), [200], "eski kontroller silindi, ilk kontrol hemen yapıldı");
  const st = (await call(h, "GET", "/v1/state", undefined, T("2026-11-19T11:16:30Z"))).json;
  assert.equal(st.sites.find((x: any) => x.id === s.id).status, "up");
  assert.equal(st.sites.find((x: any) => x.id === other.id).recent.length, 2, "diğer sitenin geçmişi duruyor");
  assert.equal(h.pushes.length, 1, "adres değişince yanlış 'düzeldi' bildirimi yok");

  // Elle verilen ad korunur
  await call(h, "PATCH", `/v1/sites/${other.id}`, { name: "API" });
  const r2 = (await call(h, "PATCH", `/v1/sites/${other.id}`, { url: "api2.example.com" })).json;
  assert.equal(r2.name, "API");
});

test("kontrol noktaları: paket ayarıyla Türkiye ya da yurt dışı kapatılır, ikisi birden kapatılamaz", async () => {
  const h = await harness();
  h.env.AGENT_TOKEN_SHA256 = await sha256Hex(AGENT);
  await call(h, "POST", "/v1/register", { deviceId: DEV, secret: SECRET }, undefined, {});
  await call(h, "PUT", "/v1/device", { apnsToken: "ab".repeat(32), lang: "tr" });
  const pkg = (await call(h, "POST", "/v1/packages", { name: "P" })).json;
  assert.equal(pkg.vantageTr, true);
  assert.equal(pkg.vantageGlobal, true);
  const a = (await call(h, "POST", "/v1/sites", { packageId: pkg.id, url: "a.example.com", intervalMin: 5 })).json;
  await agentCall(h, "GET", "/v1/agent/jobs", undefined, "2026-11-19T11:07:30Z");
  await agentCall(h, "POST", "/v1/agent/results", { net: { ok: true }, results: [{ id: a.id, ok: true, code: 200 }] }, "2026-11-19T11:07:35Z");
  await tick(h, "2026-11-19T11:10:00Z");
  let st = (await call(h, "GET", "/v1/state", undefined, T("2026-11-19T11:10:10Z"))).json;
  assert.equal(st.probe.globalColo, "FRA");
  assert.equal(st.probe.globalCountry, "DE");
  assert.equal(st.sites[0].checkedFrom, "tr");
  assert.equal(st.sites[0].abroad.status, "up");

  assert.equal((await call(h, "PATCH", `/v1/packages/${pkg.id}`, { vantageTr: false, vantageGlobal: false })).status, 400);

  // Yurt dışı kapalı: Cloudflare bu paketi hiç kontrol etmez, yurt dışı bilgisi kalkar
  const g = (await call(h, "PATCH", `/v1/packages/${pkg.id}`, { vantageGlobal: false }, T("2026-11-19T11:11:00Z"))).json;
  assert.equal(g.vantageGlobal, false);
  h.probes = [];
  await tick(h, "2026-11-19T11:15:00Z");
  assert.equal(h.probes.length, 0);
  st = (await call(h, "GET", "/v1/state", undefined, T("2026-11-19T11:15:10Z"))).json;
  assert.equal(st.sites[0].abroad, null);
  assert.equal(st.sites[0].checkedFrom, "tr");

  // Türkiye kapalı, yurt dışı açık: ana durum ve bildirimler Cloudflare'den; ajan bu siteyi almaz
  const c = (await call(h, "PATCH", `/v1/packages/${pkg.id}`, { vantageTr: false, vantageGlobal: true }, T("2026-11-19T11:16:00Z"))).json;
  assert.equal(c.vantageTr, false);
  assert.equal((await agentCall(h, "GET", "/v1/agent/jobs", undefined, "2026-11-19T11:16:30Z")).json.jobs.length, 0);
  h.siteStatus.set("a.example.com", 503);
  await tick(h, "2026-11-19T11:17:00Z");
  assert.equal(h.pushes.length, 1, "durum sıfırlandı, Cloudflare kesintisi bildirildi");
  st = (await call(h, "GET", "/v1/state", undefined, T("2026-11-19T11:17:10Z"))).json;
  assert.equal(st.sites[0].checkedFrom, "global");
  assert.equal(st.sites[0].status, "down");
  assert.equal(st.sites[0].abroad, null);
});

test("yurt dışı bildirimleri: kesinti onayıyla doğrulanır, paket ayarıyla herkes için kapatılır", async () => {
  const h = await harness();
  h.realConfirm = true;
  h.env.AGENT_TOKEN_SHA256 = await sha256Hex(AGENT);
  await call(h, "POST", "/v1/register", { deviceId: DEV, secret: SECRET }, undefined, {});
  await call(h, "PUT", "/v1/device", { apnsToken: "ab".repeat(32), lang: "tr", tz: "Europe/Istanbul" });
  const pkg = (await call(h, "POST", "/v1/packages", { name: "P" })).json;
  assert.equal(pkg.notifyTr, true);
  assert.equal(pkg.notifyGlobal, true);
  await call(h, "PATCH", `/v1/packages/${pkg.id}`, { retries: 2 });
  const a = (await call(h, "POST", "/v1/sites", { packageId: pkg.id, url: "a.example.com", name: "Kurum", intervalMin: 5 })).json;
  await agentCall(h, "GET", "/v1/agent/jobs", undefined, "2026-11-19T11:07:30Z");
  await agentCall(h, "POST", "/v1/agent/results", { net: { ok: true }, results: [{ id: a.id, ok: true, code: 200 }] }, "2026-11-19T11:07:35Z");
  await tick(h, "2026-11-19T11:10:00Z");
  assert.equal(h.pushes.length, 0);

  // Yurt dışından kapandı: onay sayısı 2 → dakika başı şüpheli, 30. saniyede kesinti ve bildirim
  h.siteStatus.set("a.example.com", 403);
  h.probes = [];
  await tick(h, "2026-11-19T11:15:00Z");
  assert.equal(h.probes.filter((p) => p.host === "a.example.com").length, 2);
  assert.equal(h.pushes.length, 1);
  assert.equal(h.pushes[0].body.aps.alert.title, "Kurum erişilemiyor (Frankfurt)");
  assert.equal(h.pushes[0].body.aps.alert.body, "HTTP 403 · 14:15 itibarıyla 2 kontrolde yanıt alınamadı.");
  assert.equal(h.pushes[0].body.kind, "abroad-down");
  // Erişilemezken dakika başı ve 30. saniyede tek denemeyle bakılır; tekrar bildirim yok
  h.probes = [];
  await tick(h, "2026-11-19T11:16:00Z");
  assert.equal(h.probes.filter((p) => p.host === "a.example.com").length, 2);
  assert.equal(h.pushes.length, 1);
  h.siteStatus.set("a.example.com", 200);
  await tick(h, "2026-11-19T11:17:00Z");
  assert.equal(h.pushes.length, 2);
  assert.equal(h.pushes[1].body.aps.alert.title, "Kurum tekrar erişilebilir (Frankfurt)");
  assert.equal(h.pushes[1].body.aps.alert.body, "Kesinti 2 dakika sürdü.");

  // Yurt dışı bildirimleri paket ayarıyla kapatıldı (herkes için)
  const off = (await call(h, "PATCH", `/v1/packages/${pkg.id}`, { notifyGlobal: false })).json;
  assert.equal(off.notifyGlobal, false);
  h.siteStatus.set("a.example.com", 403);
  await tick(h, "2026-11-19T11:20:00Z");
  assert.equal(h.pushes.length, 2, "yurt dışı bildirimi kapalı");
  let st = (await call(h, "GET", "/v1/state", undefined, T("2026-11-19T11:20:10Z"))).json;
  assert.equal(st.sites[0].abroad.status, "down", "kontrol sürüyor");
  assert.equal(st.packages[0].notifyGlobal, false);
  assert.equal(st.probe.globalCountry, "DE");
  assert.equal(st.probe.globalCity, "Frankfurt");
  // IP'ler iki kontrol noktası için ayrı: Türkiye (ajanın çözümlemesi) ve yurt dışı (Cloudflare DNS)
  assert.deepEqual(st.sites[0].abroad.ips, ["192.0.2.1"]);
  const hist = (await call(h, "GET", `/v1/sites/${a.id}/history`, undefined, T("2026-11-19T11:20:20Z"))).json;
  assert.equal(hist.abroadIps.length, 1);
  assert.equal(hist.abroadIps[0].ip, "192.0.2.1");

  // Türkiye bildirimleri kapatıldı: Türkiye kesintisi bildirilmez
  await call(h, "PATCH", `/v1/packages/${pkg.id}`, { notifyTr: false });
  await agentCall(h, "GET", "/v1/agent/jobs", undefined, "2026-11-19T11:25:01Z");
  await agentCall(h, "POST", "/v1/agent/results", { net: { ok: true }, results: [{ id: a.id, ok: false, code: 500 }] }, "2026-11-19T11:25:20Z");
  await agentCall(h, "GET", "/v1/agent/jobs", undefined, "2026-11-19T11:25:51Z");
  await agentCall(h, "POST", "/v1/agent/results", { net: { ok: true }, results: [{ id: a.id, ok: false, code: 500 }] }, "2026-11-19T11:25:55Z");
  assert.equal(h.pushes.length, 2);
  st = (await call(h, "GET", "/v1/state", undefined, T("2026-11-19T11:25:58Z"))).json;
  assert.equal(st.sites[0].status, "down");
  // Geri açınca bir sonraki geçiş bildirilir
  await call(h, "PATCH", `/v1/packages/${pkg.id}`, { notifyTr: true });
  await agentCall(h, "GET", "/v1/agent/jobs", undefined, "2026-11-19T11:26:30Z");
  await agentCall(h, "POST", "/v1/agent/results", { net: { ok: true }, results: [{ id: a.id, ok: true, code: 200 }] }, "2026-11-19T11:26:35Z");
  assert.equal(h.pushes.length, 3);
  assert.equal(h.pushes[2].body.aps.alert.title, "Kurum tekrar erişilebilir (İstanbul)");
});

test("başarılı yanıt kodları: yazım, doğrulama ve normalleştirme", () => {
  assert.equal(normalizeCodes("404, 200-299"), "200-299, 404");
  assert.equal(normalizeCodes("200-299"), null, "varsayılanla aynı → null");
  assert.equal(normalizeCodes(""), null);
  assert.equal(normalizeCodes(null), null);
  assert.equal(normalizeCodes("200-204,205-299,401"), "200-299, 401", "bitişik aralıklar birleşir");
  assert.equal(normalizeCodes("404"), "404");
  assert.equal(normalizeCodes("abc"), undefined);
  assert.equal(normalizeCodes("700"), undefined);
  assert.equal(normalizeCodes("300-200"), undefined);
  assert.equal(normalizeCodes(42), undefined);
  assert.equal(codeAccepted(404, "200-299, 404"), true);
  assert.equal(codeAccepted(404, null), false);
  assert.equal(codeAccepted(204, null), true);
  // Yanıt yoksa kod ayarı ne olursa olsun başarısız
  assert.equal(applyCodes({ ok: false, code: null, error: "timeout", attempts: 1 }, "100-599").ok, false);
  assert.deepEqual(applyCodes({ ok: false, code: 404, error: "http", attempts: 1 }, "404"), { ok: true, code: 404, error: null, attempts: 1 });
  assert.deepEqual(applyCodes({ ok: true, code: 200, error: null, attempts: 1 }, "404"), { ok: false, code: 200, error: "http", attempts: 1 });
});

test("başarılı yanıt kodları: 404 dönen servis, ayardan sonra erişilebilir; kod değişince yeniden değerlendirilir", async () => {
  const h = await harness();
  await call(h, "POST", "/v1/register", { deviceId: DEV, secret: SECRET }, undefined, {});
  await call(h, "PUT", "/v1/device", { apnsToken: "aa".repeat(32), lang: "tr" });
  const pkg = (await call(h, "POST", "/v1/packages", { name: "Servisler" })).json;
  h.siteStatus.set("api.example.com", 404);
  const a = (await call(h, "POST", "/v1/sites", { packageId: pkg.id, url: "api.example.com", intervalMin: 5 }, T("2026-11-19T11:04:00Z"))).json;
  assert.equal(a.okCodes, null);
  await tick(h, "2026-11-19T11:05:00Z");
  let s = (await call(h, "GET", "/v1/state", undefined, T("2026-11-19T11:05:10Z"))).json.sites[0];
  assert.equal(s.status, "down");
  assert.equal(s.lastCode, 404, "öneri kartı için son kod görünür");

  assert.equal((await call(h, "PATCH", `/v1/sites/${a.id}`, { okCodes: "200-299 / 404" })).status, 400);
  const p = (await call(h, "PATCH", `/v1/sites/${a.id}`, { okCodes: "404, 200-299" }, T("2026-11-19T11:06:00Z"))).json;
  assert.equal(p.okCodes, "200-299, 404");
  s = (await call(h, "GET", "/v1/state", undefined, T("2026-11-19T11:06:10Z"))).json.sites[0];
  assert.equal(s.status, "up", "ayar değişince hemen yeniden kontrol edilir");
  assert.equal(s.lastCode, 404, "geçmişe gerçek kod yazılır; uygulama sitenin ayarına göre renklendirir");
  const ups = h.pushes.filter((x) => x.body.aps.alert.title.includes("erişilebilir"));
  assert.equal(ups.length, 1, "düzelme bildirimi");

  // Gerçek bir hata (500) yine kesinti; yanıt gelmemesi de
  h.siteStatus.set("api.example.com", 500);
  for (const t of ["11:10:00", "11:10:30", "11:11:00", "11:11:30", "11:12:00"]) await tick(h, `2026-11-19T${t}Z`);
  s = (await call(h, "GET", "/v1/state", undefined, T("2026-11-19T11:12:10Z"))).json.sites[0];
  assert.equal(s.status, "down");

  // Varsayılana dönüş
  const d = (await call(h, "PATCH", `/v1/sites/${a.id}`, { okCodes: null })).json;
  assert.equal(d.okCodes, null);
});

test("herkes için sessize alma: paketteki tüm üyelerde bildirim yok, telefon ayarından bağımsız", async () => {
  const h = await harness();
  await call(h, "POST", "/v1/register", { deviceId: DEV, secret: SECRET }, undefined, {});
  await call(h, "POST", "/v1/register", { deviceId: DEV2, secret: SECRET }, undefined, {});
  await call(h, "PUT", "/v1/device", { apnsToken: "aa".repeat(32), lang: "tr" });
  await call(h, "PUT", "/v1/device", { apnsToken: "bb".repeat(32), lang: "tr" }, undefined, AUTH2);
  const pkg = (await call(h, "POST", "/v1/packages", { name: "Ekip" })).json;
  await call(h, "POST", "/v1/packages/join", { key: pkg.key }, undefined, AUTH2);
  const a = (await call(h, "POST", "/v1/sites", { packageId: pkg.id, url: "a.example.com", intervalMin: 5 })).json;
  const m = (await call(h, "PATCH", `/v1/sites/${a.id}`, { mutedAll: true }, undefined, AUTH2)).json;
  assert.equal(m.mutedAll, true);
  assert.equal(m.muted, false, "telefon ayarı ayrı tutulur");
  assert.equal((await call(h, "GET", "/v1/state")).json.sites[0].mutedAll, true, "diğer üyede de görünür");
  h.siteStatus.set("a.example.com", 503);
  await tick(h, "2026-11-19T11:10:00Z");
  const st = (await call(h, "GET", "/v1/state", undefined, T("2026-11-19T11:10:10Z"))).json;
  assert.equal(st.sites[0].status, "down", "izleme sürer");
  assert.equal(h.pushes.length, 0, "kimseye bildirim yok");
  await call(h, "PATCH", `/v1/sites/${a.id}`, { mutedAll: false });
  h.siteStatus.set("a.example.com", 200);
  await tick(h, "2026-11-19T11:15:00Z");
  assert.equal(h.pushes.length, 2, "açılınca iki üyeye de düzelme bildirimi");
});

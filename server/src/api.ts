// İstemci (iOS uygulaması) için HTTP API.

import { anchorFor, normalizeInterval, toMin } from "./schedule.ts";
import { normalizeCodes } from "./codes.ts";
import {
  adminLog, adminState, createPackage, deletePackageStatements, getDevice, isAdmin, jobsFor, leaveStatements, limits,
  abroadInfo, ipStats, memberCount, memberPackage, newJoinKey, normalizeKey, packagesOf, probeJson, probeState, trPrimary, RETENTION_DAYS, runsOf, sha256Hex, siteState, stateOf,
} from "./data.ts";
import { pushConfig, runAbroad, runJobs, type RunOptions } from "./monitor.ts";
import { handleAgent } from "./agent.ts";
import { pushResultText, sendPushAnyEnv } from "./apns.ts";
import { langOf, testMessage } from "./messages.ts";
import type { Ctx, DeviceRow, Env, PackageRow, SiteRow } from "./types.ts";

const json = (data: unknown, status = 200) => Response.json(data, { status });
const error = (status: number, code: string) => json({ error: code }, status);

const ID_RE = /^[A-Za-z0-9-]{8,64}$/;

export function normalizeUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let s = raw.trim();
  if (!s || s.length > 2048) return null;
  if (!/^https?:\/\//i.test(s)) s = "https://" + s;
  let u: URL;
  try { u = new URL(s); } catch { return null; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  if (u.username || u.password) return null;
  const host = u.hostname.toLowerCase();
  if (!host.includes(".") || host.endsWith(".local") || host.endsWith(".internal") || host === "localhost") return null;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host) || host.startsWith("[")) return null;
  u.hash = "";
  return u.toString();
}

/**
 * Dosyadan okunan bir satırı alan adına çevirir: şema, yol, port, kullanıcı bilgisi atılır.
 * "https://www.Example.com/a?b" → "www.example.com". Geçersizse null.
 */
export function normalizeHost(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let s = raw.trim().split(/[\s,;]+/)[0] ?? "";
  if (!s || s.startsWith("#") || s.length > 300) return null;
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").replace(/^\*\./, "");
  s = s.split(/[/?#]/)[0].replace(/^[^@]*@/, "").replace(/:\d+$/, "").replace(/\.$/, "");
  let host: string;
  try { host = new URL("https://" + s).hostname.toLowerCase(); } catch { return null; }
  if (!/^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/.test(host)) return null;
  if (host.endsWith(".local") || host.endsWith(".internal")) return null;
  return host;
}

/**
 * Dosyadan okunan bir satırı izlenecek adrese çevirir. Yalnızca alan adı varsa "https://alanadi/" (sertifika
 * takibi için); satırda yol varsa ("ornek.gov.tr/portal") tam adres korunur ve verilen şema (http/https) kullanılır.
 * Port ve kullanıcı bilgisi atılır. Geçersizse null.
 */
export function normalizeImport(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const first = raw.trim().split(/[\s,;]+/)[0] ?? "";
  const host = normalizeHost(first);
  if (!host) return null;
  const scheme = /^http:\/\//i.test(first) ? "http" : "https";
  const rest = first.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").replace(/^\*\./, "");
  const at = rest.search(/[/?]/);
  let tail = at >= 0 ? rest.slice(at).split("#")[0] : "";
  if (tail === "/" || tail === "?") tail = "";
  if (!tail) return `https://${host}/`;
  if (!tail.startsWith("/")) tail = "/" + tail;
  return normalizeUrl(`${scheme}://${host}${tail}`);
}

/** SQL dizgesi içine doğrudan yazmak için tek tırnakları çiftler. */
const sqlText = (v: string) => v.replace(/'/g, "''");

export function defaultName(url: string): string {
  const u = new URL(url);
  const path = u.pathname === "/" ? "" : u.pathname.replace(/\/$/, "");
  return (u.hostname.replace(/^www\./, "") + path).slice(0, 80);
}

function cleanName(raw: unknown, url: string): string {
  if (typeof raw === "string" && raw.trim()) return raw.trim().slice(0, 80);
  return defaultName(url);
}

async function authed(env: Env, req: Request): Promise<DeviceRow | null> {
  const h = req.headers.get("authorization") ?? "";
  const m = /^Bearer ([A-Za-z0-9-]+)\.([A-Za-z0-9_-]{20,})$/.exec(h);
  if (!m) return null;
  const device = await getDevice(env, m[1]);
  if (!device) return null;
  if (device.secret_hash !== (await sha256Hex(m[2]))) return null;
  return device;
}

async function body(req: Request): Promise<Record<string, unknown>> {
  try {
    const b = await req.json();
    return b && typeof b === "object" ? (b as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const bool = (v: unknown) => (v ? 1 : 0);
// "Tekrar deneme": kesinti için üst üste başarısız olması gereken kontrol sayısı (30 sn arayla; 5 ≈ 2 dk).
// 2.3 ve öncesi uygulamalar 0–3 gönderebilir; en az 1.
const clampRetries = (v: number) => Math.max(1, Math.min(10, Math.round(v)));
const clampTimeout = (v: number) => Math.max(5, Math.min(30, Math.round(v)));

function packageName(raw: unknown, lang: string): string {
  if (typeof raw === "string" && raw.trim()) return raw.trim().slice(0, 60);
  return lang === "en" ? "My sites" : "Sitelerim";
}
const hhmm = (v: unknown) => (typeof v === "string" && /^\d{1,2}:\d{2}$/.test(v) ? v : null);

export async function handle(env: Env, req: Request, ctx: Ctx, opts: RunOptions = {}): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const now = opts.nowMs ?? Date.now();
  const method = req.method;

  if (path === "/" || path === "/v1/health") {
    const last = await env.DB.prepare("SELECT value FROM meta WHERE key = 'last_cron'").first<{ value: string }>();
    const probe = probeJson(await probeState(env), now);
    return json({ ok: true, service: "upsite", lastCronAt: last ? Number(last.value) : null, probe: { mode: probe.mode, online: probe.online, seenAt: probe.seenAt } });
  }

  if (path === "/v1/register" && method === "POST") {
    const b = await body(req);
    const id = typeof b.deviceId === "string" ? b.deviceId : "";
    const secret = typeof b.secret === "string" ? b.secret : "";
    if (!ID_RE.test(id) || !/^[A-Za-z0-9_-]{20,128}$/.test(secret)) return error(400, "invalid");
    const hash = await sha256Hex(secret);
    const existing = await getDevice(env, id);
    if (existing) return existing.secret_hash === hash ? json({ ok: true }) : error(409, "conflict");
    const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM devices").first<{ n: number }>();
    if ((count?.n ?? 0) >= Number(env.MAX_DEVICES ?? 500)) return error(503, "capacity");
    await env.DB.prepare("INSERT INTO devices (id, secret_hash, created_at, last_seen) VALUES (?, ?, ?, ?)")
      .bind(id, hash, now, now).run();
    return json({ ok: true }, 201);
  }

  if (path.startsWith("/v1/agent/")) return handleAgent(env, req, path, now, opts);

  const device = await authed(env, req);
  if (!device) return error(401, "unauthorized");
  const lim = limits(env);

  if (path === "/v1/state" && method === "GET") {
    await env.DB.prepare("UPDATE devices SET last_seen = ? WHERE id = ?").bind(now, device.id).run();
    return json(await stateOf(env, device.id, now));
  }

  if (path === "/v1/device" && method === "PUT") {
    const b = await body(req);
    const next = { ...device };
    if ("apnsToken" in b) next.apns_token = typeof b.apnsToken === "string" && /^[0-9a-fA-F]{32,200}$/.test(b.apnsToken) ? b.apnsToken : null;
    if (b.apnsEnv === "sandbox" || b.apnsEnv === "production") next.apns_env = b.apnsEnv;
    if (b.lang === "tr" || b.lang === "en") next.lang = b.lang;
    if (typeof b.tz === "string" && b.tz.length < 64) next.tz = b.tz;
    if (typeof b.retries === "number") next.retries = clampRetries(b.retries);
    if (typeof b.timeoutS === "number") next.timeout_s = clampTimeout(b.timeoutS);
    if ("quietStart" in b) next.quiet_start = hhmm(b.quietStart);
    if ("quietEnd" in b) next.quiet_end = hhmm(b.quietEnd);
    const st = [env.DB.prepare("UPDATE devices SET apns_token = ?, apns_env = ?, lang = ?, tz = ?, retries = ?, timeout_s = ?, quiet_start = ?, quiet_end = ?, last_seen = ? WHERE id = ?")
      .bind(next.apns_token, next.apns_env, next.lang, next.tz, next.retries, next.timeout_s, next.quiet_start, next.quiet_end, now, device.id)];
    // 2.0.x: yanlış alarm ayarları cihazdaydı; yalnızca tek üyesi bu cihaz olan paketlere uygulanır.
    if (typeof b.retries === "number" || typeof b.timeoutS === "number") {
      st.push(env.DB.prepare(
        "UPDATE packages SET retries = ?, timeout_s = ? WHERE owner_id = ? AND (SELECT COUNT(*) FROM members m WHERE m.package_id = packages.id) = 1",
      ).bind(next.retries, next.timeout_s, device.id));
    }
    await env.DB.batch(st);
    return json({ ok: true });
  }

  if (path === "/v1/device" && method === "DELETE") {
    const st = [];
    for (const p of await packagesOf(env, device.id)) st.push(...(await leaveStatements(env, p, device.id, now)));
    st.push(env.DB.prepare("DELETE FROM site_prefs WHERE device_id = ?").bind(device.id));
    st.push(env.DB.prepare("DELETE FROM devices WHERE id = ?").bind(device.id));
    await env.DB.batch(st);
    return json({ ok: true });
  }

  if (path === "/v1/history" && method === "DELETE") {
    // Üyesi olunan tüm paketlerin geçmişi (paketin diğer üyeleri için de) silinir.
    const ids = (await packagesOf(env, device.id)).map((p) => p.id);
    if (ids.length) {
      const marks = ids.map(() => "?").join(",");
      await env.DB.batch([
        env.DB.prepare(`DELETE FROM runs WHERE package_id IN (${marks})`).bind(...ids),
        env.DB.prepare(`DELETE FROM events WHERE site_id IN (SELECT id FROM sites WHERE package_id IN (${marks}))`).bind(...ids),
        env.DB.prepare(`DELETE FROM ip_hits WHERE site_id IN (SELECT id FROM sites WHERE package_id IN (${marks}))`).bind(...ids),
        env.DB.prepare(`DELETE FROM cf_ip_hits WHERE site_id IN (SELECT id FROM sites WHERE package_id IN (${marks}))`).bind(...ids),
      ]);
    }
    return json({ ok: true });
  }

  if (path === "/v1/push/test" && method === "POST") {
    const cfg = pushConfig(env);
    if (!cfg) return error(503, "push-not-configured");
    if (!device.apns_token) return error(409, "no-token");
    const res = await sendPushAnyEnv(cfg, device.apns_token, device.apns_env, { ...testMessage(langOf(device.lang)), quiet: false },
      Math.floor(now / 1000), opts.fetchFn);
    await env.DB.prepare("UPDATE devices SET push_at = ?, push_result = ?, apns_env = ? WHERE id = ?")
      .bind(now, pushResultText(res), res.env, device.id).run();
    if (res.outcome === "invalid-token" && res.reason !== "BadDeviceToken") {
      await env.DB.prepare("UPDATE devices SET apns_token = NULL WHERE id = ?").bind(device.id).run();
    }
    // Apple reddetse de 200 dönülür; uygulama nedeni ("BadDeviceToken" vb.) kullanıcıya gösterir.
    return json({ outcome: res.outcome, status: res.status, reason: res.reason ?? null });
  }

  if (path === "/v1/admin" && method === "GET") {
    if (!isAdmin(env, device.id)) return error(403, "forbidden");
    return json(await adminState(env));
  }

  // ---------------------------------------------------------------- paketler

  if (path === "/v1/packages" && method === "POST") {
    const b = await body(req);
    const mine = await packagesOf(env, device.id);
    if (mine.length >= lim.packagesPerDevice) return error(403, "package-limit");
    const total = await env.DB.prepare("SELECT COUNT(*) AS n FROM packages").first<{ n: number }>();
    if ((total?.n ?? 0) >= lim.packages) return error(503, "capacity");
    const pkg = await createPackage(env, device.id, packageName(b.name, device.lang), now, undefined, b.monitoring !== false);
    return json(packageJson(pkg, device.id, 1), 201);
  }

  if (path === "/v1/packages/join" && method === "POST") {
    const b = await body(req);
    const key = normalizeKey(b.key);
    if (!key) return error(404, "invalid-key");
    const pkg = await env.DB.prepare("SELECT * FROM packages WHERE join_key = ?").bind(key).first<PackageRow>();
    if (!pkg) return error(404, "invalid-key");
    if (await memberPackage(env, device.id, pkg.id)) return error(409, "already-member");
    const mine = await packagesOf(env, device.id);
    if (mine.length >= lim.packagesPerDevice) return error(403, "package-limit");
    const n = await memberCount(env, pkg.id);
    if (n >= lim.members) return error(403, "member-limit");
    await env.DB.batch([
      env.DB.prepare("INSERT INTO members (package_id, device_id, joined_at) VALUES (?, ?, ?)").bind(pkg.id, device.id, now),
      adminLog(env, now, "joined", pkg.id, pkg.name),
    ]);
    return json(packageJson(pkg, device.id, n + 1));
  }

  const pm = /^\/v1\/packages\/([A-Za-z0-9-]{8,64})(\/key|\/leave|\/sites)?$/.exec(path);
  if (pm) {
    const pkg = await memberPackage(env, device.id, pm[1]);
    if (!pkg) return error(404, "not-found");
    const sub = pm[2];

    if (!sub && method === "PATCH") {
      const b = await body(req);
      const next = { ...pkg };
      if (typeof b.name === "string" && b.name.trim()) next.name = b.name.trim().slice(0, 60);
      if (typeof b.retries === "number") next.retries = clampRetries(b.retries);
      if (typeof b.timeoutS === "number") next.timeout_s = clampTimeout(b.timeoutS);
      const st = [];
      if (typeof b.monitoring === "boolean" && (b.monitoring ? 1 : 0) !== pkg.monitoring) {
        next.monitoring = b.monitoring ? 1 : 0;
        if (b.monitoring) {
          const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM sites WHERE package_id = ?").bind(pkg.id).first<{ n: number }>();
          if ((n?.n ?? 0) > lim.monitoredPerPackage) return error(403, "monitor-limit");
        }
        // Açılıp kapanınca durumlar sıfırlanır: eski "erişilemiyor" kalmaz, açılışta yanlış "düzeldi" bildirimi gitmez.
        st.push(env.DB.prepare("UPDATE sites SET status = 'unknown', status_since = NULL, fail_count = 0, fail_since = NULL, anchor_min = ? WHERE package_id = ?")
          .bind(toMin(now) + 1, pkg.id));
      }
      if (typeof b.maintenance === "boolean" && (b.maintenance ? 1 : 0) !== (pkg.maintenance ?? 0)) {
        // Bakım modu tüm üyeler içindir. Açıkken hiçbir bildirim gitmez; kapatılınca 5 dakika daha sessiz
        // kalınır, sonra durumlar sıfırlanıp yeniden değerlendirilir (bkz. cron).
        next.maintenance = b.maintenance ? 1 : 0;
        next.maintenance_since = b.maintenance ? now : null;
        next.maintenance_by = b.maintenance ? device.id : null;
        next.quiet_until = b.maintenance ? null : now + MAINTENANCE_GRACE_MS;
        st.push(env.DB.prepare("UPDATE packages SET maintenance = ?, maintenance_since = ?, maintenance_by = ?, quiet_until = ? WHERE id = ?")
          .bind(next.maintenance, next.maintenance_since, next.maintenance_by, next.quiet_until, pkg.id));
        st.push(adminLog(env, now, b.maintenance ? "maintenance-on" : "maintenance-off", pkg.id, pkg.name));
      }
      // Kontrol noktaları: ikisi birden kapatılamaz. Ana durumun kaynağı değişirse durumlar sıfırlanır
      // (yanlış "erişilemiyor"/"düzeldi" bildirimi gitmesin), yurt dışı kapatılırsa yurt dışı sonuçları silinir.
      const vtr = typeof b.vantageTr === "boolean" ? (b.vantageTr ? 1 : 0) : (pkg.vantage_tr ?? 1);
      const vgl = typeof b.vantageGlobal === "boolean" ? (b.vantageGlobal ? 1 : 0) : (pkg.vantage_global ?? 1);
      if (vtr !== (pkg.vantage_tr ?? 1) || vgl !== (pkg.vantage_global ?? 1)) {
        if (vtr === 0 && vgl === 0) return error(400, "no-vantage");
        next.vantage_tr = vtr;
        next.vantage_global = vgl;
        st.push(env.DB.prepare("UPDATE packages SET vantage_tr = ?, vantage_global = ? WHERE id = ?").bind(vtr, vgl, pkg.id));
        if (vtr !== (pkg.vantage_tr ?? 1)) {
          st.push(env.DB.prepare("UPDATE sites SET status = 'unknown', status_since = NULL, tr_at = NULL, tr_claim = 0, fail_count = 0, fail_since = NULL, anchor_min = ? WHERE package_id = ?")
            .bind(toMin(now) + 1, pkg.id));
        }
        if (vgl === 0) {
          st.push(env.DB.prepare("UPDATE sites SET cf_status = 'unknown', cf_since = NULL, cf_code = NULL, cf_error = NULL, cf_at = NULL, cf_fail_count = 0, cf_fail_since = NULL WHERE package_id = ?").bind(pkg.id));
        }
      }
      // Kontrol noktalarının bildirimleri (tüm üyeler için)
      if (typeof b.notifyTr === "boolean" || typeof b.notifyGlobal === "boolean") {
        next.notify_tr = typeof b.notifyTr === "boolean" ? (b.notifyTr ? 1 : 0) : (pkg.notify_tr ?? 1);
        next.notify_global = typeof b.notifyGlobal === "boolean" ? (b.notifyGlobal ? 1 : 0) : (pkg.notify_global ?? 1);
        st.push(env.DB.prepare("UPDATE packages SET notify_tr = ?, notify_global = ? WHERE id = ?").bind(next.notify_tr, next.notify_global, pkg.id));
      }
      let muted: boolean | undefined;
      if (typeof b.muted === "boolean") {
        // Sessize alma telefona özeldir.
        muted = b.muted;
        st.push(env.DB.prepare("INSERT INTO package_prefs (package_id, device_id, muted) VALUES (?, ?, ?) ON CONFLICT(package_id, device_id) DO UPDATE SET muted = excluded.muted")
          .bind(pkg.id, device.id, bool(b.muted)));
      }
      st.unshift(env.DB.prepare("UPDATE packages SET name = ?, retries = ?, timeout_s = ?, monitoring = ? WHERE id = ?")
        .bind(next.name, next.retries, next.timeout_s, next.monitoring, pkg.id));
      await env.DB.batch(st);
      if (muted === undefined) {
        muted = ((await env.DB.prepare("SELECT muted FROM package_prefs WHERE package_id = ? AND device_id = ?").bind(pkg.id, device.id).first<{ muted: number }>())?.muted ?? 0) === 1;
      }
      return json({ ...packageJson(next, device.id, await memberCount(env, pkg.id), now), muted });
    }

    if (sub === "/key" && method === "POST") {
      // Anahtarı yeniler: eski anahtarla artık katılınamaz, mevcut üyeler kalır.
      if (pkg.owner_id !== device.id) return error(403, "not-owner");
      const next = { ...pkg, join_key: newJoinKey() };
      await env.DB.prepare("UPDATE packages SET join_key = ? WHERE id = ?").bind(next.join_key, pkg.id).run();
      return json(packageJson(next, device.id, await memberCount(env, pkg.id)));
    }

    if (sub === "/sites" && method === "POST") {
      // Toplu ekleme: dosyadan okunan alan adı listesi (satır başına bir tane).
      const b = await body(req);
      const raw = Array.isArray(b.domains) ? b.domains.slice(0, 5000) : [];
      const interval = normalizeInterval(b.intervalMin) ?? 60;
      const existing = new Set((await env.DB.prepare("SELECT url FROM sites WHERE package_id = ?").bind(pkg.id).all<{ url: string }>()).results.map((r) => r.url));
      let invalid = 0, duplicates = 0;
      const fresh: string[] = [];
      const seen = new Set<string>();
      for (const line of raw) {
        if (typeof line !== "string" || !line.trim() || line.trim().startsWith("#")) continue;
        const url = normalizeImport(line);
        if (!url) { invalid++; continue; }
        if (existing.has(url) || seen.has(url)) { duplicates++; continue; }
        seen.add(url);
        fresh.push(url);
      }
      if (pkg.monitoring && existing.size + fresh.length > lim.monitoredPerPackage) {
        return json({ error: "monitor-limit", limit: lim.monitoredPerPackage, wouldHave: existing.size + fresh.length }, 403);
      }
      const room = Math.max(0, lim.sitesPerPackage - existing.size);
      const take = fresh.slice(0, room);
      const anchor = anchorFor(interval, now);
      // 100 parametre sınırına takılmamak için değerler doğrudan yazılır (adres normalizeUrl'den geçti, tırnaklar kaçırılır).
      const rows = take.map((u) => `('${crypto.randomUUID()}', '${device.id}', '${pkg.id}', '${sqlText(u)}', '${sqlText(defaultName(u))}', ${interval}, ${anchor}, 0, 'unknown', ${now})`);
      const st = [];
      for (let i = 0; i < rows.length; i += 200) {
        st.push(env.DB.prepare(`INSERT INTO sites (id, device_id, package_id, url, name, interval_min, anchor_min, paused, status, created_at) VALUES ${rows.slice(i, i + 200).join(", ")}`));
      }
      if (take.length) st.push(adminLog(env, now, "imported", pkg.id, `${pkg.name} · ${take.length}`));
      if (st.length) await env.DB.batch(st);
      return json({ added: take.length, duplicates, invalid, overLimit: fresh.length - take.length });
    }

    if (sub === "/leave" && method === "POST") {
      await env.DB.batch(await leaveStatements(env, pkg, device.id, now));
      return json({ ok: true });
    }

    if (!sub && method === "DELETE") {
      if (pkg.owner_id !== device.id) return error(403, "not-owner");
      await env.DB.batch([...deletePackageStatements(env, pkg.id), adminLog(env, now, "deleted", pkg.id, pkg.name)]);
      return json({ ok: true });
    }
  }

  // ---------------------------------------------------------------- siteler

  if (path === "/v1/sites" && method === "POST") {
    const b = await body(req);
    const siteUrl = normalizeUrl(b.url);
    if (!siteUrl) return error(400, "invalid-url");
    const interval = normalizeInterval(b.intervalMin) ?? 15;
    const okCodes = "okCodes" in b ? normalizeCodes(b.okCodes) : null;
    if (okCodes === undefined) return error(400, "invalid-codes");

    // Paket belirtilmediyse (2.0.x ya da ilk site): ilk paket, hiç yoksa kişisel paket oluşturulur.
    let pkg: PackageRow | null;
    if (typeof b.packageId === "string") {
      pkg = await memberPackage(env, device.id, b.packageId);
      if (!pkg) return error(404, "not-found");
    } else {
      pkg = (await packagesOf(env, device.id))[0] ?? null;
      if (!pkg) {
        const total = await env.DB.prepare("SELECT COUNT(*) AS n FROM packages").first<{ n: number }>();
        if ((total?.n ?? 0) >= lim.packages) return error(503, "capacity");
        pkg = await createPackage(env, device.id, packageName(null, device.lang), now, device);
      }
    }
    const existing = (await env.DB.prepare("SELECT url FROM sites WHERE package_id = ?").bind(pkg.id).all<{ url: string }>()).results;
    if (existing.length >= lim.sitesPerPackage) return error(403, "site-limit");
    if (pkg.monitoring && existing.length >= lim.monitoredPerPackage) return error(403, "monitor-limit");
    if (existing.some((s) => s.url === siteUrl)) return error(409, "duplicate");
    const site: SiteRow = {
      id: crypto.randomUUID(), device_id: device.id, package_id: pkg.id, url: siteUrl, name: cleanName(b.name, siteUrl),
      interval_min: interval, anchor_min: anchorFor(interval, now), notify_down: 1, notify_up: 1,
      paused: 0, status: "unknown", status_since: null, last_code: null, last_error: null, created_at: now,
      ok_codes: okCodes,
    };
    const nd = "notifyDown" in b ? bool(b.notifyDown) : 1;
    const nu = "notifyUp" in b ? bool(b.notifyUp) : 1;
    const st = [env.DB.prepare("INSERT INTO sites (id, device_id, package_id, url, name, interval_min, anchor_min, paused, status, created_at, ok_codes) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 'unknown', ?, ?)")
      .bind(site.id, device.id, pkg.id, site.url, site.name, site.interval_min, site.anchor_min, now, okCodes)];
    if (nd === 0 || nu === 0) {
      st.push(env.DB.prepare("INSERT INTO site_prefs (site_id, device_id, notify_down, notify_up) VALUES (?, ?, ?, ?)").bind(site.id, device.id, nd, nu));
    }
    await env.DB.batch(st);
    // İlk kontrol hemen (yanıtı bekletmeden). Türkiye kontrol noktası varsa ajan yeni siteyi bir sonraki
    // yoklamasında (≤10 sn) alır; burada yalnızca yurt dışı kontrolü yapılır.
    if (pkg.monitoring) ctx.waitUntil(firstCheck(env, site, pkg, now, opts).catch(() => undefined));
    return json(await siteState(env, device.id, site, now), 201);
  }

  const m = /^\/v1\/sites\/([A-Za-z0-9-]{8,64})(\/history|\/check)?$/.exec(path);
  if (m) {
    const site = await env.DB.prepare(
      "SELECT s.* FROM sites s JOIN members mb ON mb.package_id = s.package_id WHERE s.id = ? AND mb.device_id = ?",
    ).bind(m[1], device.id).first<SiteRow>();
    if (!site) return error(404, "not-found");
    const sub = m[2];

    if (!sub && method === "PATCH") {
      const b = await body(req);
      const next = { ...site };
      let urlChanged = false;
      if ("url" in b) {
        // Adres düzeltme: site yeni eklenmiş gibi davranır (durum, geçmiş, olaylar ve IP'ler sıfırlanır).
        const newUrl = normalizeUrl(b.url);
        if (!newUrl) return error(400, "invalid-url");
        if (newUrl !== site.url) {
          const dup = await env.DB.prepare("SELECT 1 AS x FROM sites WHERE package_id = ? AND url = ? AND id != ?").bind(site.package_id, newUrl, site.id).first();
          if (dup) return error(409, "duplicate");
          urlChanged = true;
          if (site.name === defaultName(site.url) && typeof b.name !== "string") next.name = defaultName(newUrl);
          next.url = newUrl;
          next.status = "unknown";
          next.status_since = null;
          next.last_code = null;
          next.last_error = null;
          next.last_ips = null;
          next.anchor_min = anchorFor(next.interval_min, now);
          next.tr_at = null;
          next.tr_claim = 0;
          next.tr_force = 0;
          next.cf_status = "unknown";
          next.cf_since = null;
          next.cf_code = null;
          next.cf_error = null;
          next.cf_at = null;
        }
      }
      if (typeof b.name === "string") next.name = cleanName(b.name, next.url);
      // Başarılı sayılan yanıt kodları ve herkes için sessize alma paketin ortak ayarıdır (2.4).
      let codesChanged = false;
      if ("okCodes" in b) {
        const oc = normalizeCodes(b.okCodes);
        if (oc === undefined) return error(400, "invalid-codes");
        if (oc !== (site.ok_codes ?? null)) {
          next.ok_codes = oc;
          codesChanged = true;
          next.fail_count = 0; next.fail_since = null; next.cf_fail_count = 0; next.cf_fail_since = null;
        }
      }
      if (typeof b.mutedAll === "boolean") next.muted_all = bool(b.mutedAll);
      const iv = normalizeInterval(b.intervalMin);
      if (iv !== null && iv !== site.interval_min) {
        next.interval_min = iv;
        next.anchor_min = anchorFor(iv, now);
      }
      if ("paused" in b) {
        next.paused = bool(b.paused);
        if (next.paused === 0 && site.paused === 1) {
          next.anchor_min = anchorFor(next.interval_min, now);
          next.status = "unknown";
          next.status_since = null;
        }
      }
      const st = [env.DB.prepare("UPDATE sites SET name = ?, interval_min = ?, anchor_min = ?, paused = ?, status = ?, status_since = ? WHERE id = ?")
        .bind(next.name, next.interval_min, next.anchor_min, next.paused, next.status, next.status_since, site.id)];
      if (codesChanged) {
        // Yeni kurala göre baştan sayılır; sonraki kontrol (hemen yapılır) durumu belirler.
        st.push(env.DB.prepare("UPDATE sites SET ok_codes = ?, fail_count = 0, fail_since = NULL, cf_fail_count = 0, cf_fail_since = NULL, tr_force = 1 WHERE id = ?").bind(next.ok_codes ?? null, site.id));
      }
      if ((next.muted_all ?? 0) !== (site.muted_all ?? 0)) {
        st.push(env.DB.prepare("UPDATE sites SET muted_all = ? WHERE id = ?").bind(next.muted_all ?? 0, site.id));
      }
      if (next.paused !== site.paused) {
        st.push(env.DB.prepare("UPDATE sites SET fail_count = 0, fail_since = NULL, cf_fail_count = 0, cf_fail_since = NULL WHERE id = ?").bind(site.id));
      }
      if (urlChanged) {
        st.push(
          env.DB.prepare(`UPDATE sites SET url = ?, last_code = NULL, last_error = NULL, last_ips = NULL, tr_at = NULL, tr_claim = 0, tr_force = 0, tr_tick = 0,
            cf_status = 'unknown', cf_since = NULL, cf_code = NULL, cf_error = NULL, cf_at = NULL, fail_count = 0, fail_since = NULL, cf_fail_count = 0, cf_fail_since = NULL WHERE id = ?`).bind(next.url, site.id),
          env.DB.prepare("DELETE FROM events WHERE site_id = ?").bind(site.id),
          env.DB.prepare("DELETE FROM ip_hits WHERE site_id = ?").bind(site.id),
        env.DB.prepare("DELETE FROM cf_ip_hits WHERE site_id = ?").bind(site.id),
          env.DB.prepare("DELETE FROM cf_ip_hits WHERE site_id = ?").bind(site.id),
          env.DB.prepare("UPDATE sites SET cf_last_ips = NULL WHERE id = ?").bind(site.id),
          env.DB.prepare("UPDATE runs SET data = json_remove(data, ?) WHERE package_id = ?").bind(`$."${site.id}"`, site.package_id),
        );
      }
      // Bildirim tercihleri ve sessize alma kişiseldir.
      if ("notifyDown" in b || "notifyUp" in b || typeof b.muted === "boolean") {
        const cur = await env.DB.prepare("SELECT notify_down AS nd, notify_up AS nu, muted AS mu FROM site_prefs WHERE site_id = ? AND device_id = ?")
          .bind(site.id, device.id).first<{ nd: number; nu: number; mu: number }>();
        const nd = "notifyDown" in b ? bool(b.notifyDown) : (cur?.nd ?? 1);
        const nu = "notifyUp" in b ? bool(b.notifyUp) : (cur?.nu ?? 1);
        const mu = typeof b.muted === "boolean" ? bool(b.muted) : (cur?.mu ?? 0);
        st.push(env.DB.prepare(
          "INSERT INTO site_prefs (site_id, device_id, notify_down, notify_up, muted) VALUES (?, ?, ?, ?, ?) ON CONFLICT(site_id, device_id) DO UPDATE SET notify_down = excluded.notify_down, notify_up = excluded.notify_up, muted = excluded.muted",
        ).bind(site.id, device.id, nd, nu, mu));
      }
      await env.DB.batch(st);
      if (urlChanged || codesChanged) {
        const pkg = await memberPackage(env, device.id, site.package_id) as PackageRow;
        if (pkg.monitoring && !next.paused) ctx.waitUntil(firstCheck(env, next, pkg, now, opts).catch(() => undefined));
      }
      return json(await siteState(env, device.id, next, now));
    }

    if (!sub && method === "DELETE") {
      await env.DB.batch([
        env.DB.prepare("DELETE FROM site_prefs WHERE site_id = ?").bind(site.id),
        env.DB.prepare("DELETE FROM events WHERE site_id = ?").bind(site.id),
        env.DB.prepare("DELETE FROM ip_hits WHERE site_id = ?").bind(site.id),
        env.DB.prepare("DELETE FROM cf_ip_hits WHERE site_id = ?").bind(site.id),
        env.DB.prepare("DELETE FROM sites WHERE id = ?").bind(site.id),
      ]);
      return json({ ok: true });
    }

    if (sub === "/check" && method === "POST") {
      const pkg = await memberPackage(env, device.id, site.package_id) as PackageRow;
      if (!pkg.monitoring) return error(409, "monitoring-off");
      const jobs = await jobsFor(env, [site.id]);
      const job = jobs[0] ?? { site, pkg, members: await memberCount(env, pkg.id) };
      const probe = await probeState(env);
      if (trPrimary(probe, pkg)) {
        // Ana durum Türkiye'den: ajana "hemen kontrol et" iletilir (≤30 sn); yurt dışı kontrolü (açıksa) burada yapılır.
        await env.DB.prepare("UPDATE sites SET tr_force = 1 WHERE id = ?").bind(site.id).run();
        if (abroadInfo(probe, pkg)) await runAbroad(env, [job], { ...opts, nowMs: now });
      } else {
        await runJobs(env, [job], toMin(now), opts);
      }
      const fresh = await env.DB.prepare("SELECT * FROM sites WHERE id = ?").bind(site.id).first<SiteRow>();
      return json(fresh ? await siteState(env, device.id, fresh, now) : null);
    }

    if (sub === "/history" && method === "GET") {
      const days = Math.max(1, Math.min(RETENTION_DAYS, Number(url.searchParams.get("days") ?? 7) || 7));
      const runs = await runsOf(env, [site.package_id], toMin(now) - days * 1440);
      const checks = runs.filter((r) => site.id in r.data).map((r) => [r.at * 60_000, r.data[site.id]]);
      const events = (await env.DB.prepare("SELECT at, kind, code, error FROM events WHERE site_id = ? ORDER BY at DESC LIMIT 30")
        .bind(site.id).all()).results;
      // IP dağılımı: her kontrolde dönen ilk IP'nin sayısı
      const ips = await ipStats(env, site.id, now, days);
      // Yurt dışı (Cloudflare) kontrolünde dönen IP'lerin dağılımı (2.3.1)
      const abroadIps = await ipStats(env, site.id, now, days, "cf_ip_hits");
      return json({ checks, events, ips, abroadIps });
    }
  }

  return error(404, "not-found");
}

/** Bakım kapatıldıktan sonra bildirimlerin sessiz kaldığı süre (ms). */
export const MAINTENANCE_GRACE_MS = 5 * 60_000;

function packageJson(p: PackageRow, deviceId: string, members: number, nowMs = 0) {
  return {
    id: p.id, name: p.name, key: p.join_key, isOwner: p.owner_id === deviceId, members,
    retries: p.retries, timeoutS: p.timeout_s, monitoring: p.monitoring !== 0,
    maintenance: p.maintenance === 1,
    maintenanceSince: p.maintenance === 1 ? (p.maintenance_since ?? null) : null,
    quietUntil: p.maintenance !== 1 && (p.quiet_until ?? 0) > nowMs ? p.quiet_until : null,
    vantageTr: (p.vantage_tr ?? 1) === 1,
    vantageGlobal: (p.vantage_global ?? 1) === 1,
    notifyTr: (p.notify_tr ?? 1) === 1,
    notifyGlobal: (p.notify_global ?? 1) === 1,
    createdAt: p.created_at,
  };
}

/** Yeni eklenen ya da adresi değişen sitenin ilk kontrolü. */
async function firstCheck(env: Env, site: SiteRow, pkg: PackageRow, now: number, opts: RunOptions): Promise<void> {
  const members = await memberCount(env, pkg.id);
  const job = { site, pkg, members };
  const probe = await probeState(env);
  if (trPrimary(probe, pkg)) {
    if (abroadInfo(probe, pkg)) await runAbroad(env, [job], { ...opts, nowMs: now });
  } else {
    await runJobs(env, [job], toMin(now), opts);
  }
}

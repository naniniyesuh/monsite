// Uçtan uca: gerçek ajan (agent/agent.py) ↔ gerçek API kodu (handle) ↔ yerel test siteleri.
// Gerekli: python3 ve /etc/hosts'ta site-up.example.com, site-down.example.com, canary.example.com → 127.0.0.1
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFile, spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { FakeD1 } from "./fake-d1.ts";
import { handle } from "../src/api.ts";
import { sha256Hex } from "../src/data.ts";
import type { Env } from "../src/types.ts";

const AGENT_DIR = new URL("../../agent/", import.meta.url).pathname;
const TOKEN = "ab".repeat(32);
const DEV = "dev-e2e-0001";
const SECRET = "e2e_secret_e2e_secret_e2e";
const AUTH = { authorization: `Bearer ${DEV}.${SECRET}` };

function runAgent(api: string, tokenFile: string, canaries: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("python3", [join(AGENT_DIR, "agent.py"), "--once"], {
      env: { ...process.env, UPSITE_API: api, UPSITE_TOKEN_FILE: tokenFile, UPSITE_CANARIES: canaries, NO_PROXY: "*", no_proxy: "*" },
      timeout: 60_000,
    }, (err, stdout, stderr) => (err ? reject(new Error(stderr || String(err))) : resolve(stdout)));
  });
}

test("ajan uçtan uca: Türkiye'ye geçiş, kesinti, internet sorunu", async (t) => {
  const sites = spawn("python3", ["-c", "import test_agent,time; test_agent.serve(18081); time.sleep(600)"], { cwd: AGENT_DIR, stdio: "ignore" });
  t.after(() => sites.kill());
  const env: Env = { DB: new FakeD1(), APNS_TOPIC: "studio.alpp.monsite", AGENT_TOKEN_SHA256: await sha256Hex(TOKEN) };
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const r = new Request(`http://127.0.0.1${req.url}`, {
      method: req.method, headers: req.headers as Record<string, string>, body: chunks.length ? Buffer.concat(chunks) : undefined,
    });
    const out = await handle(env, r, { waitUntil: () => undefined });
    res.writeHead(out.status, { "content-type": "application/json" });
    res.end(await out.text());
  });
  await new Promise<void>((r) => server.listen(18787, "127.0.0.1", r));
  t.after(() => server.close());
  // Test siteleri hazır olana kadar bekle
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch("http://127.0.0.1:18081/ok")).status === 200) break; } catch { /* henüz değil */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  const api = "http://127.0.0.1:18787";
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(api + path, { method, headers: { "content-type": "application/json", ...AUTH }, body: body === undefined ? undefined : JSON.stringify(body) });
    return r.json() as Promise<any>;
  };

  const dir = mkdtempSync(join(tmpdir(), "agent-"));
  const tokenFile = join(dir, "token");
  writeFileSync(tokenFile, TOKEN + "\n");
  const badToken = join(dir, "bad");
  writeFileSync(badToken, "cd".repeat(32));
  const canary = "http://canary.example.com:18081/ok";

  await fetch(api + "/v1/register", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ deviceId: DEV, secret: SECRET }) });
  const pkg = await call("POST", "/v1/packages", { name: "E2E" });
  // Uçtan uca testte kesinti onayı tek kontrol (onay mantığı birim testlerinde)
  await call("PATCH", "/v1/packages/" + pkg.id, { retries: 1 });
  await call("POST", "/v1/packages/" + pkg.id + "/sites", { domains: ["http://site-up.example.com:18081/ok", "http://site-down.example.com:18081/down"], intervalMin: 5 });
  // Toplu eklemede port atılır; test için adresleri porta çevir
  const st0 = await call("GET", "/v1/state");
  for (const s of st0.sites) await call("PATCH", "/v1/sites/" + s.id, { url: s.url.replace(".example.com/", ".example.com:18081/") });

  // Tanınmayan anahtar: 401, ajan çökmeden bekler
  await assert.rejects(runAgent(api, badToken, canary), /401/);

  const out1 = await runAgent(api, tokenFile, canary);
  assert.match(out1, /2 site kontrol edildi, 1 erişilemedi/);
  let st = await call("GET", "/v1/state");
  assert.equal(st.probe.mode, "tr");
  const up = st.sites.find((s: any) => s.url.includes("site-up"));
  const down = st.sites.find((s: any) => s.url.includes("site-down"));
  assert.equal(up.status, "up");
  assert.deepEqual(up.ips, ["127.0.0.1"]);
  assert.equal(down.status, "down");
  assert.equal(down.lastCode, 503);

  // İnternet yok (referans adresler yanıt vermiyor): hiçbir şey gönderilmez/uygulanmaz
  await call("POST", "/v1/sites/" + up.id + "/check", {});
  const out2 = await runAgent(api, tokenFile, "http://site-up.example.com:18099/");
  assert.match(out2, /^10\s*$/m);
  st = await call("GET", "/v1/state");
  assert.equal(st.sites.find((s: any) => s.id === up.id).status, "up");
  assert.equal(st.sites.find((s: any) => s.id === up.id).checkPending, true, "iş hâlâ bekliyor");

  // Bağlantı geri geldi: bekleyen iş yapılır
  const out3 = await runAgent(api, tokenFile, canary);
  assert.match(out3, /1 site kontrol edildi, 0 erişilemedi/);
  st = await call("GET", "/v1/state");
  assert.equal(st.sites.find((s: any) => s.id === up.id).checkPending, false);
});

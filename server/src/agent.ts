// Türkiye kontrol noktası (VPS'te çalışan ajan) için uç noktalar.
//
// Ajan dışarıdan bağlantı kabul etmez; kendisi her ~10 saniyede bir sunucuya sorar:
//   GET  /v1/agent/jobs     → sırası gelen siteler (sahiplenilir, başka yoklamada tekrar verilmez)
//   POST /v1/agent/results  → kontrol sonuçları; ana durum, geçmiş ve bildirimler bunlara göre güncellenir
//   POST /v1/agent/hello    → yalnızca "buradayım" (ör. internet bağlantısı yokken bildirmek için)
// Kimlik: "Authorization: Bearer <anahtar>"; anahtarın SHA-256'sı AGENT_TOKEN_SHA256 listesinde olmalı.
//
// Hatalı alarm koruması: ajan her turda bağımsız referans adresleri de kontrol eder; kendi interneti
// gittiyse sonuçlarını "net.ok = false" ile gönderir ve sunucu bu sonuçları hiç uygulamaz. Ajan 3 dakika
// sessiz kalırsa ana durum donar (bildirim gitmez) ve yöneticilere haber verilir.

import { isDue, toMin } from "./schedule.ts";
import { jobsFor, metaGet, metaSet, PROBE_OFFLINE_MS, sha256Hex } from "./data.ts";
import { applyResults, pushConfig, retriesFor, roundsFor, type RunOptions } from "./monitor.ts";
import { pushResultText, sendPushAnyEnv } from "./apns.ts";
import { langOf, probeMessage } from "./messages.ts";
import type { CheckJob, CheckResult, D1Statement, DeviceRow, Env } from "./types.ts";

const json = (data: unknown, status = 200) => Response.json(data, { status });

/** Bir site sahiplenildikten sonra sonucu bu süre içinde gelmezse yeniden verilir (ms). */
export const CLAIM_MS = 120_000;
/** Kesinti sürerken Türkiye'den yoklama aralığı (ms). */
export const TR_OUTAGE_RECHECK_MS = 30_000;
/** Bir yoklamada verilecek en fazla iş. */
export const MAX_JOBS = 400;
/**
 * Ajanın yoklama aralığı (sn), her yanıtta ajana bildirilir. Kesinti, yeni site ya da "şimdi kontrol et"
 * varken 10 sn; her şey yolundayken 30 sn (veritabanı okuma kotasını korumak için).
 */
export const POLL_S = 10;
export const IDLE_POLL_S = 30;

const ERRORS = new Set(["timeout", "connect", "dns", "tls", "http"]);
const IP_RE = /^(?:\d{1,3}(?:\.\d{1,3}){3}|[0-9a-fA-F:]{2,39})$/;
const ID_RE = /^[A-Za-z0-9-]{1,64}$/;

async function agentAuthed(env: Env, req: Request): Promise<boolean> {
  const m = /^Bearer ([0-9a-f]{64})$/.exec(req.headers.get("authorization") ?? "");
  if (!m) return false;
  const allowed = (env.AGENT_TOKEN_SHA256 ?? "").split(",").map((s) => s.trim().toLowerCase()).filter((s) => /^[0-9a-f]{64}$/.test(s));
  if (allowed.length === 0) return false;
  return allowed.includes(await sha256Hex(m[1]));
}

async function body(req: Request): Promise<Record<string, unknown>> {
  try {
    const b = await req.json();
    return b && typeof b === "object" ? (b as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Bu an için Türkiye'den kontrol edilmesi gereken işler (saf mantık; test edilebilir). */
export function dueForTr(jobs: CheckJob[], nowMs: number): { due: CheckJob[]; scheduled: Set<string> } {
  const tick = toMin(nowMs);
  const due: CheckJob[] = [];
  const scheduled = new Set<string>();
  for (const j of jobs) {
    const s = j.site;
    if ((s.tr_claim ?? 0) > nowMs) continue;
    const last = s.tr_at ?? null;
    const isScheduled = isDue(s.interval_min, s.anchor_min, tick) && (s.tr_tick ?? 0) < tick;
    const want =
      (s.tr_force ?? 0) === 1 ||
      isScheduled ||
      // Yeni eklenen ya da durumu sıfırlanan site: hemen (sonra en geç dakikada bir, durum belli olana kadar)
      (s.status === "unknown" && (last === null || nowMs - last >= 60_000)) ||
      // Şüpheli (kesinti onayı bekleniyor) ya da erişilemez: sıklık ne olursa olsun 30 saniyede bir
      ((s.status === "down" || (s.fail_count ?? 0) > 0) && (last === null || nowMs - last >= TR_OUTAGE_RECHECK_MS));
    if (!want) continue;
    due.push(j);
    if (isScheduled) scheduled.add(s.id);
    if (due.length >= MAX_JOBS) break;
  }
  return { due, scheduled };
}

function inList(ids: string[]): string {
  // Kimlikler sunucuda üretilir ([A-Za-z0-9-]); yine de denetlenir, sonra doğrudan yazılır (parametre sınırı için).
  return ids.filter((id) => ID_RE.test(id)).map((id) => `'${id}'`).join(",");
}

function updateIn(env: Env, sql: string, ids: string[], ...values: unknown[]): D1Statement[] {
  const out: D1Statement[] = [];
  for (let i = 0; i < ids.length; i += 200) {
    const list = inList(ids.slice(i, i + 200));
    if (list) out.push(env.DB.prepare(sql.replace("(?)", `(${list})`)).bind(...values));
  }
  return out;
}

/** Yöneticilere (ADMIN_DEVICE_IDS) bildirim gönderir. */
export async function notifyAdmins(env: Env, online: boolean, netProblem: boolean, nowMs: number, opts: RunOptions = {}): Promise<number> {
  const cfg = pushConfig(env);
  const ids = (env.ADMIN_DEVICE_IDS ?? "").split(",").map((s) => s.trim()).filter((s) => ID_RE.test(s));
  if (!cfg || ids.length === 0) return 0;
  const devices = (await env.DB.prepare(`SELECT * FROM devices WHERE apns_token IS NOT NULL AND id IN (${ids.map(() => "?").join(",")})`)
    .bind(...ids).all<DeviceRow>()).results;
  const st: D1Statement[] = [];
  await Promise.all(devices.map(async (d) => {
    const res = await sendPushAnyEnv(cfg, d.apns_token as string, d.apns_env, { ...probeMessage(online, netProblem, langOf(d.lang)), quiet: false, threadId: "probe" },
      Math.floor(nowMs / 1000), opts.fetchFn);
    st.push(env.DB.prepare("UPDATE devices SET push_at = ?, push_result = ?, apns_env = ? WHERE id = ?").bind(nowMs, pushResultText(res), res.env, d.id));
  }));
  if (st.length) await env.DB.batch(st);
  return devices.length;
}

/**
 * Ajan sağlıklı bir şekilde bağlandı. İlk bağlantıda ana durum Türkiye'ye geçer: o ana kadarki (Cloudflare)
 * durumlar "yurt dışı" sütunlarına taşınır, ana durumlar sıfırlanır. Böylece geçişte sahte "düzeldi"
 * bildirimi gitmez (bilinmiyor → açık bildirim üretmez). Çevrimdışı uyarısı verilmişse "yeniden çevrimiçi" gönderilir.
 */
async function touchSeen(env: Env, nowMs: number, version: string | null, opts: RunOptions): Promise<void> {
  const m = await metaGet(env, ["agent_active", "agent_alert"]);
  const st: D1Statement[] = [metaSet(env, "agent_seen", String(nowMs))];
  if (version) st.push(metaSet(env, "agent_version", version.slice(0, 40)));
  if (m.get("agent_active") !== "1") {
    st.push(metaSet(env, "agent_active", "1"));
    st.push(env.DB.prepare(
      "UPDATE sites SET cf_status = status, cf_since = status_since, cf_code = last_code, cf_error = last_error, cf_last_ips = last_ips, status = 'unknown', status_since = NULL, tr_at = NULL, tr_claim = 0, fail_count = 0, fail_since = NULL, cf_fail_count = 0, cf_fail_since = NULL WHERE package_id IN (SELECT id FROM packages WHERE vantage_tr = 1)",
    ));
  }
  const wasDown = m.get("agent_alert") === "down";
  if (wasDown) st.push(metaSet(env, "agent_alert", "up"));
  await env.DB.batch(st);
  if (wasDown) await notifyAdmins(env, true, false, nowMs, opts);
}

/** Cron'dan: ajan uzun süredir sessizse yöneticileri bir kez uyarır. */
export async function checkProbeHealth(env: Env, nowMs: number, opts: RunOptions = {}): Promise<boolean> {
  const m = await metaGet(env, ["agent_active", "agent_seen", "agent_alert", "agent_net_fail"]);
  if (m.get("agent_active") !== "1") return false;
  const seen = Number(m.get("agent_seen") ?? 0);
  if (nowMs - seen < PROBE_OFFLINE_MS || m.get("agent_alert") === "down") return false;
  const netFail = Number(m.get("agent_net_fail") ?? 0);
  await metaSet(env, "agent_alert", "down").run();
  await notifyAdmins(env, false, netFail > seen, nowMs, opts);
  return true;
}

function parseResult(raw: unknown): (CheckResult & { id: string }) | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== "string" || !ID_RE.test(r.id) || typeof r.ok !== "boolean") return null;
  const code = typeof r.code === "number" && Number.isInteger(r.code) && r.code >= 100 && r.code <= 999 ? r.code : null;
  const error = r.ok ? null : (typeof r.error === "string" && ERRORS.has(r.error) ? r.error : (code !== null ? "http" : "connect"));
  const attempts = typeof r.attempts === "number" && Number.isInteger(r.attempts) ? Math.max(1, Math.min(20, r.attempts)) : 1;
  const ips = Array.isArray(r.ips) ? r.ips.filter((x): x is string => typeof x === "string" && IP_RE.test(x)).slice(0, 8) : [];
  const ms = typeof r.ms === "number" && r.ms >= 0 ? Math.round(Math.min(r.ms, 600_000)) : null;
  return { id: r.id, ok: r.ok, code, error, attempts, ips: ips.length ? ips : null, ms };
}

export async function handleAgent(env: Env, req: Request, path: string, nowMs: number, opts: RunOptions = {}): Promise<Response> {
  if (!(await agentAuthed(env, req))) return json({ error: "unauthorized" }, 401);
  const version = req.headers.get("x-agent-version");

  if (path === "/v1/agent/hello" && req.method === "POST") {
    const b = await body(req);
    const net = (b.net as { ok?: unknown } | undefined)?.ok !== false;
    if (net) await touchSeen(env, nowMs, version, opts);
    else await metaSet(env, "agent_net_fail", String(nowMs)).run();
    return json({ ok: true, serverTime: nowMs, pollS: POLL_S });
  }

  if (path === "/v1/agent/jobs" && req.method === "GET") {
    await touchSeen(env, nowMs, version, opts);
    // Yalnızca Türkiye kontrol noktası açık paketlerin siteleri
    const all = (await jobsFor(env)).filter((j) => (j.pkg.vantage_tr ?? 1) === 1);
    const { due, scheduled } = dueForTr(all, nowMs);
    const busy = due.length > 0 || all.some((j) => j.site.status !== "up" || (j.site.fail_count ?? 0) > 0 || (j.site.tr_force ?? 0) === 1);
    const ids = due.map((j) => j.site.id);
    const st = [
      ...updateIn(env, "UPDATE sites SET tr_claim = ?, tr_force = 0 WHERE id IN (?)", ids, nowMs + CLAIM_MS),
      ...updateIn(env, "UPDATE sites SET tr_tick = ? WHERE id IN (?)", [...scheduled], toMin(nowMs)),
    ];
    if (st.length) await env.DB.batch(st);
    return json({
      serverTime: nowMs,
      pollS: busy ? POLL_S : IDLE_POLL_S,
      jobs: due.map((j) => ({
        id: j.site.id,
        url: j.site.url,
        timeoutS: j.pkg.timeout_s,
        // Her kontrol tek deneme; kesinti onayı art arda kontrollerle (30 sn arayla) sunucuda yapılır
        retries: retriesFor(j),
        rounds: roundsFor(j),
      })),
    });
  }

  if (path === "/v1/agent/results" && req.method === "POST") {
    const b = await body(req);
    const list = (Array.isArray(b.results) ? b.results : []).slice(0, MAX_JOBS * 2).map(parseResult)
      .filter((r): r is CheckResult & { id: string } => r !== null);
    const ids = [...new Set(list.map((r) => r.id))];
    const netOk = (b.net as { ok?: unknown } | undefined)?.ok === true;
    if (!netOk) {
      // Ajanın kendi interneti sorunlu: sonuçlar güvenilmez, hiçbiri uygulanmaz; işler yeniden verilir.
      const st = [metaSet(env, "agent_net_fail", String(nowMs)), ...updateIn(env, "UPDATE sites SET tr_claim = 0 WHERE id IN (?)", ids)];
      await env.DB.batch(st);
      return json({ accepted: 0, discarded: list.length });
    }
    await touchSeen(env, nowMs, version, opts);
    const jobs = (await jobsFor(env, ids)).filter((j) => (j.pkg.vantage_tr ?? 1) === 1);
    // Yalnızca sahiplenilmiş (bu ajana verilmiş) işlerin sonucu kabul edilir.
    const byId = new Map(list.map((r) => [r.id, r]));
    const valid = jobs.filter((j) => (j.site.tr_claim ?? 0) > 0 && byId.has(j.site.id));
    const results = valid.map((j) => byId.get(j.site.id) as CheckResult);
    const t = await applyResults(env, valid, results, toMin(nowMs), { ...opts, nowMs }, "tr");
    // İzlemesi kapatılmış ya da silinmiş sitelerin sahiplenmesini bırak.
    const leftover = ids.filter((id) => !valid.some((j) => j.site.id === id));
    if (leftover.length) await env.DB.batch(updateIn(env, "UPDATE sites SET tr_claim = 0 WHERE id IN (?)", leftover));
    return json({ accepted: valid.length, changes: t.length });
  }

  return json({ error: "not-found" }, 404);
}

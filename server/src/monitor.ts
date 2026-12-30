// Kontrolleri çalıştırır, durum değişikliklerini kaydeder ve bildirim gönderir.

import { checkWithRetries, resolveIps } from "./check.ts";
import { applyCodes } from "./codes.ts";
import { pushResultText, sendPushAnyEnv, type PushConfig } from "./apns.ts";
import { downMessage, inQuietHours, langOf, trPlace, upMessage } from "./messages.ts";
import { recipientsFor, type Recipient } from "./data.ts";
import { coloInfo } from "./colo.ts";
import type { CheckJob, CheckResult, D1Statement, Env, PackageRow, SiteRow } from "./types.ts";

type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export interface RunOptions {
  fetchFn?: FetchFn;
  retryWaitMs?: number;
  nowMs?: number;
  /** Kesinti sırasındaki ara kontrolün gecikmesi (testlerde 0) */
  outageRecheckMs?: number;
}

/** Kesinti sürerken sitenin yoklanma aralığı (sn). Sıklık ne olursa olsun bu aralıkla bakılır. */
export const OUTAGE_RECHECK_S = 30;

/**
 * Bu kontrolde başarısızlık halinde kaç kez daha denenecek. Site zaten erişilemez durumdaysa
 * tekrar deneme yapılmaz: amaç yalnızca düzeldiği anı yakalamak, tek başarılı yanıt yeterli.
 */
/** Her kontrol tek deneme: kesinti onayı art arda yapılan kontrollerle sağlanır (bkz. decide). */
export function retriesFor(_job: CheckJob): number {
  return 0;
}

/** Kesinti ilan etmek için üst üste başarısız olması gereken kontrol sayısı (paketin "tekrar deneme" ayarı). */
export function confirmChecks(pkg: PackageRow): number {
  return Math.max(1, Math.min(10, pkg.retries || 5));
}

/** Şüpheli ya da erişilemez sitelere bu aralıkla yeniden bakılır (sn). */
export const SUSPECT_RECHECK_S = 30;

export interface Decision {
  to: "up" | "down" | null;
  failCount: number;
  failSince: number | null;
}

/**
 * Bir kontrol sonucunun etkisi. Başarılı: sayaç sıfırlanır, durum "açık" olur. Başarısız: sayaç artar;
 * site zaten erişilemezse bir şey değişmez; sayaç onay sayısına ulaşınca kesinti başlar.
 */
export function decide(status: SiteRow["status"], failCount: number, failSince: number | null, ok: boolean, need: number, nowMs: number): Decision {
  if (ok) return { to: status === "up" ? null : "up", failCount: 0, failSince: null };
  const n = failCount + 1;
  const since = failSince ?? nowMs;
  if (status === "down") return { to: null, failCount: n, failSince: since };
  return { to: n >= need ? "down" : null, failCount: n, failSince: since };
}

/**
 * Kesinti ilan etmek için arka arkaya başarısız olması gereken tur sayısı. Bir tur = ilk deneme + tekrarlar.
 * İlk tur başarısız olursa ikinci tur hemen ardından yapılır; ikisi de başarısızsa site erişilemez sayılır
 * ve bildirim gider. Site zaten erişilemezse tek deneme yapılır (yalnızca düzelme aranır).
 */
export const CONFIRM_ROUNDS = 1;

export function roundsFor(_job: CheckJob): number {
  return 1;
}

async function checkRounds(job: CheckJob, fetchFn: FetchFn, waitMs: number): Promise<CheckResult> {
  const timeout = job.pkg.timeout_s * 1000;
  let r = await checkWithRetries(job.site.url, timeout, retriesFor(job), fetchFn, waitMs);
  for (let round = 1; !r.ok && round < roundsFor(job); round++) {
    if (waitMs > 0) await new Promise((res) => setTimeout(res, waitMs));
    const next = await checkWithRetries(job.site.url, timeout, retriesFor(job), fetchFn, waitMs);
    r = { ...next, attempts: r.attempts + next.attempts };
  }
  return r;
}

export function pushConfig(env: Env): PushConfig | null {
  if (!env.APNS_KEY || !env.APNS_KEY_ID || !env.APNS_TEAM_ID) return null;
  return { p8: env.APNS_KEY, keyId: env.APNS_KEY_ID, teamId: env.APNS_TEAM_ID, topic: env.APNS_TOPIC };
}

export interface Transition {
  site: SiteRow;
  pkg: PackageRow;
  result: CheckResult;
  from: SiteRow["status"];
  to: "up" | "down";
}


/**
 * Geçiş için bu üyeye bildirim gidecek mi? Sessize alınmışsa (site ya da paket, telefona özel) hayır;
 * kesinti: notify_down; düzelme: yalnızca önceki durum "down" ise.
 */
export function shouldNotify(t: Transition, r: { nd: number; nu: number; smu?: number; pmu?: number }): boolean {
  if (r.smu === 1 || r.pmu === 1) return false;
  if (t.to === "down") return r.nd === 1;
  return t.from === "down" && r.nu === 1;
}

/**
 * Paket bakımdaysa ya da bakım yeni kapatıldıysa (sessiz süre) bu geçiş hiç kimseye bildirilmez:
 * bakım sırasındaki kesinti ve düzelmeler yutulur.
 */
export function packageSilenced(pkg: PackageRow, nowMs: number): boolean {
  return pkg.maintenance === 1 || (pkg.quiet_until ?? 0) > nowMs;
}

/** Siteleri kontrol eder (Cloudflare'den). DNS çözümlemesi isteğe bağlı. */
export async function checkJobs(jobs: CheckJob[], opts: RunOptions = {}, withDns = true): Promise<CheckResult[]> {
  const fetchFn = opts.fetchFn ?? fetch;
  return Promise.all(jobs.map(async (j): Promise<CheckResult> => {
    const [r, ips] = await Promise.all([
      checkRounds(j, fetchFn, opts.retryWaitMs ?? 2000),
      withDns ? resolveIps(j.site.url, fetchFn) : Promise.resolve(null),
    ]);
    return { ...r, ips };
  }));
}

/** Cloudflare'den kontrol edip ana durum olarak uygular (Türkiye kontrol noktası yokken). */
export async function runJobs(env: Env, jobs: CheckJob[], tickMin: number, opts: RunOptions = {}): Promise<Transition[]> {
  if (jobs.length === 0) return [];
  const results = await checkJobs(jobs, opts);
  return applyResults(env, jobs, results, tickMin, opts, "cf");
}

/** Cloudflare'den kontrol edip yalnızca "yurt dışı" sonucu olarak kaydeder (bildirim yok). */
export async function runAbroad(env: Env, jobs: CheckJob[], opts: RunOptions = {}): Promise<number> {
  if (jobs.length === 0) return 0;
  // Deneme sayısı yurt dışı durumuna göre: yurt dışından zaten erişilemiyorsa tek deneme, değilse iki tam tur
  const asAbroad = jobs.map((j) => ({ ...j, site: { ...j.site, status: j.site.cf_status ?? "unknown" } }));
  // IP'ler Cloudflare'in çözümlemesiyle (Türkiye'dekinden farklı olabilir: GSLB)
  const results = await checkJobs(asAbroad, opts, true);
  await applyAbroad(env, jobs, results, opts.nowMs ?? Date.now(), opts);
  return jobs.length;
}

/**
 * Yurt dışı sonuçlarını kaydeder. Durum değişirse (iki tam turla doğrulanmış) paketin yurt dışı bildirimleri
 * açıksa ve paket bakımda değilse üyelere "yurt dışından erişilemiyor / tekrar erişilebilir" bildirimi gider.
 */
export async function applyAbroad(env: Env, jobs: CheckJob[], results: CheckResult[], nowMs: number, opts: RunOptions = {}): Promise<Transition[]> {
  const st: D1Statement[] = [];
  let transitions: Transition[] = [];
  const day = Math.floor(nowMs / 86_400_000);
  jobs.forEach((job, i) => {
    const r = applyCodes(results[i], job.site.ok_codes);
    const from = job.site.cf_status ?? "unknown";
    if (r.ips && r.ips.length) {
      st.push(env.DB.prepare(
        "INSERT INTO cf_ip_hits (site_id, day, ip, hits) VALUES (?, ?, ?, 1) ON CONFLICT(site_id, day, ip) DO UPDATE SET hits = hits + 1",
      ).bind(job.site.id, day, r.ips[0]));
      const ipsJson = JSON.stringify(r.ips);
      if (ipsJson !== job.site.cf_last_ips) st.push(env.DB.prepare("UPDATE sites SET cf_last_ips = ? WHERE id = ?").bind(ipsJson, job.site.id));
    }
    const d = decide(from, job.site.cf_fail_count ?? 0, job.site.cf_fail_since ?? null, r.ok, confirmChecks(job.pkg), nowMs);
    if (d.to) {
      st.push(env.DB.prepare("UPDATE sites SET cf_status = ?, cf_since = ?, cf_code = ?, cf_error = ?, cf_at = ?, cf_fail_count = ?, cf_fail_since = ? WHERE id = ? AND cf_status = ?")
        .bind(d.to, nowMs, r.code, r.error, nowMs, d.failCount, d.failSince, job.site.id, from));
      const result = d.to === "down" ? { ...r, attempts: d.failCount, firstFailAt: d.failSince } : r;
      // Bildirim metni için önceki kesintinin başlangıcı status_since olarak taşınır
      transitions.push({ site: { ...job.site, status_since: job.site.cf_since ?? null }, pkg: job.pkg, result, from, to: d.to });
    } else {
      st.push(env.DB.prepare("UPDATE sites SET cf_code = ?, cf_error = ?, cf_at = ?, cf_fail_count = ?, cf_fail_since = ? WHERE id = ?")
        .bind(r.code, r.error, nowMs, d.failCount, d.failSince, job.site.id));
    }
  });
  if (st.length) await env.DB.batch(st);
  if (transitions.length === 0) return transitions;
  const won = new Set((await env.DB.prepare(
    `SELECT id FROM sites WHERE cf_since = ? AND id IN (${transitions.map(() => "?").join(",")})`,
  ).bind(nowMs, ...transitions.map((t) => t.site.id)).all<{ id: string }>()).results.map((x) => x.id));
  transitions = transitions.filter((t) => won.has(t.site.id));
  const notifiable = transitions.filter((t) => !packageSilenced(t.pkg, nowMs) && t.site.muted_all !== 1 && (t.pkg.notify_global ?? 1) === 1);
  if (notifiable.length) {
    const city = await globalCity(env);
    await sendTransitionPushes(env, notifiable, nowMs, opts.fetchFn ?? fetch, (t, d) => {
      const lang = langOf(d.lang);
      return t.to === "down"
        ? downMessage(t.site.name, t.result.code, t.result.error, t.result.attempts, nowMs, d.tz, lang, city, t.result.firstFailAt ?? null)
        : upMessage(t.site.name, t.site.status_since, nowMs, lang, city);
    }, "abroad-");
  }
  return transitions;
}

/**
 * Kontrol sonuçlarını ana durum olarak uygular: geçmiş, IP'ler, durum geçişleri, olaylar ve bildirimler.
 * source "tr": sonuçlar Türkiye kontrol noktasından geldi (ajanın kontrol zamanı ve sahiplenmesi güncellenir).
 */
export async function applyResults(env: Env, jobs: CheckJob[], results: CheckResult[], tickMin: number, opts: RunOptions = {}, source: "cf" | "tr" = "cf"): Promise<Transition[]> {
  if (jobs.length === 0) return [];
  const fetchFn = opts.fetchFn ?? fetch;
  const nowMs = opts.nowMs ?? Date.now();
  const day = Math.floor(nowMs / 86_400_000);
  void pushConfig;

  const statements: D1Statement[] = [];
  const perPackage = new Map<string, Record<string, number>>();
  let transitions: Transition[] = [];

  jobs.forEach((job, i) => {
    // Başarılı sayılan kodlar sitenin ayarına göre (varsayılan 200–299)
    const r = applyCodes(results[i], job.site.ok_codes);
    const runData = perPackage.get(job.pkg.id) ?? {};
    runData[job.site.id] = r.ok ? (r.code ?? 200) : (r.code ?? -1);
    perPackage.set(job.pkg.id, runData);
    if (source === "tr") {
      statements.push(env.DB.prepare("UPDATE sites SET tr_at = ?, tr_claim = 0 WHERE id = ?").bind(nowMs, job.site.id));
    }

    if (r.ips && r.ips.length) {
      // IP dağılımı: günlük sayaç (ilk IP bağlanılan kabul edilir); son yanıt yalnızca değiştiğinde yazılır.
      statements.push(env.DB.prepare(
        "INSERT INTO ip_hits (site_id, day, ip, hits) VALUES (?, ?, ?, 1) ON CONFLICT(site_id, day, ip) DO UPDATE SET hits = hits + 1",
      ).bind(job.site.id, day, r.ips[0]));
      const ipsJson = JSON.stringify(r.ips);
      if (ipsJson !== job.site.last_ips) {
        statements.push(env.DB.prepare("UPDATE sites SET last_ips = ? WHERE id = ?").bind(ipsJson, job.site.id));
      }
    }

    const d = decide(job.site.status, job.site.fail_count ?? 0, job.site.fail_since ?? null, r.ok, confirmChecks(job.pkg), nowMs);
    if (d.failCount !== (job.site.fail_count ?? 0) || d.failSince !== (job.site.fail_since ?? null)) {
      statements.push(env.DB.prepare("UPDATE sites SET fail_count = ?, fail_since = ? WHERE id = ?").bind(d.failCount, d.failSince, job.site.id));
    }
    if (d.to) {
      // Durum yalnızca okunduğu haliyle duruyorsa değişir: çakışan iki kontrol aynı geçişi iki kez yazmaz/bildirmez.
      const result = d.to === "down" ? { ...r, attempts: d.failCount, firstFailAt: d.failSince } : r;
      statements.push(env.DB.prepare(
        "UPDATE sites SET status = ?, status_since = ?, last_code = ?, last_error = ? WHERE id = ? AND status = ?",
      ).bind(d.to, nowMs, r.code, r.error, job.site.id, job.site.status));
      if (!(job.site.status === "unknown" && d.to === "up")) {
        statements.push(env.DB.prepare(
          "INSERT INTO events (site_id, device_id, at, kind, code, error) SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM sites WHERE id = ? AND status = ? AND status_since = ?)",
        ).bind(job.site.id, job.site.device_id, nowMs, d.to, r.code, r.error, job.site.id, d.to, nowMs));
      }
      transitions.push({ site: job.site, pkg: job.pkg, result, from: job.site.status, to: d.to });
    } else if (!r.ok && (job.site.last_code !== r.code || job.site.last_error !== r.error)) {
      statements.push(env.DB.prepare("UPDATE sites SET last_code = ?, last_error = ? WHERE id = ?")
        .bind(r.code, r.error, job.site.id));
    }
  });

  for (const [packageId, data] of perPackage) {
    statements.push(env.DB.prepare(
      // Aynı dakikada aynı paket için ikinci bir grup ya da "şimdi kontrol et" sonuçları birleştirilir.
      "INSERT INTO runs (package_id, at_min, data) VALUES (?, ?, ?) ON CONFLICT(package_id, at_min) DO UPDATE SET data = json_patch(runs.data, excluded.data)",
    ).bind(packageId, tickMin, JSON.stringify(data)));
  }
  if (statements.length) await env.DB.batch(statements);
  if (transitions.length === 0) return transitions;

  // Geçişi gerçekten bu çalışma yazdıysa bildirilir (çakışan başka bir kontrol önce yazdıysa atlanır).
  const won = new Set((await env.DB.prepare(
    `SELECT id FROM sites WHERE status_since = ? AND id IN (${transitions.map(() => "?").join(",")})`,
  ).bind(nowMs, ...transitions.map((t) => t.site.id)).all<{ id: string }>()).results.map((x) => x.id));
  transitions = transitions.filter((t) => won.has(t.site.id));

  // Bakımdaki paketlerin ve bu kontrol noktasının bildirimleri kapatılmış paketlerin geçişleri kaydedilir ama bildirilmez.
  // Paketteki herkes için sessize alınmış sitelerin geçişleri de bildirilmez.
  const notifiable = transitions.filter((t) => !packageSilenced(t.pkg, nowMs) && t.site.muted_all !== 1
    && (source === "tr" ? (t.pkg.notify_tr ?? 1) : (t.pkg.notify_global ?? 1)) === 1);
  // Türkiye kontrol noktası bağlıyken başlıkta kontrolün yapıldığı şehir yazar: "X erişilemiyor (İstanbul)" /
  // "(Amsterdam)". Ajan yokken (yalnızca Cloudflare) şehir yazılmaz; eski bildirimlerle aynı.
  const cfCity = notifiable.length && source === "cf" && (await probeActive(env)) ? await globalCity(env) : null;
  await sendTransitionPushes(env, notifiable, nowMs, fetchFn, (t, d) => {
    const lang = langOf(d.lang);
    const place = source === "tr" ? trPlace(lang) : cfCity;
    return t.to === "down"
      ? downMessage(t.site.name, t.result.code, t.result.error, t.result.attempts, nowMs, d.tz, lang, place, t.result.firstFailAt ?? null)
      : upMessage(t.site.name, t.site.status_since, nowMs, lang, place);
  }, "");
  return transitions;
}


/** Cloudflare kontrollerinin yapıldığı şehir (ör. Amsterdam) */
async function globalCity(env: Env): Promise<string | null> {
  const r = await env.DB.prepare("SELECT value FROM meta WHERE key = 'cf_colo'").first<{ value: string }>();
  return coloInfo(r?.value).city;
}

async function probeActive(env: Env): Promise<boolean> {
  if (!(env.AGENT_TOKEN_SHA256 ?? "").trim()) return false;
  const r = await env.DB.prepare("SELECT value FROM meta WHERE key = 'agent_active'").first<{ value: string }>();
  return r?.value === "1";
}

/** Geçişleri, sessize almamış ve tercihi uyan üyelere bildirir. */
export async function sendTransitionPushes(env: Env, transitions: Transition[], nowMs: number, fetchFn: RunOptions["fetchFn"],
  textFor: (t: Transition, d: Recipient) => { title: string; body: string }, kindPrefix: string): Promise<number> {
  const cfg = pushConfig(env);
  if (!cfg || transitions.length === 0) return 0;
  const byId = new Map(transitions.map((t) => [t.site.id, t]));
  const recipients = (await recipientsFor(env, transitions.map((t) => t.site)))
    .filter((r) => r.apns_token && shouldNotify(byId.get(r.site_id) as Transition, r));
  const invalid: string[] = [];
  const pushLog: D1Statement[] = [];
  await Promise.all(recipients.map(async (d) => {
    const t = byId.get(d.site_id) as Transition;
    const quiet = inQuietHours(nowMs, d.tz, d.quiet_start, d.quiet_end);
    const res = await sendPushAnyEnv(cfg, d.apns_token as string, d.apns_env, {
      ...textFor(t, d), quiet, threadId: t.site.id, data: { siteId: t.site.id, kind: kindPrefix + t.to },
    }, Math.floor(nowMs / 1000), fetchFn);
    pushLog.push(env.DB.prepare("UPDATE devices SET push_at = ?, push_result = ?, apns_env = ? WHERE id = ?")
      .bind(nowMs, pushResultText(res), res.env, d.id));
    // Yalnızca Apple jetonun artık geçerli olmadığını kesin söylediğinde silinir.
    if (res.outcome === "invalid-token" && res.reason !== "BadDeviceToken") invalid.push(d.id);
  }));
  const after = [...pushLog, ...[...new Set(invalid)].map((id) =>
    env.DB.prepare("UPDATE devices SET apns_token = NULL WHERE id = ?").bind(id))];
  if (after.length) await env.DB.batch(after);
  return recipients.length;
}

/** Bir grup için "dış istek" maliyeti: en kötü durumda tüm turların denemeleri + DNS çözümlemesi + olası bildirim. */
export function jobCost(job: CheckJob): number {
  // Turlar × denemeler + DNS (A) + durum değişirse her üyeye birer bildirim (BadDeviceToken için olası ikinci
  // deneme ve A kaydı olmayan sitelerdeki AAAA sorgusu hariç).
  return roundsFor(job) * (retriesFor(job) + 1) + 1 + Math.max(1, job.members);
}

/** İşleri, her grup ücretsiz plandaki istek sınırının altında kalacak şekilde böler. */
export function makeBatches(jobs: CheckJob[], budget = 40): CheckJob[][] {
  const batches: CheckJob[][] = [];
  let current: CheckJob[] = [];
  let used = 0;
  for (const job of jobs) {
    const c = jobCost(job);
    if (current.length && used + c > budget) {
      batches.push(current);
      current = [];
      used = 0;
    }
    current.push(job);
    used += c;
  }
  if (current.length) batches.push(current);
  return batches;
}

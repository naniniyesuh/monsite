// Veritabanı yardımcıları ve istemciye dönen JSON biçimleri.

import { nextRun } from "./schedule.ts";
import { coloInfo } from "./colo.ts";
import type { CheckJob, DeviceRow, Env, PackageRow, SiteRow } from "./types.ts";

export const RETENTION_DAYS = 8;

export const limits = (env: Env) => ({
  sitesPerPackage: Number(env.MAX_SITES_PER_PACKAGE ?? 500),
  monitoredPerPackage: Number(env.MAX_MONITORED_PER_PACKAGE ?? 50),
  packagesPerDevice: Number(env.MAX_PACKAGES_PER_DEVICE ?? 5),
  members: Number(env.MAX_MEMBERS ?? 20),
  packages: Number(env.MAX_PACKAGES ?? 300),
});

export async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function getDevice(env: Env, id: string): Promise<DeviceRow | null> {
  return env.DB.prepare("SELECT * FROM devices WHERE id = ?").bind(id).first<DeviceRow>();
}

export function isAdmin(env: Env, deviceId: string): boolean {
  return (env.ADMIN_DEVICE_IDS ?? "").split(",").map((s) => s.trim()).filter(Boolean).includes(deviceId);
}

// ---------------------------------------------------------------- paketler

const KEY_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";

/** 12 karakterlik katılım anahtarı; uygulama XXXX-XXXX-XXXX olarak gösterir. */
export function newJoinKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return [...bytes].map((b) => KEY_ALPHABET[b % KEY_ALPHABET.length]).join("");
}

/** Kullanıcının yazdığı anahtarı karşılaştırılabilir hale getirir (tire, boşluk, küçük harf). */
export function normalizeKey(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const k = raw.toUpperCase().replace(/[^0-9A-Z]/g, "");
  return k.length >= 8 && k.length <= 32 ? k : null;
}

export async function packagesOf(env: Env, deviceId: string): Promise<PackageRow[]> {
  const r = await env.DB.prepare(
    "SELECT p.* FROM packages p JOIN members m ON m.package_id = p.id WHERE m.device_id = ? ORDER BY m.joined_at, p.created_at",
  ).bind(deviceId).all<PackageRow>();
  return r.results;
}

export async function memberPackage(env: Env, deviceId: string, packageId: string): Promise<PackageRow | null> {
  return env.DB.prepare(
    "SELECT p.* FROM packages p JOIN members m ON m.package_id = p.id WHERE m.device_id = ? AND p.id = ?",
  ).bind(deviceId, packageId).first<PackageRow>();
}

export async function memberCount(env: Env, packageId: string): Promise<number> {
  const r = await env.DB.prepare("SELECT COUNT(*) AS n FROM members WHERE package_id = ?").bind(packageId).first<{ n: number }>();
  return r?.n ?? 0;
}

export async function createPackage(env: Env, deviceId: string, name: string, nowMs: number, from?: { retries: number; timeout_s: number }, monitoring = true): Promise<PackageRow> {
  const pkg: PackageRow = {
    id: crypto.randomUUID(), name, join_key: newJoinKey(), owner_id: deviceId,
    retries: Math.max(from?.retries ?? 5, 1), timeout_s: from?.timeout_s ?? 15, monitoring: monitoring ? 1 : 0, created_at: nowMs,
  };
  await env.DB.batch([
    env.DB.prepare("INSERT INTO packages (id, name, join_key, owner_id, retries, timeout_s, monitoring, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(pkg.id, pkg.name, pkg.join_key, pkg.owner_id, pkg.retries, pkg.timeout_s, pkg.monitoring, nowMs),
    env.DB.prepare("INSERT INTO members (package_id, device_id, joined_at) VALUES (?, ?, ?)").bind(pkg.id, deviceId, nowMs),
    adminLog(env, nowMs, "created", pkg.id, name),
  ]);
  return pkg;
}

export function adminLog(env: Env, at: number, kind: string, packageId: string | null, text: string) {
  return env.DB.prepare("INSERT INTO admin_log (at, kind, package_id, text) VALUES (?, ?, ?, ?)").bind(at, kind, packageId, text.slice(0, 200));
}

/** Paketi ve ona ait her şeyi siler. */
export function deletePackageStatements(env: Env, packageId: string) {
  return [
    env.DB.prepare("DELETE FROM site_prefs WHERE site_id IN (SELECT id FROM sites WHERE package_id = ?)").bind(packageId),
    env.DB.prepare("DELETE FROM events WHERE site_id IN (SELECT id FROM sites WHERE package_id = ?)").bind(packageId),
    env.DB.prepare("DELETE FROM ip_hits WHERE site_id IN (SELECT id FROM sites WHERE package_id = ?)").bind(packageId),
    env.DB.prepare("DELETE FROM cf_ip_hits WHERE site_id IN (SELECT id FROM sites WHERE package_id = ?)").bind(packageId),
    env.DB.prepare("DELETE FROM sites WHERE package_id = ?").bind(packageId),
    env.DB.prepare("DELETE FROM runs WHERE package_id = ?").bind(packageId),
    env.DB.prepare("DELETE FROM members WHERE package_id = ?").bind(packageId),
    env.DB.prepare("DELETE FROM packages WHERE id = ?").bind(packageId),
  ];
}

/**
 * Üyeyi paketten çıkarır. Son üyeyse paket silinir; sahibi ayrılırsa sahiplik en eski üyeye geçer.
 * Döndürülen ifadeler tek batch'te çalıştırılmalı.
 */
export async function leaveStatements(env: Env, pkg: PackageRow, deviceId: string, nowMs: number) {
  const others = (await env.DB.prepare("SELECT device_id FROM members WHERE package_id = ? AND device_id != ? ORDER BY joined_at")
    .bind(pkg.id, deviceId).all<{ device_id: string }>()).results;
  if (others.length === 0) return [...deletePackageStatements(env, pkg.id), adminLog(env, nowMs, "deleted", pkg.id, pkg.name)];
  const st = [
    env.DB.prepare("DELETE FROM members WHERE package_id = ? AND device_id = ?").bind(pkg.id, deviceId),
    env.DB.prepare("DELETE FROM site_prefs WHERE device_id = ? AND site_id IN (SELECT id FROM sites WHERE package_id = ?)").bind(deviceId, pkg.id),
  ];
  if (pkg.owner_id === deviceId) st.push(env.DB.prepare("UPDATE packages SET owner_id = ? WHERE id = ?").bind(others[0].device_id, pkg.id));
  return st;
}

// ---------------------------------------------------------------- kontroller

const chunks = <T>(arr: T[], n: number) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));

export async function jobsFor(env: Env, siteIds?: string[]): Promise<CheckJob[]> {
  let sites: SiteRow[];
  if (siteIds) {
    if (siteIds.length === 0) return [];
    sites = (await env.DB.prepare(`SELECT s.* FROM sites s JOIN packages p ON p.id = s.package_id WHERE s.paused = 0 AND p.monitoring = 1 AND s.id IN (${siteIds.map(() => "?").join(",")})`)
      .bind(...siteIds).all<SiteRow>()).results;
  } else {
    // İzlemesi kapalı paketlerin siteleri kontrol edilmez.
    sites = (await env.DB.prepare("SELECT s.* FROM sites s JOIN packages p ON p.id = s.package_id WHERE s.paused = 0 AND p.monitoring = 1").all<SiteRow>()).results;
  }
  if (sites.length === 0) return [];
  const ids = [...new Set(sites.map((s) => s.package_id))];
  const pkgs = new Map<string, PackageRow & { members: number }>();
  for (const chunk of chunks(ids, 90)) {
    const rows = (await env.DB.prepare(
      `SELECT p.*, (SELECT COUNT(*) FROM members m WHERE m.package_id = p.id) AS members FROM packages p WHERE p.id IN (${chunk.map(() => "?").join(",")})`,
    ).bind(...chunk).all<PackageRow & { members: number }>()).results;
    for (const p of rows) pkgs.set(p.id, p);
  }
  return sites.filter((s) => pkgs.has(s.package_id)).map((s) => {
    const p = pkgs.get(s.package_id) as PackageRow & { members: number };
    return { site: s, pkg: p, members: p.members };
  });
}

export interface Recipient extends DeviceRow { site_id: string; nd: number; nu: number; smu: number; pmu: number }

/** Durumu değişen siteler için bildirim alacak üyeler (tercihleriyle). */
export async function recipientsFor(env: Env, sites: SiteRow[]): Promise<Recipient[]> {
  if (sites.length === 0) return [];
  const out: Recipient[] = [];
  for (const chunk of chunks(sites, 40)) {
    const r = await env.DB.prepare(
      `SELECT d.*, s.id AS site_id, COALESCE(sp.notify_down, 1) AS nd, COALESCE(sp.notify_up, 1) AS nu,
              COALESCE(sp.muted, 0) AS smu, COALESCE(pp.muted, 0) AS pmu
       FROM sites s
       JOIN members m ON m.package_id = s.package_id
       JOIN devices d ON d.id = m.device_id
       LEFT JOIN site_prefs sp ON sp.site_id = s.id AND sp.device_id = d.id
       LEFT JOIN package_prefs pp ON pp.package_id = s.package_id AND pp.device_id = d.id
       WHERE s.id IN (${chunk.map(() => "?").join(",")})`,
    ).bind(...chunk.map((s) => s.id)).all<Recipient>();
    out.push(...r.results);
  }
  return out;
}

interface RunRow { package_id: string; at_min: number; data: string }

export async function runsOf(env: Env, packageIds: string[], sinceMin: number): Promise<{ pkg: string; at: number; data: Record<string, number> }[]> {
  if (packageIds.length === 0) return [];
  const r = await env.DB.prepare(
    `SELECT package_id, at_min, data FROM runs WHERE package_id IN (${packageIds.map(() => "?").join(",")}) AND at_min >= ? ORDER BY at_min DESC`,
  ).bind(...packageIds, sinceMin).all<RunRow>();
  return r.results.map((row) => {
    let data: Record<string, number> = {};
    try { data = JSON.parse(row.data); } catch { /* bozuk satırı atla */ }
    return { pkg: row.package_id, at: row.at_min, data };
  });
}

export interface Prefs { nd: number; nu: number; mu?: number }

// ---------------------------------------------------------------- Türkiye kontrol noktası

/** Ajan bu süreden uzun süredir yoklamadıysa çevrimdışı sayılır (ms). */
export const PROBE_OFFLINE_MS = 3 * 60_000;

export interface ProbeState {
  /** Sunucuda ajan anahtarı tanımlı mı */
  configured: boolean;
  /** Ajan en az bir kez bağlandı: ana durum Türkiye'den belirlenir */
  active: boolean;
  seenAt: number | null;
  /** Ajanın kendi internet bağlantısı en son ne zaman sorunluydu */
  netFailAt: number | null;
  alert: string | null;
  /** Cloudflare kontrollerinin yapıldığı veri merkezi (IATA kodu, ör. FRA) ve ülke (ör. DE) */
  globalColo: string | null;
  globalCountry: string | null;
}

export async function metaGet(env: Env, keys: string[]): Promise<Map<string, string>> {
  const r = await env.DB.prepare(`SELECT key, value FROM meta WHERE key IN (${keys.map(() => "?").join(",")})`)
    .bind(...keys).all<{ key: string; value: string }>();
  return new Map(r.results.map((x) => [x.key, x.value]));
}

export function metaSet(env: Env, key: string, value: string) {
  return env.DB.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(key, value);
}

export function agentConfigured(env: Env): boolean {
  return (env.AGENT_TOKEN_SHA256 ?? "").split(",").some((s) => /^[0-9a-f]{64}$/.test(s.trim()));
}

export async function probeState(env: Env): Promise<ProbeState> {
  const m = await metaGet(env, ["agent_active", "agent_seen", "agent_net_fail", "agent_alert", "cf_colo", "cf_loc"]);
  const configured = agentConfigured(env);
  return {
    globalColo: m.get("cf_colo") ?? null,
    globalCountry: m.get("cf_loc") ?? null,
    configured,
    active: configured && m.get("agent_active") === "1",
    seenAt: m.has("agent_seen") ? Number(m.get("agent_seen")) : null,
    netFailAt: m.has("agent_net_fail") ? Number(m.get("agent_net_fail")) : null,
    alert: m.get("agent_alert") ?? null,
  };
}

/** Bu paketin ana durumu Türkiye'den mi belirleniyor (ajan bağlı ve paketin Türkiye kontrol noktası açık) */
export function trPrimary(probe: ProbeState, pkg: PackageRow): boolean {
  return probe.active && (pkg.vantage_tr ?? 1) === 1;
}

/** Bu pakette yurt dışı sonucu yalnızca bilgi olarak mı gösteriliyor (ana durum Türkiye'den, yurt dışı da açık) */
export function abroadInfo(probe: ProbeState, pkg: PackageRow): boolean {
  return trPrimary(probe, pkg) && (pkg.vantage_global ?? 1) === 1;
}

export function probeJson(p: ProbeState, nowMs: number) {
  return {
    // "tr": ana durum Türkiye'den; "global": Cloudflare'den (ajan yok)
    mode: p.active ? "tr" : "global",
    online: p.active ? p.seenAt !== null && nowMs - p.seenAt < PROBE_OFFLINE_MS : null,
    seenAt: p.seenAt,
    netFailAt: p.netFailAt,
    // Yurt dışı (Cloudflare) kontrollerinin yapıldığı yer: ülke veri merkezinden belirlenir
    globalColo: p.globalColo,
    globalCountry: coloInfo(p.globalColo, p.globalCountry).cc,
    globalCity: coloInfo(p.globalColo, p.globalCountry).city,
    // Türkiye kontrol noktasının şehri
    trCity: "İstanbul",
  };
}

function parseIps(raw: string | null | undefined): string[] | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : null;
  } catch {
    return null;
  }
}

/** Son `days` günde her IP'nin kaç kontrolde ilk sırada döndüğü (çoktan aza). */
export async function ipStats(env: Env, siteId: string, nowMs: number, days: number, table: "ip_hits" | "cf_ip_hits" = "ip_hits"): Promise<{ ip: string; hits: number }[]> {
  const since = Math.floor(nowMs / 86_400_000) - days + 1;
  const r = await env.DB.prepare(
    `SELECT ip, SUM(hits) AS hits FROM ${table} WHERE site_id = ? AND day >= ? GROUP BY ip ORDER BY hits DESC, ip LIMIT 8`,
  ).bind(siteId, since).all<{ ip: string; hits: number }>();
  return r.results.map((x) => ({ ip: x.ip, hits: Number(x.hits) }));
}

export function siteJson(s: SiteRow, nowMs: number, recent: [number, number][], prefs?: Prefs, monitored = true, trMode = false, fromTr = trMode) {
  return {
    id: s.id,
    packageId: s.package_id,
    // Paketin izlemesi kapalıysa false: site yalnızca listelenir.
    monitored,
    url: s.url,
    name: s.name,
    intervalMin: s.interval_min,
    notifyDown: (prefs?.nd ?? 1) === 1,
    notifyUp: (prefs?.nu ?? 1) === 1,
    // Bu telefonda sessize alındı (izleme sürer)
    muted: (prefs?.mu ?? 0) === 1,
    // Paketteki herkes için sessize alındı (2.4); bu telefonda da sessiz görünür
    mutedAll: (s.muted_all ?? 0) === 1,
    // Başarılı sayılan yanıt kodları; null = 200–299 (2.4)
    okCodes: s.ok_codes ?? null,
    paused: s.paused === 1,
    status: s.status,
    statusSince: s.status_since,
    lastCode: recent[0]?.[1] ?? s.last_code,
    lastError: s.status === "down" ? s.last_error : null,
    // Son kontrolde alan adının çözüldüğü IP'ler (ilk IP'ye bağlanılır)
    ips: parseIps(s.last_ips),
    lastCheckAt: recent[0] ? recent[0][0] * 60_000 : null,
    // Kesinti sürerken her 30 saniyede bir bakılır (dakika başı ve 30. saniye).
    // Şüpheli: kesinti onayı için art arda kaç kontrol başarısız oldu (site henüz "erişilemiyor" değil)
    failCount: s.status === "down" ? 0 : (s.fail_count ?? 0),
    failSince: s.status === "down" ? null : (s.fail_since ?? null),
    nextCheckAt: s.paused ? null : (s.status === "down" || (s.fail_count ?? 0) > 0)
      ? (Math.floor(nowMs / 30_000) + 1) * 30_000
      : nextRun(s.interval_min, s.anchor_min, nowMs) * 60_000,
    // En yeni başta, en fazla 24 sonuç: [zaman(ms), kod] (kod -1 = bağlantı yok)
    recent: recent.slice(0, 24).map(([at, code]) => [at * 60_000, code]),
    // Türkiye kontrol noktası varken: yurt dışından (Cloudflare) erişim durumu, yalnızca bilgi
    abroad: trMode ? {
      status: s.cf_status ?? "unknown",
      since: s.cf_since ?? null,
      code: s.cf_code ?? null,
      error: s.cf_status === "down" ? (s.cf_error ?? null) : null,
      at: s.cf_at ?? null,
      failCount: s.cf_status === "down" ? 0 : (s.cf_fail_count ?? 0),
      ips: s.cf_last_ips ? JSON.parse(s.cf_last_ips) as string[] : null,
    } : null,
    // "Şimdi kontrol et" Türkiye kontrol noktasına iletildi, sonuç birkaç saniye içinde gelir
    checkPending: fromTr && (s.tr_force ?? 0) === 1,
    // Ana durumun ölçüldüğü yer: "tr" (Türkiye kontrol noktası) ya da "global" (Cloudflare)
    checkedFrom: fromTr ? "tr" : "global",
    createdAt: s.created_at,
  };
}

/** Tek bir sitenin bu cihaza göre JSON'u (son sonuçlarıyla). */
export async function siteState(env: Env, deviceId: string, site: SiteRow, nowMs: number) {
  const runs = await runsOf(env, [site.package_id], Math.floor(nowMs / 60_000) - 25 * 60);
  const recent = runs.filter((r) => site.id in r.data).map((r) => [r.at, r.data[site.id]] as [number, number]);
  const p = await env.DB.prepare("SELECT notify_down AS nd, notify_up AS nu, muted AS mu FROM site_prefs WHERE site_id = ? AND device_id = ?")
    .bind(site.id, deviceId).first<Prefs>();
  const pkg = await env.DB.prepare("SELECT * FROM packages WHERE id = ?").bind(site.package_id).first<PackageRow>();
  const probe = await probeState(env);
  return siteJson(site, nowMs, recent, p ?? undefined, (pkg?.monitoring ?? 1) !== 0, pkg ? abroadInfo(probe, pkg) : false, pkg ? trPrimary(probe, pkg) : false);
}

/** Cihazın üye olduğu paketler ve siteleri, son sonuçlarıyla. */
export async function stateOf(env: Env, deviceId: string, nowMs: number) {
  const pkgs = await packagesOf(env, deviceId);
  const ids = pkgs.map((p) => p.id);
  const sites = ids.length
    ? (await env.DB.prepare(`SELECT * FROM sites WHERE package_id IN (${ids.map(() => "?").join(",")}) ORDER BY created_at`).bind(...ids).all<SiteRow>()).results
    : [];
  const counts = ids.length
    ? (await env.DB.prepare(`SELECT package_id, COUNT(*) AS n FROM members WHERE package_id IN (${ids.map(() => "?").join(",")}) GROUP BY package_id`).bind(...ids).all<{ package_id: string; n: number }>()).results
    : [];
  const prefs = (await env.DB.prepare("SELECT site_id, notify_down AS nd, notify_up AS nu, muted AS mu FROM site_prefs WHERE device_id = ?")
    .bind(deviceId).all<Prefs & { site_id: string }>()).results;
  const prefBy = new Map(prefs.map((p) => [p.site_id, p]));
  const pkgMuted = new Set((await env.DB.prepare("SELECT package_id FROM package_prefs WHERE device_id = ? AND muted = 1")
    .bind(deviceId).all<{ package_id: string }>()).results.map((r) => r.package_id));
  const probe = await probeState(env);

  // Son 24 sonuç için 25 saat yeter (en uzun aralık 1 saat).
  const runs = await runsOf(env, ids, Math.floor(nowMs / 60_000) - 25 * 60);
  const bySite = new Map<string, [number, number][]>();
  for (const run of runs) {
    for (const [id, code] of Object.entries(run.data)) {
      const list = bySite.get(id) ?? [];
      list.push([run.at, code]);
      bySite.set(id, list);
    }
  }
  const monitoredPkg = new Set(pkgs.filter((p) => p.monitoring !== 0).map((p) => p.id));
  const pkgBy = new Map(pkgs.map((p) => [p.id, p]));
  const json = sites.map((s) => {
    const pk = pkgBy.get(s.package_id);
    return siteJson(s, nowMs, bySite.get(s.id) ?? [], prefBy.get(s.id), monitoredPkg.has(s.package_id),
      pk ? abroadInfo(probe, pk) : false, pk ? trPrimary(probe, pk) : false);
  });

  const lastCron = await env.DB.prepare("SELECT value FROM meta WHERE key = 'last_cron'").first<{ value: string }>();
  const push = await env.DB.prepare("SELECT push_at, push_result FROM devices WHERE id = ?")
    .bind(deviceId).first<{ push_at: number | null; push_result: string | null }>();
  const countBy = new Map(counts.map((c) => [c.package_id, c.n]));
  return {
    serverTime: nowMs,
    lastCronAt: lastCron ? Number(lastCron.value) : null,
    lastPush: push?.push_at ? { at: push.push_at, result: push.push_result ?? "" } : null,
    minBuild: Number(env.MIN_APP_BUILD ?? 0) || 0,
    // App Store'daki son sürüm (yayından sonra elle güncellenir). Apple'ın sorgu servisi yeni sürümü
    // saatlerce geç gösterebildiği için uygulamadaki atlanabilir güncelleme hatırlatmasına ikinci kaynak.
    latestVersion: env.LATEST_APP_VERSION || null,
    isAdmin: isAdmin(env, deviceId),
    // Türkiye kontrol noktasının durumu (2.3.1)
    probe: probeJson(probe, nowMs),
    packages: pkgs.map((p) => ({
      id: p.id,
      name: p.name,
      key: p.join_key,
      isOwner: p.owner_id === deviceId,
      members: countBy.get(p.id) ?? 1,
      retries: p.retries,
      timeoutS: p.timeout_s,
      monitoring: p.monitoring !== 0,
      sites: sites.filter((s) => s.package_id === p.id).length,
      // Bakım modu (tüm üyeler için): açıkken ve kapatıldıktan sonraki 5 dakika bildirim gitmez
      maintenance: p.maintenance === 1,
      maintenanceSince: p.maintenance === 1 ? (p.maintenance_since ?? null) : null,
      quietUntil: p.maintenance !== 1 && (p.quiet_until ?? 0) > nowMs ? p.quiet_until : null,
      // Bu telefonda paket sessize alındı
      muted: pkgMuted.has(p.id),
      // Kontrol noktaları (paket ayarı)
      vantageTr: (p.vantage_tr ?? 1) === 1,
      vantageGlobal: (p.vantage_global ?? 1) === 1,
      notifyTr: (p.notify_tr ?? 1) === 1,
      notifyGlobal: (p.notify_global ?? 1) === 1,
      createdAt: p.created_at,
    })),
    // 2.0.x sürümleri için düz liste; 2.1 siteleri packageId ile gruplar.
    sites: json,
  };
}

/** Yönetici ekranı: tüm paketler, siteleri ve haber akışı. */
export async function adminState(env: Env) {
  const pkgs = (await env.DB.prepare(
    "SELECT p.id, p.name, p.created_at, p.monitoring, (SELECT COUNT(*) FROM members m WHERE m.package_id = p.id) AS members FROM packages p ORDER BY p.created_at DESC",
  ).all<{ id: string; name: string; created_at: number; monitoring: number; members: number }>()).results;
  const sites = (await env.DB.prepare("SELECT package_id, url, interval_min, paused, status FROM sites ORDER BY created_at")
    .all<{ package_id: string; url: string; interval_min: number; paused: number; status: string }>()).results;
  const log = (await env.DB.prepare("SELECT at, kind, package_id, text FROM admin_log ORDER BY at DESC, id DESC LIMIT 200")
    .all<{ at: number; kind: string; package_id: string | null; text: string }>()).results;
  const devices = await env.DB.prepare("SELECT COUNT(*) AS n FROM devices").first<{ n: number }>();
  const bySite = new Map<string, typeof sites>();
  for (const s of sites) bySite.set(s.package_id, [...(bySite.get(s.package_id) ?? []), s]);
  return {
    totals: { packages: pkgs.length, sites: sites.length, devices: devices?.n ?? 0 },
    limits: limits(env),
    packages: pkgs.map((p) => ({
      id: p.id, name: p.name, createdAt: p.created_at, members: p.members, monitoring: p.monitoring !== 0,
      sites: (bySite.get(p.id) ?? []).map((s) => ({ url: s.url, intervalMin: s.interval_min, paused: s.paused === 1, status: s.status })),
    })),
    log: log.map((l) => ({ at: l.at, kind: l.kind, packageId: l.package_id, text: l.text })),
  };
}

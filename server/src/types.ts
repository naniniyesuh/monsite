// Cloudflare D1'in kullandığımız kısmı (testlerde aynı arayüzü SQLite ile taklit ediyoruz).
export interface D1Result<T = Record<string, unknown>> {
  results: T[];
}

export interface D1Statement {
  bind(...values: unknown[]): D1Statement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  run(): Promise<unknown>;
}

export interface D1Database {
  prepare(sql: string): D1Statement;
  batch(statements: D1Statement[]): Promise<unknown[]>;
}

export interface ServiceBinding {
  fetch(input: Request | string, init?: RequestInit): Promise<Response>;
}

export interface Env {
  DB: D1Database;
  SELF?: ServiceBinding;
  APNS_KEY?: string;
  APNS_KEY_ID?: string;
  APNS_TEAM_ID?: string;
  APNS_TOPIC: string;
  INTERNAL_KEY?: string;
  MAX_SITES_PER_DEVICE?: string;
  MAX_DEVICES?: string;
  MIN_APP_BUILD?: string;
  /** App Store'da yayındaki son sürüm, ör. "2.3" (atlanabilir güncelleme hatırlatması için) */
  LATEST_APP_VERSION?: string;
  /** Paket başına site sınırı (varsayılan 500) */
  MAX_SITES_PER_PACKAGE?: string;
  /** İzlemesi açık pakette en fazla site (varsayılan 50) */
  MAX_MONITORED_PER_PACKAGE?: string;
  /** Kullanıcı başına paket sınırı (varsayılan 5) */
  MAX_PACKAGES_PER_DEVICE?: string;
  /** Paket başına üye sınırı (varsayılan 20) */
  MAX_MEMBERS?: string;
  /** Toplam paket sınırı (varsayılan 300) */
  MAX_PACKAGES?: string;
  /** Yönetici ekranını görebilecek cihaz kimlikleri (virgülle) */
  ADMIN_DEVICE_IDS?: string;
  /** Türkiye kontrol noktası (ajan) anahtarlarının SHA-256 parmak izleri (virgülle). Boşsa ajan yok. */
  AGENT_TOKEN_SHA256?: string;
}

export interface Ctx {
  waitUntil(p: Promise<unknown>): void;
}

export type Status = "unknown" | "up" | "down";

export interface DeviceRow {
  id: string;
  secret_hash: string;
  apns_token: string | null;
  apns_env: string;
  lang: string;
  tz: string;
  retries: number;
  timeout_s: number;
  quiet_start: string | null;
  quiet_end: string | null;
  created_at: number;
  last_seen: number;
  push_at?: number | null;
  push_result?: string | null;
}

export interface PackageRow {
  id: string;
  name: string;
  join_key: string;
  owner_id: string | null;
  retries: number;
  timeout_s: number;
  /** 1: siteler düzenli kontrol edilir; 0: yalnızca liste (sertifika/PQ telefondan) */
  monitoring: number;
  /** 1: bakım modu (hiçbir üyeye bildirim gitmez) */
  maintenance?: number;
  maintenance_since?: number | null;
  maintenance_by?: string | null;
  /** Bakım kapatıldıktan sonra bu ana kadar (ms) bildirim gitmez */
  quiet_until?: number | null;
  /** Kontrol noktaları: Türkiye (ajan) ve yurt dışı (Cloudflare); varsayılan ikisi de açık */
  vantage_tr?: number;
  vantage_global?: number;
  /** Kontrol noktalarının bildirimleri (paket ayarı, tüm üyeler için) */
  notify_tr?: number;
  notify_global?: number;
  created_at: number;
}

export interface SiteRow {
  id: string;
  /** Siteyi ekleyen cihaz */
  device_id: string;
  package_id: string;
  url: string;
  name: string;
  interval_min: number;
  anchor_min: number;
  notify_down: number;
  notify_up: number;
  paused: number;
  status: Status;
  status_since: number | null;
  last_code: number | null;
  last_error: string | null;
  /** Son kontrolde çözülen IP'ler (JSON dizi) */
  last_ips?: string | null;
  /** Türkiye kontrol noktasının son kontrolü (ms) */
  tr_at?: number | null;
  tr_tick?: number;
  tr_claim?: number;
  tr_force?: number;
  /** Yurt dışı (Cloudflare) sonucu */
  cf_status?: Status;
  cf_since?: number | null;
  cf_code?: number | null;
  cf_error?: string | null;
  cf_at?: number | null;
  /** Yurt dışı kontrolünde çözülen IP'ler (JSON dizi) */
  cf_last_ips?: string | null;
  /** Üst üste başarısız kontrol sayısı ve ilkinin zamanı (ana durum / yurt dışı) */
  fail_count?: number;
  fail_since?: number | null;
  cf_fail_count?: number;
  cf_fail_since?: number | null;
  /** Başarılı sayılan yanıt kodları ("200-299, 404"); NULL = 200–299 (2.4) */
  ok_codes?: string | null;
  /** Paketteki herkes için sessize alındı (2.4) */
  muted_all?: number;
  created_at: number;
}

/** Bir kontrol grubundaki tek site: site + paketin yanlış alarm ayarları + üye sayısı. */
export interface CheckJob {
  site: SiteRow;
  pkg: PackageRow;
  members: number;
}

export interface CheckResult {
  ok: boolean;
  /** HTTP durum kodu; bağlantı kurulamadıysa null */
  code: number | null;
  /** Kısa hata türü: timeout | connect | dns | tls | http */
  error: string | null;
  attempts: number;
  /** Alan adının bu kontrolde çözüldüğü IP'ler; ilk IP bağlanılan kabul edilir */
  ips?: string[] | null;
  /** Yanıt süresi (ms), varsa */
  ms?: number | null;
  /** Kesinti ilanında: üst üste başarısız kontrollerin ilki (ms) */
  firstFailAt?: number | null;
}

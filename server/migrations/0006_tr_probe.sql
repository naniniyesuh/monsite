-- UpSite 2.3.1: Türkiye kontrol noktası, bakım modu, sessize alma.
--
-- Türkiye kontrol noktası (VPS'teki ajan) bağlandıktan sonra sitenin ana durumu (status, status_since,
-- last_code, last_error, last_ips) Türkiye'den yapılan kontrolle belirlenir ve bildirimler yalnızca ona
-- göre gider. Cloudflare'den yapılan kontrol "yurt dışı" sonucu olarak cf_* sütunlarına yazılır (bildirim yok).

-- Ajanın son kontrol zamanı (ms), son planlı kontrol dakikası, iş sahiplenme süresi ve "hemen kontrol et" isteği
ALTER TABLE sites ADD COLUMN tr_at INTEGER;
ALTER TABLE sites ADD COLUMN tr_tick INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sites ADD COLUMN tr_claim INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sites ADD COLUMN tr_force INTEGER NOT NULL DEFAULT 0;

-- Yurt dışı (Cloudflare) sonucu
ALTER TABLE sites ADD COLUMN cf_status TEXT NOT NULL DEFAULT 'unknown';
ALTER TABLE sites ADD COLUMN cf_since INTEGER;
ALTER TABLE sites ADD COLUMN cf_code INTEGER;
ALTER TABLE sites ADD COLUMN cf_error TEXT;
ALTER TABLE sites ADD COLUMN cf_at INTEGER;

-- Bakım modu (paket düzeyinde, tüm üyeler için): açıkken hiçbir bildirim gitmez. Kapatıldıktan sonra
-- quiet_until anına kadar (5 dk) sessiz kalınır, sonra durumlar sıfırlanıp yeniden değerlendirilir.
ALTER TABLE packages ADD COLUMN maintenance INTEGER NOT NULL DEFAULT 0;
ALTER TABLE packages ADD COLUMN maintenance_since INTEGER;
ALTER TABLE packages ADD COLUMN maintenance_by TEXT;
ALTER TABLE packages ADD COLUMN quiet_until INTEGER;

-- Sessize alma (telefona özel): site ya da paket düzeyinde, izleme sürer, bildirim gitmez.
ALTER TABLE site_prefs ADD COLUMN muted INTEGER NOT NULL DEFAULT 0;
CREATE TABLE package_prefs (
  package_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  muted INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (package_id, device_id)
) WITHOUT ROWID;

-- UpSite 2.3.1: yurt dışı (Cloudflare) kontrolünde çözülen IP'ler, Türkiye'dekinden ayrı tutulur.
-- ip_hits / last_ips ana durumun (Türkiye kontrol noktası; ajan yokken Cloudflare) çözümlemesidir.
ALTER TABLE sites ADD COLUMN cf_last_ips TEXT;
CREATE TABLE cf_ip_hits (
  site_id TEXT NOT NULL,
  day INTEGER NOT NULL,
  ip TEXT NOT NULL,
  hits INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (site_id, day, ip)
) WITHOUT ROWID;

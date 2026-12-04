-- UpSite 2.2: çözülen IP'ler ve kesintide 30 saniyelik kontrol

-- Son kontrolde alan adının çözüldüğü IP'ler (JSON dizi, DNS yanıtındaki sırayla).
ALTER TABLE sites ADD COLUMN last_ips TEXT;

-- IP dağılımı (GSLB gibi değişen yanıtlar için): site, gün (Unix gün) ve ilk IP başına kontrol sayısı.
CREATE TABLE ip_hits (
  site_id TEXT NOT NULL,
  day INTEGER NOT NULL,
  ip TEXT NOT NULL,
  hits INTEGER NOT NULL,
  PRIMARY KEY (site_id, day, ip)
) WITHOUT ROWID;

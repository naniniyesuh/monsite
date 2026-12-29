-- UpSite 2.3.1: her kontrol noktasının bildirimleri ayrı ayrı kapatılabilir (paket ayarı, tüm üyeler için).
ALTER TABLE packages ADD COLUMN notify_tr INTEGER NOT NULL DEFAULT 1;
ALTER TABLE packages ADD COLUMN notify_global INTEGER NOT NULL DEFAULT 1;

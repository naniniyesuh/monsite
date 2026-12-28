-- UpSite 2.3.1: paket düzeyinde kontrol noktaları. İkisi birden kapatılamaz.
-- vantage_tr: Türkiye kontrol noktası (ajan). Açıksa ve ajan bağlıysa ana durum ve bildirimler Türkiye'den.
-- vantage_global: Cloudflare (yurt dışı). Türkiye kapalıysa ana durum bundan; açıkken yalnızca bilgi.
ALTER TABLE packages ADD COLUMN vantage_tr INTEGER NOT NULL DEFAULT 1;
ALTER TABLE packages ADD COLUMN vantage_global INTEGER NOT NULL DEFAULT 1;

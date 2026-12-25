-- UpSite 2.3: paket düzeyinde erişilebilirlik izleme anahtarı.
-- Kapalı paketlerin siteleri sunucuda düzenli kontrol edilmez (yalnızca listelenir; sertifika ve
-- kuantum uyumluluğu telefondan kontrol edilir). Böylece büyük alan adı listeleri izleme kapasitesini harcamaz.
ALTER TABLE packages ADD COLUMN monitoring INTEGER NOT NULL DEFAULT 1;

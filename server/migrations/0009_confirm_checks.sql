-- UpSite 2.3.1: kesinti onayı. Bir kontrol başarısız olunca site "şüpheli" olur ve 30 saniyede bir tek denemeyle
-- yeniden bakılır; paketin "tekrar deneme" sayısı kadar kontrol üst üste başarısız olursa kesinti başlar
-- (varsayılan 5 ≈ 2 dakika). Ana durum (fail_*) ve yurt dışı (cf_fail_*) için ayrı sayaç.
ALTER TABLE sites ADD COLUMN fail_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sites ADD COLUMN fail_since INTEGER;
ALTER TABLE sites ADD COLUMN cf_fail_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sites ADD COLUMN cf_fail_since INTEGER;
UPDATE packages SET retries = 5 WHERE retries < 5;
UPDATE devices SET retries = 5 WHERE retries < 5;

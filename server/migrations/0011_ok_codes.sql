-- 2.4: site başına başarılı sayılan yanıt kodları (NULL = 200–299) ve paketteki herkes için sessize alma
ALTER TABLE sites ADD COLUMN ok_codes TEXT;
ALTER TABLE sites ADD COLUMN muted_all INTEGER NOT NULL DEFAULT 0;

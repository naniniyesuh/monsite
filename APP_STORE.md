# UpSite 2.0 — App Store yayın rehberi

UpSite, App Store'daki MonSite uygulamasının yeni sürümüdür (aynı bundle ID: `studio.alpp.monsite`). Bu dosyada gönderim adımları, App Store Connect'e yapıştırılacak metinler, gizlilik ve yaş derecelendirmesi cevapları, inceleme notu ve ekran görüntüleri var.

Projede hazır olanlar:

- Sürüm 2.0 (3), yalnızca iPhone, iOS 16.0+
- Yeni simge (logo A), 1024×1024, saydamlık yok
- Push Notifications yetkisi (`aps-environment`); arşivlerken Xcode üretim ortamına çevirir
- Gizlilik manifesti: "Diğer kullanıcı içeriği" ve "Cihaz kimliği" — kimliğe bağlı değil, takip yok, yalnızca uygulama işlevi
- Şifreleme beyanı (`ITSAppUsesNonExemptEncryption = NO`)
- Sunucu: `https://upsite-api.alpp.workers.dev` (Cloudflare Workers + D1, kurulum: `server/KURULUM.md`)
- Destek ve gizlilik sayfaları: https://alpp.studio/upsite/ ve https://alpp.studio/upsite/privacy/

---

## 1. Gönderim adımları

### Derleme

1. `git pull`, sonra Xcode'da `UpSite.xcodeproj`'u açın.
2. Üstteki cihaz menüsünden **Any iOS Device (arm64)** seçin.
3. **Product → Archive**. Bitince Organizer açılır.
4. **Distribute App** → **App Store Connect** → **Distribute**.
5. 10–30 dakika sonra derleme App Store Connect'te görünür (e-posta gelir).

### App Store Connect

1. https://appstoreconnect.apple.com → **Uygulamalar** → MonSite.
2. Sol üstte iOS uygulaması yanındaki **+** → yeni sürüm: `2.0`.
   - 1.0 hâlâ incelemedeyse önce onu sürüm sayfasından **Bu Sürümü Kaldır** (Remove from Review) ile geri çekin. Onaylandıysa doğrudan 2.0 oluşturun.
3. **Sürüm 2.0 sayfası** (Türkçe ve İngilizce için ayrı ayrı):
   - Ekran görüntülerini değiştirin (bölüm 6).
   - **Bu sürümdeki yenilikler**, tanıtım metni, açıklama, anahtar kelimeler, destek URL'si: bölüm 2.
   - **Derleme**: 2.0 (3)'ü seçin.
   - **App Review bilgileri**: bölüm 5'teki notu yapıştırın; "Giriş gerekli" kutusu boş.
4. **Uygulama Bilgileri** (sol menü):
   - **Ad**: `UpSite` (alınmışsa `UpSite: Uptime Monitor`), **Alt başlık**: bölüm 2. Ad ve alt başlık yalnızca yeni sürüm "Gönderime Hazırlanıyor" durumundayken değişebilir.
   - **Gizlilik politikası URL'si**: `https://alpp.studio/upsite/privacy/` (her iki dilde).
   - **Kategori**: birincil **Geliştirici Araçları**, ikincil **Yardımcı Uygulamalar**.
   - **Yaş derecelendirmesi**: bölüm 3.
5. **Uygulama Gizliliği** (sol menü): bölüm 4'e göre yeniden doldurup **Yayımla**.
6. Sürüm sayfasında **İncelemeye Gönder**.

İnceleme genellikle 1–3 gün sürer. Onaydan sonra eski `alpp.studio/monsite/` sayfaları UpSite'a yönlendirilebilir.

### Sonraki sürümler

Her yüklemede **Build** artmalı (Xcode → UpSite hedefi → General → Build: 4, 5 …). Yeni özellik içeren sürümlerde **Version** da artmalı (2.1 …).

---

## 1b. Sürüm 2.0.1 (4)

Değişenler: durum ışıkları, 2–60 dakikalık kontrol aralıkları, zorunlu güncelleme ekranı, Sunucu durumu'nda son bildirim satırı.

1. `git pull` → Xcode → **Any iOS Device (arm64)** → **Product → Archive** → **Distribute App** → **App Store Connect**.
2. App Store Connect → UpSite → **+** → sürüm `2.0.1`.
3. **Bu sürümdeki yenilikler** (aşağıda) ve **Açıklama**'yı her iki dilde güncelleyin; açıklamadaki "SİZİN SEÇTİĞİNİZ SIKLIK" maddeleri değişti (bölüm 2).
4. Ekran görüntülerini yenileyin (Siteler ekranı değişti).
5. Derleme olarak 2.0.1 (4)'ü seçin → **İncelemeye Gönder**.
6. Onaylanınca **Bu sürümü yayınla**. Gizlilik, yaş derecelendirmesi ve inceleme notu aynı kalır.

**Zorunlu güncelleme:** Sunucudaki `MIN_APP_BUILD` (server/wrangler.toml) değerinin altındaki derlemeler açılışta "Güncelleme gerekli" ekranı gösterir. Bu özellik 2.0.1 ile geldiği için 2.0 kullanıcıları zorlanamaz; onlar iOS otomatik güncellemesiyle geçer. İleride bir sürümü zorunlu yapmak için: sürüm App Store'da **yayınlandıktan sonra** `MIN_APP_BUILD`'i o sürümün derleme numarasına çekip Server iş akışını çalıştırın. Yayından önce yaparsanız App Store'daki sürüm kendini kilitler.

**Bu sürümdeki yenilikler**
```
• Daha kısa kontrol aralıkları: 2, 3, 5, 15, 30 dakika ve 1 saat
• Siteler listesinde her sitenin durumu artık renkli bir ışıkla gösteriliyor
• Bildirim gönderimi iyileştirildi; son bildirimin durumu Ayarlar → Sunucu durumu'nda görünüyor
• Hata düzeltmeleri
```

**What's New**
```
• Shorter check intervals: 2, 3, 5, 15, 30 minutes and 1 hour
• Each site's status in the Sites list is now shown with a colored light
• More reliable notifications; the last notification's status appears in Settings → Server status
• Bug fixes
```

---

## 1c. Sürüm 2.1 (5)

Değişenler: paketler (siteleri ekiple paylaşma), açılış animasyonu, yönetici ekranı (yalnızca sizin cihazınızda), site ayrıntısında adrese dokununca tarayıcıda açma ve sıklığı değiştirme, sadeleşen Siteler ekranı, sertifikaların günde bir kez kontrolü. Dışa/içe aktarma kaldırıldı.

1. **Sunucu** 2.1'den önce yayına alınır (eski sürümlerle uyumlu; mevcut siteler "Sitelerim" paketine taşınır).
2. **Gizlilik politikası** alpp.studio'da güncellenir (paylaşılan paketler, geliştiricinin paket ve adresleri görebilmesi).
3. **Uygulama Gizliliği** (App Store Connect): "Diğer Kullanıcı İçeriği" için kullanım amaçlarına **Analitik**'i de ekleyin (bölüm 4). Kimliğe bağlı değil, takip yok — değişmez.
4. **İnceleme için paket:** GitHub → Actions → **Review package** iş akışı sunucuda üyesiz bir "App Review" paketi (3 site) oluşturur; anahtarı `UPST-RVW7-K2QA` inceleme notunda yazılı. İnceleme ekibi paketi silerse iş akışını yeniden çalıştırın.
5. Xcode → Archive → yükle → App Store Connect'te **2.1** sürümü → aşağıdaki "Yenilikler", güncel açıklama (bölüm 2), inceleme notu (bölüm 5) → derleme 2.1 (5) → **İncelemeye Gönder**.
6. 2.1 yayınlanınca sunucuda `MIN_APP_BUILD = "5"` yapılır; 2.0.1 kullanıcıları güncellemeye yönlendirilir.

**Bu sürümdeki yenilikler**
```
• Paketler: sitelerinizi ekibinizle paylaşın. Bir paket oluşturun, katılım anahtarını gönderin; herkes aynı siteleri görür, bildirimlerini kendisi seçer.
• Site ayrıntısında adrese dokunarak siteyi tarayıcıda açın, sıklığa dokunarak hemen değiştirin
• Yeni açılış animasyonu; sertifikalar günde bir kez, açılışta kontrol edilir
• Daha sade Siteler ekranı ve daha anlaşılır süre ifadeleri
• Site listesini dışa/içe aktarma kaldırıldı; paket anahtarı bu işi görüyor
```

**What's New**
```
• Packages: share your sites with your team. Create a package and send its join key; everyone sees the same sites and chooses their own notifications.
• In site details, tap the address to open the site in your browser, or tap the interval to change it
• New launch animation; certificates are checked once a day when you open the app
• A cleaner Sites screen and clearer durations
• Site list export/import was removed; the package key does the job now
```

---

## 1d. Sürüm 2.1.1 (6)

Değişen: paket davet bağlantısı (https://alpp.studio/upsite/join/?k=…). Uygulama yüklüyse bağlantı uygulamayı açar ve anahtarı doldurur; değilse davet sayfası App Store'a yönlendirir. Associated Domains yetkisi eklendi (`applinks:alpp.studio`).

**Bu sürümdeki yenilikler**
```
• Paket paylaşımı artık bir bağlantıyla: WhatsApp ya da Mesajlar'dan gönderin, dokunan kişinin uygulamasında anahtar otomatik dolsun
```

**What's New**
```
• Share packages with a link: send it via WhatsApp or Messages, and the key fills in automatically when it's tapped
```

---

## 1e. Sürüm 2.2 (7)

Değişenler: site ayrıntısında çözülen IP ve (GSLB gibi değişen yanıtlarda) son 7 günlük IP dağılımı; kesinti sürerken sıklıktan bağımsız 30 saniyede bir kontrol; kesinti ancak iki tam tur başarısız olunca ilan edilir (tek seferlik aksamalar bildirim üretmez); Siteler ekranındaki "Son kontrol" satırı kaldırıldı; site ayrıntısı son bilinen haliyle açılıyor; köşe kırpılması düzeltmeleri.

1. **Sunucu** önce yayına alınır (eski sürümlerle uyumlu; `0004_ips.sql` geçişi dağıtımda uygulanır).
2. Derleme 2.2 (7) yüklenir, aşağıdaki yeniliklerle incelemeye gönderilir.
3. 2.2 App Store'da yayınlanınca sunucuda `MIN_APP_BUILD = "7"` yapılıp dağıtılır; eski sürümler açılışta "Güncelleme gerekli" ekranını görür. **Yayından önce yapılmamalı**: güncelleme henüz mağazada olmadığı için kullanıcılar kilitli kalır.

**Bu sürümdeki yenilikler**
```
• Site ayrıntısında, kontrol sırasında çözülen IP adresi. Birden fazla IP dönen sitelerde (ör. GSLB) son 7 günde hangi IP'nin ne oranda döndüğü de görünür.
• Bir site erişilemez olunca, sıklığı ne olursa olsun 30 saniyede bir kontrol edilir; düzeldiği an fark edilir. Bildirim yine yalnızca bir kez gelir.
• Daha az yanlış alarm: kesinti, kontrol iki tam tur üst üste başarısız olunca bildirilir.
• Site ayrıntısı artık son bilinen haliyle açılıyor; küçük görsel düzeltmeler.
```

**What's New**
```
• Site details now show the IP address resolved during the check. For sites that return more than one IP (e.g. GSLB), you also see how often each IP was returned over the last 7 days.
• When a site goes down, it's checked every 30 seconds regardless of its interval, so recovery is noticed right away. You still get a single notification.
• Fewer false alarms: an outage is reported only after two full rounds of checks fail in a row.
• Site details open with the last known data; small visual fixes.
```

---

## 1f. Sürüm 2.3 (9)

Değişenler: sertifikalarda kuantum dirençli anahtar değişimi (X25519MLKEM768, "PQ") kontrolü, tıklanabilir sertifika ayrıntısı, Siteler ve Sertifikalar sekmelerinde katlanabilir paket bölümleri, paket düzeyinde erişilebilirlik izleme anahtarı, dosyadan toplu alan adı ekleme. Paket başına 500 site (izlemesi açık pakette 50).

Sunucu 2.3'ten önce yayına alınır (eski sürümlerle uyumlu). Gizlilik etiketi değişmez: PQ ve sertifika kontrolü telefondan yapılır, yeni veri türü yok.

**Bu sürümdeki yenilikler**
```
• Kuantum uyumluluğu: Sertifikalar sekmesinde her sitenin kuantum dirençli anahtar değişimini (X25519MLKEM768) destekleyip desteklemediği "PQ" rozetiyle görünür
• Sertifika ayrıntısı: bitiş ve başlangıç tarihi, düzenleyen, parmak izi ve PQ açıklaması
• Dosyadan toplu ekleme: satır başına bir alan adı içeren bir dosyayla bir pakete yüzlerce site ekleyin
• Paket izleme anahtarı: yalnızca sertifika takibi istediğiniz paketlerde erişilebilirlik kontrolünü tek dokunuşla kapatın
• Siteler ve Sertifikalar sekmelerinde paketler katlanabilir
```

**What's New**
```
• Quantum readiness: the Certificates tab shows a "PQ" badge for sites that support quantum-resistant key exchange (X25519MLKEM768)
• Certificate details: expiry and issue dates, issuer, fingerprint and a PQ explanation
• Bulk import: add hundreds of sites to a package from a file with one domain per line
• Package monitoring switch: turn off uptime checks with one tap for packages you only use for certificate tracking
• Packages can be collapsed on the Sites and Certificates tabs
```

**İnceleme notuna eklenecek**
```
New in 2.3: The Certificates tab checks each domain's TLS certificate and whether the server supports the quantum-resistant X25519MLKEM768 key exchange ("PQ" badge). This check runs on the device: the app opens a TCP connection to the site's port 443 and sends a standard TLS 1.3 ClientHello offering only that group, then reads the server's first reply. No data is sent beyond the handshake. Packages can import domain lists from a text file (Files app) and can have uptime monitoring turned off.
```

---

## 1g. Sürüm 2.3.1 (11)

Küçük güncelleme: hata düzeltmeleri ve kullanım kolaylıkları. Yeni izin yok, gizlilik etiketi değişmez (yeni veri türü
toplanmıyor), hesap/ödeme yok. Sunucu ve Türkiye kontrol noktası (VPS ajanı) sürümden önce yayında; eski sürümlerle uyumlu.

**Bu sürümdeki yenilikler** (sade tutuldu)
```
• Siteler artık Türkiye'den de kontrol ediliyor; site ayrıntısında her kontrol noktasının sonucu ayrı görünür.
• Bakım modu ve bildirimleri sessize alma seçenekleri.
• Site adresini düzenleyebilirsiniz.
• Sertifikalar: paketteki tüm siteleri tek dokunuşla kontrol edin, paket raporunu paylaşın.
• Dosyadan eklemede ve genel kullanımda iyileştirmeler, küçük düzeltmeler.
```

**What's New**
```
• Sites are now also checked from Turkey; site details show each checkpoint's result separately.
• Maintenance mode and options to mute notifications.
• You can now edit a site's address.
• Certificates: check every site in a package with one tap and share a package report.
• Bulk import and general usability improvements, small fixes.
```

**İnceleme notunun başına**
```
VERSION 2.3.1 IS A SMALL UPDATE with usability improvements and bug fixes. No new permissions, no new data collected (privacy label unchanged), no accounts or payments, nothing enabled remotely.
- Site details show results from two checkpoints: Turkey and our Cloudflare check.
- Package page: maintenance mode, "Mute on this phone" and checkpoint settings.
- Edit (site details) can now correct a site's address.
- Certificates tab: check all sites of a package at once; package report that can be shared.
- Small improvements to bulk import.
```

---

## 1h. Sürüm 2.3.2 (12)

Küçük güncelleme: görsel iyileştirmeler ve küçük kolaylıklar. Yeni izin yok, gizlilik etiketi değişmez. Sunucu sürümden önce yayında (eski sürümlerle uyumlu; `0011_ok_codes.sql`).

**Bu sürümdeki yenilikler**
```
• Sertifikalar ekranında site adresleri tam görünüyor; ayrıntılar sertifika sayfasında.
• Sorunlu siteler kendi paketinin en üstünde listeleniyor.
• Bir site için başarılı sayılan yanıt kodlarını seçebilirsiniz (ör. servisler için 404).
• Bir siteyi paketteki herkes için sessize alabilirsiniz.
• Görsel iyileştirmeler ve küçük düzeltmeler.
```

**What's New**
```
• Site addresses are shown in full on the Certificates screen; details are on the certificate page.
• Sites with problems are listed at the top of their package.
• Choose which response codes count as successful for a site (e.g. 404 for services).
• Mute a site for everyone in the package.
• Visual improvements and minor fixes.
```

**İnceleme notunun başına**
```
VERSION 2.3.2 IS A SMALL UPDATE with visual improvements and minor fixes. No new permissions, no new data collected (privacy label unchanged), nothing enabled remotely.
- Certificates tab: cleaner rows; issuer and dates moved to the certificate page.
- Sites tab: sites with problems are listed at the top of their package.
- Site details: "Successful response codes" field (default 200-299) and "Mute for everyone in the package".
```

---

## 2. Mağaza metinleri

### Türkçe

**Ad** (30)
```
UpSite
```

**Alt başlık** (30)
```
Site kesinti ve SSL takibi
```

**Tanıtım metni** (170)
```
Siteniz erişilemez olduğu anda bildirim alın. UpSite kontrolleri sunucuda yapar; telefonunuz kilitli olsa da kesintileri kaçırmazsınız.
```

**Bu sürümdeki yenilikler**
```
MonSite artık UpSite!

• Yeni ad, yeni simge, koyu ve sade tasarım
• Siteleriniz 15 dakikadan 1 güne kadar seçtiğiniz sıklıkta, saat başına hizalı olarak kontrol edilir
• Kontroller UpSite sunucusunda yapılır; uygulama kapalıyken bile kesinti ve düzelme bildirimleri gelir
• Sertifikalar sekmesi: bitiş tarihleri, yenilenen sertifikalar ve bitişe yaklaşınca hatırlatma
• Yanlış alarm koruması, sessiz saatler, site listesini dışa/içe aktarma
• Türkçe ve İngilizce

Sayfa hızı ve güvenlik denetimi özellikleri bu sürümde kaldırıldı.
```

**Açıklama**
```
UpSite, web siteleriniz için sade ve güvenilir bir erişilebilirlik (uptime) takipçisidir. Sitelerinizi ekleyin, kontrol sıklığını seçin; siteniz erişilemez olduğunda UpSite size hemen haber versin.

TELEFONUNUZ KİLİTLİYKEN DE ÇALIŞIR
Kontroller telefonunuzda değil UpSite sunucusunda yapılır. Uygulamayı kapatsanız da, telefonunuz kilitli olsa da kesinti bildirimleri gelir.

SİZİN SEÇTİĞİNİZ SIKLIK
• 2, 3, 5, 15 veya 30 dakika ya da 1 saat
• Kontroller saat başına hizalıdır: 15 dakikada bir :00, :15, :30, :45'te; 3 dakikada bir :00, :03, :06…
• Siteyi eklediğiniz anda ilk kontrol yapılır

NET KURAL
• Yönlendirmeler izlenir; son yanıt 200–299 ise site erişilebilirdir
• Hata kodu, zaman aşımı, DNS ve güvenli bağlantı hataları ayrı ayrı gösterilir

BİLDİRİMLER
• Site erişilemez olduğunda bildirim
• İsterseniz tekrar erişilebildiğinde de bildirim ve kesinti süresi
• Yanlış alarm koruması: kesinti bildirilmeden önce tekrar deneme
• Sessiz saatler: gece gelen bildirimler sessizce Bildirim Merkezi'ne düşer

GEÇMİŞ
• Her site için son 7 günün kontrol çubukları ve erişilebilirlik yüzdesi
• Kesinti ve düzelme olayları

SERTİFİKALAR
• Tüm sitelerinizin SSL sertifikası bitiş tarihleri tek listede
• Sertifikayı yenilediğinizde tek dokunuşla yeniden kontrol edin, "Yenilendi" etiketiyle hemen görün
• Bitişe seçtiğiniz gün sayısı kala hatırlatma

EKİPLE PAYLAŞIN
• Paket oluşturun, katılım anahtarını ekibinize gönderin
• Herkes aynı siteleri görür, her site bir kez kontrol edilir
• Bildirimleri herkes kendisi açıp kapatır

GİZLİLİK
Hesap açmanız gerekmez. Ad, e-posta ya da telefon numarası istenmez; reklam ve takip yoktur. Sunucuda yalnızca paketleriniz, izlediğiniz adresler, kontrol sonuçları ve bildirim kaydı tutulur; tümünü uygulamadan tek dokunuşla silebilirsiniz.

Bir pakete en fazla 50 site eklenebilir.
```

**Anahtar kelimeler** (100, virgülle, boşluksuz)
```
uptime,izleme,web sitesi,kesinti,ssl,sertifika,sunucu,erişilebilirlik,bildirim,monitor,down,site
```

**Destek URL'si**
```
https://alpp.studio/upsite/
```

**Pazarlama URL'si** (isteğe bağlı)
```
https://alpp.studio/
```

### English (U.S.)

**Name**
```
UpSite
```

**Subtitle**
```
Website uptime & SSL monitor
```

**Promotional text**
```
Get notified the moment your site goes down. UpSite runs checks on its server, so you won't miss downtime even when your phone is locked.
```

**What's New**
```
MonSite is now UpSite!

• New name, new icon, a dark and clean design
• Sites are checked at the interval you choose, from 15 minutes to 1 day, aligned to the hour
• Checks run on the UpSite server, so down and recovery alerts arrive even when the app is closed
• Certificates tab: expiry dates, renewed certificates and reminders before expiry
• False alarm protection, quiet hours, site list export and import
• Turkish and English

Page speed and security audit features were removed in this version.
```

**Description**
```
UpSite is a simple, reliable uptime monitor for your websites. Add your sites, pick a check interval, and UpSite tells you right away when a site goes down.

WORKS WHILE YOUR PHONE IS LOCKED
Checks run on the UpSite server, not on your phone. You get downtime alerts even when the app is closed or your phone is locked.

YOUR INTERVAL
• 2, 3, 5, 15 or 30 minutes, or 1 hour
• Checks are aligned to the hour: every 15 minutes means :00, :15, :30, :45; every 3 minutes means :00, :03, :06…
• The first check runs as soon as you add a site

A CLEAR RULE
• Redirects are followed; a site is up if the final response is 200–299
• Error codes, timeouts, DNS and secure connection failures are shown separately

NOTIFICATIONS
• Alert when a site goes down
• Optional alert when it's back up, with the downtime duration
• False alarm protection: retries before reporting downtime
• Quiet hours: alerts at night arrive silently in Notification Center

HISTORY
• Last 7 days of checks and uptime percentage for each site
• Down and recovery events

CERTIFICATES
• SSL certificate expiry dates for all your sites in one list
• Recheck with one tap after renewing and see the "Renewed" badge right away
• Reminders the number of days you choose before expiry

SHARE WITH YOUR TEAM
• Create a package and send its join key to your team
• Everyone sees the same sites, and each site is checked once
• Everyone turns their own notifications on or off

PRIVACY
No account needed. No name, email or phone number, no ads, no tracking. The server stores only your packages, the addresses you monitor, check results and your notification registration, and you can delete all of it from the app with one tap.

Up to 50 sites per package.
```

**Keywords**
```
uptime,monitor,website,downtime,ssl,certificate,server,status,alert,ping,web,checker,down,site
```

**Support URL** / **Marketing URL**: same as above.

---

## 3. Yaş derecelendirmesi

Bütün içerik sorularına (şiddet, cinsellik, kumar, uyuşturucu, korku vb.) **Hiç / Yok** cevabını verin.

| Soru | Cevap |
|---|---|
| Sınırsız web erişimi | Hayır. Uygulama web sayfası göstermez; yalnızca sitelerin yanıt kodunu ve sertifikasını kontrol eder. |
| Kullanıcı tarafından oluşturulan içerik | Hayır |
| Mesajlaşma ve sohbet | Hayır |
| Reklam | Hayır |
| Ebeveyn denetimi / yaş doğrulama | Hayır |

Sonuç: **4+**

---

## 4. Uygulama gizliliği (App Privacy)

1.0'daki "Veri Toplanmıyor" artık doğru değil; sunucuda veri tutuluyor. Şöyle doldurun:

- "Bu uygulamadan veri topluyor musunuz?" → **Evet**
- İşaretlenecek veri türleri:
  - **Kullanıcı İçeriği → Diğer Kullanıcı İçeriği** (izlenen site adresleri ve adları)
  - **Tanımlayıcılar → Cihaz Kimliği** (uygulamanın ürettiği anonim kimlik ve bildirim anahtarı)
- Her biri için:
  - Kullanım amacı: **Uygulama İşlevselliği**; 2.1'den itibaren **Diğer Kullanıcı İçeriği** için ayrıca **Analitik** (geliştirici paket adlarını ve adresleri hizmeti geliştirmek için görebiliyor)
  - Kullanıcının kimliğine bağlı mı? **Hayır**
  - Takip için kullanılıyor mu? **Hayır**

Sonuç etiketi: **Kimliğinizle İlişkilendirilmeyen Veriler** — Kullanıcı İçeriği, Tanımlayıcılar.

Bu cevaplar projedeki `PrivacyInfo.xcprivacy` ile aynıdır.

---

## 5. App Review notu

İngilizce yazın. **Sign-in required** kutusunu boş bırakın.

```
UpSite (formerly MonSite) is an uptime monitor for website owners. No account or sign-in is required.

How it works:
Sites are checked by our own backend (Cloudflare Workers) at the interval the user chooses, aligned to the hour. When a site goes down or comes back up, the backend sends an Apple push notification. This lets alerts arrive while the app is closed. The app doesn't use any background modes.

How to test:
1. Allow notifications when asked (the prompt appears after adding the first site).
2. On the "Sites" tab, tap + and add any site, e.g. example.com. The first check runs immediately and the result appears within a few seconds.
3. Open the site to see its status, the last 7 days of checks, and notification toggles. "Check now" runs a check on demand. Tapping the address opens the site in Safari; tapping the interval changes it.
4. Settings → "Send test notification" sends a push through the backend.
5. The "Certificates" tab shows SSL certificate expiry dates. These are checked directly from the device once a day when the app opens; tap refresh to recheck.
6. Packages (sharing sites with a team): Settings → "Join a package" and enter UPST-RVW7-K2QA to join our sample package with three sites (one of them, "Test: always down", is intentionally failing). Settings → "Create a package" creates your own package with a key you can share.

Settings shows an "Admin" item only on the developer's own device (configured on the server) to monitor service capacity: package count, sites and new-package notices. It isn't available to other users.

To see a site go down, add an address that returns an error, e.g. httpbin.org/status/503.

Push notifications are used only for the user's own site alerts; there is no marketing content.

Updates: the app never blocks or changes behavior after release. It reads the public App Store lookup (itunes.apple.com/lookup) for its own app ID; if a newer version is live, it shows a dismissible sheet ("Update on the App Store" / "Not now"). The same check is visible at any time at the bottom of Settings ("Check for updates"). There is no server-controlled update requirement.

Data: The backend stores an anonymous random device ID, package names and join keys, the monitored site addresses, check results and the push token. There is no account and no personal information. Settings → "Delete all my data" removes everything from the server.

Contact: help@alpp.studio
```

---

## 6. Ekran görüntüleri

**iPhone 6.9"** (1320 × 2868). Uygulama yalnızca iPhone'u desteklediği için iPad görüntüsü gerekmiyor. 1.0'ın ekran görüntülerini silip bunları yükleyin.

Görüntüler demo verisiyle simülatörde otomatik çekiliyor: GitHub → Actions → **Screenshots** → Run workflow. Sonuç `screenshots` dalına konur: https://github.com/naniniyesuh/monsite/tree/screenshots

| Sıra | Türkçe | English |
|---|---|---|
| 1 | `tr-01-siteler.png` | `en-01-siteler.png` |
| 2 | `tr-02-ayrinti.png` | `en-02-ayrinti.png` |
| 3 | `tr-03-sertifikalar.png` | `en-03-sertifikalar.png` |
| 4 | `tr-04-ayarlar.png` | `en-04-ayarlar.png` |

---

## 7. Olası inceleme soruları

- **Ad çakışması:** "UpSite" alınmışsa ad alanı hata verir. `UpSite: Uptime Monitor` deneyin; ana ekrandaki ad yine "UpSite" kalır.
- **Sunucuya erişim:** İnceleme sırasında sunucu çalışıyor olmalı. Cloudflare panelinde Worker'ı durdurmayın.
- **Özellik kaldırma:** 1.0'daki tarama özellikleri kaldırıldı; "Bu sürümdeki yenilikler" metni bunu açıkça söylüyor.
- **Bildirim izni:** İzin ilk site eklendiğinde isteniyor, uygulama açılır açılmaz değil. Apple bu davranışı tercih ediyor.

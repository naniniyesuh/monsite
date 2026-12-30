import Foundation

enum SiteStatus: String, Codable {
    case unknown, up, down, paused
}

/// Sunucudan gelen site durumu.
struct Site: Identifiable, Codable, Hashable {
    var id: String
    /// Sitenin ait olduğu paket (2.1 sunucusu her zaman gönderir)
    var packageId: String?
    var url: String
    var name: String
    var intervalMin: Int
    var notifyDown: Bool
    var notifyUp: Bool
    var paused: Bool
    var status: String
    var statusSince: Double?
    var lastCode: Int?
    var lastError: String?
    var lastCheckAt: Double?
    var nextCheckAt: Double?
    /// En yeni başta: [zaman(ms), kod]; kod -1 = bağlantı kurulamadı
    var recent: [[Double]]
    var createdAt: Double
    /// Son kontrolde alan adının çözüldüğü IP'ler (DNS yanıtındaki sırayla; ilk IP'ye bağlanılır). 2.2 öncesi sunucuda yok.
    var ips: [String]? = nil
    /// Paketin erişilebilirlik izlemesi kapalıysa false (2.3 öncesi sunucuda yok: açık sayılır)
    var monitored: Bool? = nil
    /// Bu telefonda sessize alındı: izleme sürer, bildirim gelmez (2.3.1)
    var muted: Bool? = nil
    /// Türkiye kontrol noktası varken yurt dışından (Cloudflare) erişim durumu; yalnızca bilgi (2.3.1)
    var abroad: Abroad? = nil
    /// "Şimdi kontrol et" Türkiye kontrol noktasına iletildi, sonuç birkaç saniye içinde gelir (2.3.1)
    var checkPending: Bool? = nil
    /// Ana durumun ölçüldüğü yer: "tr" ya da "global" (2.3.1)
    var checkedFrom: String? = nil
    /// Kesinti onayı (2.3.1): üst üste başarısız kontrol sayısı (site henüz "erişilemiyor" değil) ve ilkinin zamanı
    var failCount: Int? = nil
    var failSince: Double? = nil
    /// Başarılı sayılan yanıt kodları ("200-299, 404"); nil = 200–299 (2.4)
    var okCodes: String? = nil
    /// Paketteki herkes için sessize alındı (2.4): bu telefonda da sessiz görünür, buradan açılamaz
    var mutedAll: Bool? = nil

    var isMutedAll: Bool { mutedAll ?? false }
    /// Akıllı öneri yalnızca site eklendikten sonraki bu süre içinde gösterilir
    static let codeHintWindow: TimeInterval = 24 * 3600
    /// Bu sitenin bildirimleri bu telefona gelmiyor mu (telefonda ya da herkes için sessize alındı)
    var isSilenced: Bool { isMuted || isMutedAll }

    /// Akıllı öneri: site 2xx dışı bir yanıt kodu yüzünden erişilemiyor ya da şüpheliyse o kod
    /// (yanıt hiç gelmediyse nil: zaman aşımı, DNS vb. başarılı sayılamaz).
    var suggestibleCode: Int? {
        // Yalnızca yeni eklenen sitelerde (ilk 24 saat): sonradan dönen 404 gerçek bir hatadır.
        guard isMonitored, !paused, Date().timeIntervalSince1970 - createdAt / 1000 < Self.codeHintWindow else { return nil }
        let failing = displayStatus == .down || isSuspect
        if failing, let c = lastCode, (100...599).contains(c), !OkCodes.accepts(c, okCodes) { return c }
        if let a = abroad, a.isDown || (a.failCount ?? 0) > 0, let c = a.code, (100...599).contains(c), !OkCodes.accepts(c, okCodes) { return c }
        return nil
    }

    /// Yanıt vermiyor, kesinti onayı bekleniyor (30 sn'de bir yeniden bakılıyor)
    var isSuspect: Bool { (failCount ?? 0) > 0 && displayStatus != .down && displayStatus != .paused }

    struct Abroad: Codable, Hashable {
        var status: String
        var since: Double?
        var code: Int?
        var error: String?
        var at: Double?
        var failCount: Int? = nil
        /// Yurt dışı kontrolünde çözülen IP'ler (2.3.1)
        var ips: [String]? = nil
        var isDown: Bool { status == "down" }
        var sinceDate: Date? { since.map { Date(timeIntervalSince1970: $0 / 1000) } }
        var checkedAt: Date? { at.map { Date(timeIntervalSince1970: $0 / 1000) } }
    }

    var isMuted: Bool { muted ?? false }

    /// Paket içinde sıralama: sorunlu siteler üstte. 0 erişilemiyor, 1 bir kontrol noktasından
    /// (ör. yurt dışı) erişilemiyor, 2 yanıt vermiyor (onay bekleniyor), 3 sorun yok.
    var attentionRank: Int {
        guard isMonitored, !paused else { return 3 }
        if displayStatus == .down { return 0 }
        if abroad?.isDown == true { return 1 }
        if isSuspect { return 2 }
        if let a = abroad, (a.failCount ?? 0) > 0, a.status != "paused" { return 2 }
        return 3
    }
    var needsAttention: Bool { attentionRank < 3 }

    /// Sunucu bu siteyi düzenli kontrol ediyor mu
    var isMonitored: Bool { monitored ?? true }

    var displayStatus: SiteStatus {
        if paused || !isMonitored { return .paused }
        return SiteStatus(rawValue: status) ?? .unknown
    }

    var host: String { URL(string: url)?.host ?? url }
    var isHTTPS: Bool { url.lowercased().hasPrefix("https://") }

    var since: Date? { statusSince.map { Date(timeIntervalSince1970: $0 / 1000) } }
    var lastCheck: Date? { lastCheckAt.map { Date(timeIntervalSince1970: $0 / 1000) } }
    /// Sonraki planlı kontrol; sunucuyla aynı kuralla yerelde hesaplanır, böylece uygulama açıkken eskimez.
    /// Kesinti sürerken sunucu sıklıktan bağımsız olarak 30 saniyede bir bakar.
    var nextCheck: Date? {
        if paused { return nil }
        if displayStatus == .down || isSuspect {
            let now = Date().timeIntervalSince1970
            return Date(timeIntervalSince1970: (floor(now / 30) + 1) * 30)
        }
        return CheckInterval.upcoming(intervalMin, count: 1).first
    }

    /// Çubuklar için eskiden yeniye sonuçlar
    var recentOK: [Bool?] {
        recent.reversed().map { pair in
            guard pair.count > 1 else { return nil }
            // Sitenin başarılı saydığı kodlara göre (varsayılan 200–299)
            return OkCodes.accepts(Int(pair[1]), okCodes)
        }
    }

    var codeText: String {
        if paused { return "—" }
        if let c = lastCode, c > 0 { return "\(c)" }
        if displayStatus == .down { return L.s("code.noResponse") }
        return "—"
    }
}

struct SiteState: Codable {
    struct PushInfo: Codable { var at: Double; var result: String }
    var serverTime: Double
    var lastCronAt: Double?
    var lastPush: PushInfo?
    /// App Store'daki son sürüm (sunucu bildirir; güncelleme hatırlatması için ikinci kaynak)
    var latestVersion: String?
    var isAdmin: Bool?
    /// Türkiye kontrol noktası (2.3.1): mode "tr" ise ana durum Türkiye'den belirlenir
    var probe: Probe?
    var packages: [SitePackage]?
    var sites: [Site]

    struct Probe: Codable, Hashable {
        var mode: String
        var online: Bool?
        var seenAt: Double?
        var netFailAt: Double?
        /// Yurt dışı (Cloudflare) kontrollerinin yapıldığı veri merkezi (ör. FRA) ve ülke kodu (ör. DE)
        var globalColo: String? = nil
        var globalCountry: String? = nil
        var globalCity: String? = nil
        var trCity: String? = nil
        var isTurkey: Bool { mode == "tr" }
        var seen: Date? { seenAt.map { Date(timeIntervalSince1970: $0 / 1000) } }
    }
}

/// Ortak site paketi: üyeler aynı siteleri görür, her site bir kez kontrol edilir.
struct SitePackage: Identifiable, Codable, Hashable {
    var id: String
    var name: String
    var key: String
    var isOwner: Bool
    var members: Int
    var retries: Int
    var timeoutS: Int
    /// Erişilebilirlik izleme açık mı (2.3 öncesi sunucuda yok: açık sayılır)
    var monitoring: Bool? = nil
    /// Bakım modu (tüm üyeler için): açıkken bildirim gitmez (2.3.1)
    var maintenance: Bool? = nil
    var maintenanceSince: Double? = nil
    /// Bakım kapatıldıktan sonraki sessiz sürenin sonu (ms)
    var quietUntil: Double? = nil
    /// Bu telefonda paket sessize alındı (2.3.1)
    var muted: Bool? = nil
    /// Kontrol noktaları (2.3.1): Türkiye ve yurt dışı; ikisi birden kapatılamaz
    var vantageTr: Bool? = nil
    var vantageGlobal: Bool? = nil
    /// Kontrol noktalarının bildirimleri (paket ayarı, tüm üyeler için)
    var notifyTr: Bool? = nil
    var notifyGlobal: Bool? = nil
    var createdAt: Double

    var isMonitoring: Bool { monitoring ?? true }
    var inMaintenance: Bool { maintenance ?? false }
    var isMuted: Bool { muted ?? false }
    var usesTurkey: Bool { vantageTr ?? true }
    var usesGlobal: Bool { vantageGlobal ?? true }
    var notifiesTurkey: Bool { notifyTr ?? true }
    var notifiesGlobal: Bool { notifyGlobal ?? true }
    var maintenanceStart: Date? { maintenanceSince.map { Date(timeIntervalSince1970: $0 / 1000) } }
    var quietEnd: Date? { quietUntil.map { Date(timeIntervalSince1970: $0 / 1000) } }

    /// XXXX-XXXX-XXXX
    var prettyKey: String { SitePackage.pretty(key) }

    static func pretty(_ raw: String) -> String {
        let k = raw.uppercased().filter { $0.isLetter || $0.isNumber }
        return stride(from: 0, to: k.count, by: 4).map { i -> String in
            let a = k.index(k.startIndex, offsetBy: i)
            let b = k.index(a, offsetBy: min(4, k.count - i))
            return String(k[a..<b])
        }.joined(separator: "-")
    }
}

/// Yönetici ekranı verisi
struct AdminState: Codable {
    struct Totals: Codable { var packages: Int; var sites: Int; var devices: Int }
    struct Limits: Codable { var sitesPerPackage: Int; var packagesPerDevice: Int; var members: Int; var packages: Int }
    struct PackageInfo: Codable, Identifiable {
        struct SiteInfo: Codable, Hashable { var url: String; var intervalMin: Int; var paused: Bool; var status: String }
        var id: String
        var name: String
        var createdAt: Double
        var members: Int
        var sites: [SiteInfo]
    }
    struct LogEntry: Codable, Hashable {
        var at: Double
        var kind: String
        var packageId: String?
        var text: String
        var date: Date { Date(timeIntervalSince1970: at / 1000) }
    }
    var totals: Totals
    var limits: Limits
    var packages: [PackageInfo]
    var log: [LogEntry]
}

struct SiteHistory: Codable {
    struct Event: Codable, Hashable {
        var at: Double
        var kind: String
        var code: Int?
        var error: String?
        var date: Date { Date(timeIntervalSince1970: at / 1000) }
    }
    struct IPHit: Codable, Hashable {
        var ip: String
        var hits: Int
    }
    /// [zaman(ms), kod]
    var checks: [[Double]]
    var events: [Event]
    /// Her IP'nin kontrollerde kaç kez ilk sırada döndüğü (çoktan aza). 2.2 öncesi sunucuda yok.
    var ips: [IPHit]? = nil
    /// Yurt dışı (Cloudflare) kontrolünde dönen IP'ler (2.3.1)
    var abroadIps: [IPHit]? = nil

    /// Sitenin başarılı saydığı kodlar; sunucu göndermez, geçmiş getirilirken siteden kopyalanır
    var okCodes: String? = nil

    var okValues: [Bool?] {
        checks.reversed().map { p in
            guard p.count > 1 else { return nil }
            return OkCodes.accepts(Int(p[1]), okCodes)
        }
    }

    var uptimePercent: Double? {
        let v = okValues.compactMap { $0 }
        guard !v.isEmpty else { return nil }
        return Double(v.filter { $0 }.count) / Double(v.count) * 100
    }
}

/// Site ayrıntısında gösterilenler: geçmişin özeti. Saklanır, böylece ekran her açılışta son bilinen haliyle başlar.
struct SiteHistorySummary: Codable, Equatable {
    static let barCount = 48

    var uptimePercent: Double?
    var total: Int
    var failed: Int
    /// Son `barCount` kontrol, eskiden yeniye
    var bars: [Bool?]
    var events: [SiteHistory.Event]
    var ips: [SiteHistory.IPHit]
    var abroadIps: [SiteHistory.IPHit] = []

    init(_ h: SiteHistory) {
        let v = h.okValues.compactMap { $0 }
        uptimePercent = h.uptimePercent
        total = v.count
        failed = v.filter { !$0 }.count
        bars = Array(h.okValues.suffix(Self.barCount))
        events = h.events
        ips = h.ips ?? []
        abroadIps = h.abroadIps ?? []
    }

    /// IP dağılımı yüzdeleriyle; tek IP varsa boş (gösterilecek bir dağılım yok).
    var ipShares: [(ip: String, percent: Double)] { Self.shares(ips) }
    var abroadIpShares: [(ip: String, percent: Double)] { Self.shares(abroadIps) }

    static func shares(_ ips: [SiteHistory.IPHit]) -> [(ip: String, percent: Double)] {
        guard ips.count > 1 else { return [] }
        let all = Double(ips.reduce(0) { $0 + $1.hits })
        guard all > 0 else { return [] }
        return ips.map { ($0.ip, Double($0.hits) / all * 100) }
    }
}

/// Kontrol sıklığı (dakika). Hepsi 60'ı tam böler, böylece kontroller hep saat başına hizalı kalır.
enum CheckInterval {
    static let presets = [2, 3, 5, 15, 30, 60]
    static let defaultValue = 15

    /// Listede olmayan bir değeri (ör. eski 6 saatlik ayar ya da dışa aktarılmış dosya) en yakın seçeneğe çeker.
    static func clamp(_ minutes: Int) -> Int {
        presets.min { abs($0 - minutes) < abs($1 - minutes) } ?? defaultValue
    }

    static func label(_ minutes: Int) -> String {
        if minutes >= 60, minutes % 60 == 0 {
            return minutes == 60 ? L.s("interval.1h") : L.s("interval.hours", minutes / 60)
        }
        return L.s("interval.min", minutes)
    }

    /// Şu andan sonraki ilk `count` planlı kontrol (her saat başında yeniden :00'dan sayılır).
    static func upcoming(_ minutes: Int, count: Int, from now: Date = Date()) -> [Date] {
        let step = clamp(minutes)
        let cal = Calendar.current
        guard var t = cal.date(bySetting: .second, value: 0, of: now) else { return [] }
        var out: [Date] = []
        for _ in 0..<(24 * 60) where out.count < count {
            t = t.addingTimeInterval(60)
            if (cal.component(.minute, from: t) % 60) % step == 0 { out.append(t) }
        }
        return out
    }
}

/// Telefonda yapılan sertifika kontrolünün sonucu.
struct CertRecord: Codable, Identifiable, Hashable {
    var id: String { host }
    var host: String
    var notAfter: Date?
    var notBefore: Date?
    var issuer: String?
    var fingerprint: String?
    var trusted: Bool
    var error: String?
    var checkedAt: Date
    /// Sertifika değiştiyse (parmak izi farklı) bu tarih
    var changedAt: Date?
    var previousNotAfter: Date?
    /// Kuantum dirençli anahtar değişimi (X25519MLKEM768): true destekliyor, false desteklemiyor, nil bilinmiyor
    var pq: Bool? = nil

    var daysLeft: Int? {
        guard let notAfter else { return nil }
        return Calendar.current.dateComponents([.day], from: Calendar.current.startOfDay(for: Date()),
                                               to: Calendar.current.startOfDay(for: notAfter)).day
    }

    /// Son 7 gün içinde yenilendi mi
    var recentlyChanged: Bool {
        guard let changedAt else { return false }
        return Date().timeIntervalSince(changedAt) < 7 * 86_400
    }
}

enum Appearance: String, CaseIterable, Identifiable {
    case dark, light, system
    var id: String { rawValue }
}

enum AppLanguage: String, CaseIterable, Identifiable {
    case system, tr, en
    var id: String { rawValue }
}


/// Kontrol noktalarının görünen adları.
enum Vantage {
    /// Cloudflare veri merkezi kodu → şehir (sık görülenler; bilinmeyenlerde yalnızca ülke gösterilir)
    static let cities: [String: String] = [
        "FRA": "Frankfurt", "AMS": "Amsterdam", "LHR": "London", "CDG": "Paris", "MAD": "Madrid", "MXP": "Milano",
        "VIE": "Wien", "WAW": "Warszawa", "ARN": "Stockholm", "CPH": "København", "HEL": "Helsinki", "DUS": "Düsseldorf",
        "MUC": "München", "HAM": "Hamburg", "ZRH": "Zürich", "BRU": "Bruxelles", "DUB": "Dublin", "PRG": "Praha",
        "BUD": "Budapest", "OTP": "București", "SOF": "Sofia", "ATH": "Athína", "IST": "İstanbul", "ESB": "Ankara",
        "ADB": "İzmir", "TLV": "Tel Aviv", "DXB": "Dubai", "BAH": "Manama", "IAD": "Ashburn", "EWR": "Newark",
        "ORD": "Chicago", "DFW": "Dallas", "ATL": "Atlanta", "MIA": "Miami", "SJC": "San Jose", "LAX": "Los Angeles",
        "SEA": "Seattle", "DEN": "Denver", "YYZ": "Toronto", "GRU": "São Paulo", "SIN": "Singapore", "HKG": "Hong Kong",
        "NRT": "Tokyo", "KIX": "Osaka", "ICN": "Seoul", "SYD": "Sydney", "BOM": "Mumbai", "JNB": "Johannesburg",
    ]

    static func country(_ code: String?) -> String? {
        guard let code, code.count == 2 else { return nil }
        return L.locale.localizedString(forRegionCode: code)
    }

    /// "Türkiye (İstanbul)"
    static func turkeyName(_ probe: SiteState.Probe?) -> String {
        let c = country("TR") ?? "Türkiye"
        return probe?.trCity.map { "\(c) (\(L.current == .tr ? $0 : $0.replacingOccurrences(of: "İ", with: "I")))" } ?? c
    }

    /// "Almanya (Frankfurt)"; bilinmiyorsa "Yurt dışı"
    static func globalName(_ probe: SiteState.Probe?) -> String {
        let country = country(probe?.globalCountry)
        let city = probe?.globalCity ?? probe?.globalColo.flatMap { cities[$0] }
        switch (country, city) {
        case let (c?, t?): return "\(c) (\(t))"
        case let (c?, nil): return c
        case let (nil, t?): return t
        default: return L.s("vantage.abroad")
        }
    }
}


/// Başarılı sayılan yanıt kodları: "200-299, 404" (tek kodlar ve tireli aralıklar, virgülle). Sunucudaki
/// `normalizeCodes` ile aynı kural; asıl doğrulama sunucuda.
enum OkCodes {
    static let defaultText = "200-299"

    private static func ranges(_ spec: String) -> [ClosedRange<Int>]? {
        let parts = spec.split(whereSeparator: { $0 == "," || $0 == ";" || $0 == " " }).map { String($0) }.filter { !$0.isEmpty }
        guard !parts.isEmpty, parts.count <= 20 else { return nil }
        var out: [ClosedRange<Int>] = []
        for p in parts {
            let ab = p.replacingOccurrences(of: "–", with: "-").split(separator: "-", omittingEmptySubsequences: false)
            guard ab.count == 1 || ab.count == 2,
                  let a = Int(ab[0]), ab[0].count == 3,
                  let b = ab.count == 2 ? Int(ab[1]) : a, String(b).count == 3,
                  a >= 100, b <= 599, a <= b else { return nil }
            out.append(a...b)
        }
        return out
    }

    /// Boş → nil (varsayılan); geçersiz → .failure; aksi halde düzenli yazım.
    static func normalize(_ raw: String) -> Result<String?, Error> {
        let t = raw.trimmingCharacters(in: .whitespaces)
        if t.isEmpty { return .success(nil) }
        guard let rs = ranges(t) else { return .failure(Invalid()) }
        var merged: [ClosedRange<Int>] = []
        for r in rs.sorted(by: { ($0.lowerBound, $0.upperBound) < ($1.lowerBound, $1.upperBound) }) {
            if let last = merged.last, r.lowerBound <= last.upperBound + 1 {
                merged[merged.count - 1] = last.lowerBound...max(last.upperBound, r.upperBound)
            } else { merged.append(r) }
        }
        let text = merged.map { $0.lowerBound == $0.upperBound ? "\($0.lowerBound)" : "\($0.lowerBound)-\($0.upperBound)" }.joined(separator: ", ")
        return .success(text == defaultText ? nil : text)
    }

    static func accepts(_ code: Int, _ spec: String?) -> Bool {
        let rs = spec.flatMap { ranges($0) } ?? [200...299]
        return rs.contains { $0.contains(code) }
    }

    /// Mevcut ayara bir kod ekler ("404" → "200-299, 404").
    static func adding(_ code: Int, to spec: String?) -> String {
        let base = spec ?? defaultText
        if case .success(let v) = normalize(base + ", \(code)") { return v ?? defaultText }
        return base
    }

    struct Invalid: Error {}
}

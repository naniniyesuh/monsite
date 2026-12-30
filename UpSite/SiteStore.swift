import Foundation
import SwiftUI
import UIKit
@preconcurrency import UserNotifications

/// Uygulamanın durumu: siteler sunucudan gelir, değişiklikler sunucuya gönderilir.
@MainActor
final class SiteStore: ObservableObject {
    static let shared = SiteStore()

    @Published private(set) var sites: [Site] = []
    @Published private(set) var packages: [SitePackage] = []
    @Published private(set) var isAdmin = false
    /// Türkiye kontrol noktasının durumu (2.3.1 sunucusu); nil: eski sunucu ya da demo
    @Published private(set) var probe: SiteState.Probe?
    @Published private(set) var lastCronAt: Date?
    /// Sunucunun bu cihaza son bildirim denemesi (zaman, "sent" ya da hata).
    @Published private(set) var lastPush: SiteState.PushInfo?
    @Published private(set) var loading = false
    @Published private(set) var loadedOnce = false
    @Published var lastError: String?
    @Published private(set) var lastRefresh: Date?
    @Published private(set) var pushToken: String?
    @Published private(set) var notificationsAllowed: Bool?
    /// Bildirime dokunulunca açılacak site
    @Published var openSiteId: String?
    /// Site ayrıntısı için geçmiş özetleri (site kimliğine göre). Diskte saklanır: ayrıntı ekranı
    /// boş ya da yarım bir halden değil, son bilinen haliyle açılır, sonra sessizce tazelenir.
    @Published private(set) var histories: [String: SiteHistorySummary] = HistoryCache.load()

    let api = APIClient.shared
    let demo = ProcessInfo.processInfo.arguments.contains("-UpSiteDemo")
    private var syncTask: Task<Void, Never>?

    private init() {
        if demo {
            (packages, sites, lastCronAt) = DemoData.state()
            probe = DemoData.probe
            loadedOnce = true
            let args = ProcessInfo.processInfo.arguments
            if let i = args.firstIndex(of: "-UpSiteOpenSite"), i + 1 < args.count { openSiteId = args[i + 1] }
        }
        Prefs.shared.onServerSettingsChange = { [weak self] in self?.scheduleDeviceSync() }
    }

    var downSites: [Site] { sites.filter { $0.isMonitored && $0.displayStatus == .down } }
    var upCount: Int { sites.filter { $0.displayStatus == .up }.count }

    func sites(in pkg: SitePackage) -> [Site] { sites.filter { $0.packageId == pkg.id } }

    /// Ana durum Türkiye'den mi belirleniyor (kontrol noktası bağlı)
    var turkeyProbe: Bool { probe?.isTurkey ?? false }
    /// Türkiye kontrol noktası çevrimdışı: durumlar donmuş olabilir, bildirimler bekletiliyor
    var probeOffline: Bool { turkeyProbe && probe?.online == false }
    func package(_ id: String?) -> SitePackage? { packages.first { $0.id == id } }

    /// Sunucu kontrolleri gecikiyor mu (son tur 5 dakikadan eski)?
    var serverLate: Bool {
        guard !demo, let lastCronAt else { return false }
        return Date().timeIntervalSince(lastCronAt) > 5 * 60
    }

    func site(_ id: String) -> Site? { sites.first { $0.id == id } }

    // MARK: Yükleme

    func refresh() async {
        if demo { return }
        guard api.isConfigured else { lastError = APIError.notConfigured.errorDescription; loadedOnce = true; return }
        loading = true
        defer { loading = false; loadedOnce = true }
        do {
            let s = try await api.state()
            sites = s.sites
            packages = s.packages ?? []
            isAdmin = s.isAdmin ?? false
            probe = s.probe
            lastCronAt = s.lastCronAt.map { Date(timeIntervalSince1970: $0 / 1000) }
            lastPush = s.lastPush
            lastRefresh = Date()
            if !demo { UpdateChecker.shared.considerServerLatest(s.latestVersion) }
            lastError = nil
        } catch {
            lastError = error.localizedDescription
        }
    }

    // MARK: Site işlemleri

    func add(url: String, name: String, interval: Int, notifyDown: Bool, notifyUp: Bool, trackCert: Bool, packageId: String?) async throws -> Site {
        let site: Site
        if demo {
            site = DemoData.newSite(url: url, name: name, interval: interval, packageId: packageId ?? packages.first?.id)
        } else {
            site = try await api.addSite(url: url, name: name, interval: interval, notifyDown: notifyDown, notifyUp: notifyUp, packageId: packageId)
        }
        sites.append(site)
        // İlk sitede sunucu kişisel paketi kendisi oluşturur; paket listesini tazele.
        if !demo && (site.packageId == nil || package(site.packageId) == nil) { await refresh() }
        if !trackCert { Prefs.shared.certExcluded.insert(site.id) }
        await requestNotificationPermissionIfNeeded()
        if !demo {
            // İlk kontrolün sonucunu birkaç saniye sonra getir.
            Task { try? await Task.sleep(nanoseconds: 4_000_000_000); await self.refresh() }
        }
        return site
    }

    /// Sitenin adresini değiştirir; sunucu siteyi yeni eklenmiş gibi sıfırlar (geçmiş silinir). Hata fırlatır (ör. aynı adres pakette var).
    func changeURL(_ site: Site, to url: String) async throws {
        guard let i = sites.firstIndex(where: { $0.id == site.id }) else { return }
        if demo {
            sites[i].url = url.hasPrefix("http") ? url : "https://" + url
            sites[i].status = "unknown"; sites[i].recent = []; sites[i].lastCode = nil
            return
        }
        let updated = try await api.updateSite(site.id, ["url": url])
        if let j = sites.firstIndex(where: { $0.id == site.id }) { sites[j] = updated }
        histories[site.id] = nil
        HistoryCache.save(histories)
        Prefs.shared.certExcluded.remove(site.id)
        Task { try? await Task.sleep(nanoseconds: 5_000_000_000); await self.refresh() }
    }

    /// Bu telefonda sitenin bildirimlerini sessize alır / açar (izleme sürer).
    func setMuted(_ site: Site, _ on: Bool) async {
        guard let i = sites.firstIndex(where: { $0.id == site.id }) else { return }
        sites[i].muted = on
        if demo { return }
        do {
            var updated = try await api.updateSite(site.id, ["muted": on])
            if updated.recent.isEmpty { updated.recent = sites[i].recent; updated.lastCheckAt = sites[i].lastCheckAt; updated.lastCode = sites[i].lastCode }
            if let j = sites.firstIndex(where: { $0.id == site.id }) { sites[j] = updated }
            lastError = nil
        } catch {
            if let j = sites.firstIndex(where: { $0.id == site.id }) { sites[j].muted = !on }
            lastError = error.localizedDescription
        }
    }

    /// Paketteki herkes için sessize alma (2.4): tüm üyeleri etkiler.
    func setMutedAll(_ site: Site, _ on: Bool) async {
        guard let i = sites.firstIndex(where: { $0.id == site.id }) else { return }
        sites[i].mutedAll = on
        if demo { return }
        do {
            var updated = try await api.updateSite(site.id, ["mutedAll": on])
            if updated.recent.isEmpty { updated.recent = sites[i].recent; updated.lastCheckAt = sites[i].lastCheckAt; updated.lastCode = sites[i].lastCode }
            if let j = sites.firstIndex(where: { $0.id == site.id }) { sites[j] = updated }
            lastError = nil
        } catch {
            if let j = sites.firstIndex(where: { $0.id == site.id }) { sites[j].mutedAll = !on }
            lastError = error.localizedDescription
        }
    }

    /// Başarılı sayılan yanıt kodlarını kaydeder (nil = 200–299). Sunucu siteyi hemen yeniden kontrol eder.
    func setOkCodes(_ site: Site, _ codes: String?) async throws {
        guard let i = sites.firstIndex(where: { $0.id == site.id }) else { return }
        if demo { sites[i].okCodes = codes; return }
        let updated = try await api.updateSite(site.id, ["okCodes": codes.map { $0 as Any } ?? NSNull()])
        if let j = sites.firstIndex(where: { $0.id == site.id }) { sites[j] = updated }
        lastError = nil
        // Yeniden kontrolün sonucu birkaç saniye içinde gelir
        Task { [weak self] in
            try? await Task.sleep(nanoseconds: 4_000_000_000)
            await self?.refresh()
            if let s = self?.site(site.id) { await self?.loadHistory(s) }
        }
    }

    func update(_ site: Site, name: String? = nil, interval: Int? = nil, notifyDown: Bool? = nil, notifyUp: Bool? = nil, paused: Bool? = nil) async {
        var f: [String: Any] = [:]
        if let name { f["name"] = name }
        if let interval { f["intervalMin"] = interval }
        if let notifyDown { f["notifyDown"] = notifyDown }
        if let notifyUp { f["notifyUp"] = notifyUp }
        if let paused { f["paused"] = paused }
        guard let i = sites.firstIndex(where: { $0.id == site.id }) else { return }
        if demo {
            if let name { sites[i].name = name }
            if let interval { sites[i].intervalMin = interval }
            if let notifyDown { sites[i].notifyDown = notifyDown }
            if let notifyUp { sites[i].notifyUp = notifyUp }
            if let paused { sites[i].paused = paused }
            return
        }
        do {
            var updated = try await api.updateSite(site.id, f)
            // PATCH yanıtında son sonuçlar yok; eldeki geçmişi koru.
            if updated.recent.isEmpty { updated.recent = sites[i].recent; updated.lastCheckAt = sites[i].lastCheckAt; updated.lastCode = sites[i].lastCode }
            if let j = sites.firstIndex(where: { $0.id == site.id }) { sites[j] = updated }
            lastError = nil
        } catch {
            lastError = error.localizedDescription
        }
    }

    func delete(_ site: Site) async {
        if !demo {
            do { try await api.deleteSite(site.id) } catch { lastError = error.localizedDescription; return }
        }
        sites.removeAll { $0.id == site.id }
        histories[site.id] = nil
        if !demo { HistoryCache.save(histories) }
        Prefs.shared.certExcluded.remove(site.id)
    }

    func checkNow(_ site: Site) async {
        if demo { return }
        do {
            var s = try await api.checkNow(site.id)
            if s.recent.isEmpty, let old = sites.first(where: { $0.id == s.id }) { s.recent = old.recent; s.lastCheckAt = old.lastCheckAt }
            if let i = sites.firstIndex(where: { $0.id == s.id }) { sites[i] = s }
            lastError = nil
            // Türkiye kontrol noktası isteği birkaç saniye içinde alır (en geç ~30 sn); sonucu bekle.
            if s.checkPending == true {
                for _ in 0..<12 {
                    try? await Task.sleep(nanoseconds: 4_000_000_000)
                    await refresh()
                    if self.site(site.id)?.checkPending != true { break }
                }
            }
        } catch {
            lastError = error.localizedDescription
        }
    }

    /// Paketteki tüm siteleri şimdi kontrol eder (izleme açıksa sunucuda/Türkiye'den). Kaç site istendiğini döner.
    @discardableResult
    func checkAll(_ pkg: SitePackage) async -> Int {
        guard pkg.isMonitoring, !demo else { return 0 }
        let list = sites(in: pkg).filter { !$0.paused }
        await withTaskGroup(of: Void.self) { group in
            var running = 0
            for s in list {
                if running >= 6 { _ = await group.next(); running -= 1 }
                group.addTask { [api] in _ = try? await api.checkNow(s.id) }
                running += 1
            }
        }
        await refresh()
        if turkeyProbe {
            for _ in 0..<12 where sites(in: pkg).contains(where: { $0.checkPending == true }) {
                try? await Task.sleep(nanoseconds: 4_000_000_000)
                await refresh()
            }
        }
        return list.count
    }

    func history(_ site: Site) async -> SiteHistory? {
        var h = demo ? DemoData.history(for: site) : try? await api.history(site.id)
        h?.okCodes = site.okCodes
        return h
    }

    /// Geçmişi getirir ve özetini saklar. Hata olursa eldeki özet korunur.
    func loadHistory(_ site: Site) async {
        guard let h = await history(site) else { return }
        let summary = SiteHistorySummary(h)
        guard histories[site.id] != summary else { return }
        histories[site.id] = summary
        if !demo { HistoryCache.save(histories) }
    }

    // MARK: Paketler

    func createPackage(name: String, monitoring: Bool = true) async throws -> SitePackage {
        if demo {
            let p = SitePackage(id: UUID().uuidString, name: name, key: "DEMO7K2PQ9XA", isOwner: true, members: 1, retries: 5, timeoutS: 15,
                                monitoring: monitoring, createdAt: Date().timeIntervalSince1970 * 1000)
            packages.append(p)
            return p
        }
        let p = try await api.createPackage(name: name, monitoring: monitoring)
        packages.append(p)
        return p
    }

    /// Paketin erişilebilirlik izlemesini açar/kapatır (izlemesi açık pakette en fazla 50 site).
    func setMonitoring(_ pkg: SitePackage, _ on: Bool) async throws {
        guard let i = packages.firstIndex(where: { $0.id == pkg.id }) else { return }
        if demo {
            packages[i].monitoring = on
            for j in sites.indices where sites[j].packageId == pkg.id { sites[j].monitored = on }
            return
        }
        let p = try await api.updatePackage(pkg.id, ["monitoring": on])
        if let j = packages.firstIndex(where: { $0.id == p.id }) { packages[j] = p }
        await refresh()
    }

    /// Bakım modu (paketin tüm üyeleri için): açıkken bildirim gitmez; kapatınca 5 dk daha sessiz kalınır.
    func setMaintenance(_ pkg: SitePackage, _ on: Bool) async throws {
        guard let i = packages.firstIndex(where: { $0.id == pkg.id }) else { return }
        if demo {
            packages[i].maintenance = on
            packages[i].maintenanceSince = on ? Date().timeIntervalSince1970 * 1000 : nil
            packages[i].quietUntil = on ? nil : (Date().timeIntervalSince1970 + 300) * 1000
            return
        }
        let p = try await api.updatePackage(pkg.id, ["maintenance": on])
        if let j = packages.firstIndex(where: { $0.id == p.id }) { packages[j] = p }
    }

    /// Paketin kontrol noktalarını değiştirir (ikisi birden kapatılamaz; sunucu durumları sıfırlar).
    func setVantages(_ pkg: SitePackage, turkey: Bool, global: Bool) async throws {
        guard turkey || global, let i = packages.firstIndex(where: { $0.id == pkg.id }) else { return }
        if demo { packages[i].vantageTr = turkey; packages[i].vantageGlobal = global; return }
        let p = try await api.updatePackage(pkg.id, ["vantageTr": turkey, "vantageGlobal": global])
        if let j = packages.firstIndex(where: { $0.id == p.id }) { packages[j] = p }
        await refresh()
    }

    /// Kontrol noktalarının bildirimlerini açar/kapatır (paketteki herkes için).
    func setVantageNotify(_ pkg: SitePackage, turkey: Bool, global: Bool) async throws {
        guard let i = packages.firstIndex(where: { $0.id == pkg.id }) else { return }
        if demo { packages[i].notifyTr = turkey; packages[i].notifyGlobal = global; return }
        let p = try await api.updatePackage(pkg.id, ["notifyTr": turkey, "notifyGlobal": global])
        if let j = packages.firstIndex(where: { $0.id == p.id }) { packages[j] = p }
    }

    /// Bu telefonda paketin bildirimlerini sessize alır / açar.
    func setPackageMuted(_ pkg: SitePackage, _ on: Bool) async {
        guard let i = packages.firstIndex(where: { $0.id == pkg.id }) else { return }
        packages[i].muted = on
        if demo { return }
        do {
            let p = try await api.updatePackage(pkg.id, ["muted": on])
            if let j = packages.firstIndex(where: { $0.id == p.id }) { packages[j] = p }
            lastError = nil
        } catch {
            if let j = packages.firstIndex(where: { $0.id == pkg.id }) { packages[j].muted = !on }
            lastError = error.localizedDescription
        }
    }

    /// Dosyadan okunan alan adlarını pakete ekler.
    func importDomains(_ pkg: SitePackage, _ domains: [String], interval: Int) async throws -> APIClient.ImportResult {
        if demo {
            var added = 0
            for d in domains where !sites.contains(where: { $0.packageId == pkg.id && $0.host == d }) {
                var s = DemoData.newSite(url: d, name: d, interval: interval, packageId: pkg.id)
                s.monitored = pkg.isMonitoring
                sites.append(s); added += 1
            }
            return .init(added: added, duplicates: domains.count - added, invalid: 0, overLimit: 0)
        }
        let r = try await api.importSites(pkg.id, domains: domains, interval: interval)
        await refresh()
        return r
    }

    func joinPackage(key: String) async throws -> SitePackage {
        if demo { throw APIError.server(404, "invalid-key") }
        let p = try await api.joinPackage(key: key)
        await refresh()
        return p
    }

    func updatePackage(_ pkg: SitePackage, name: String? = nil, retries: Int? = nil, timeoutS: Int? = nil) async {
        var f: [String: Any] = [:]
        if let name { f["name"] = name }
        if let retries { f["retries"] = retries }
        if let timeoutS { f["timeoutS"] = timeoutS }
        guard let i = packages.firstIndex(where: { $0.id == pkg.id }) else { return }
        if demo {
            if let name { packages[i].name = name }
            if let retries { packages[i].retries = retries }
            if let timeoutS { packages[i].timeoutS = timeoutS }
            return
        }
        do {
            let p = try await api.updatePackage(pkg.id, f)
            if let j = packages.firstIndex(where: { $0.id == p.id }) { packages[j] = p }
            lastError = nil
        } catch {
            lastError = error.localizedDescription
        }
    }

    func rotateKey(_ pkg: SitePackage) async throws {
        let p = try await api.rotateKey(pkg.id)
        if let i = packages.firstIndex(where: { $0.id == p.id }) { packages[i] = p }
    }

    /// Paketten ayrılır; sahibi "sil" derse paket herkes için silinir.
    func leave(_ pkg: SitePackage, delete: Bool) async throws {
        if !demo {
            if delete { try await api.deletePackage(pkg.id) } else { try await api.leavePackage(pkg.id) }
        }
        let gone = Set(sites(in: pkg).map(\.id))
        packages.removeAll { $0.id == pkg.id }
        sites.removeAll { gone.contains($0.id) }
        for id in gone { histories[id] = nil }
        if !demo { HistoryCache.save(histories) }
    }

    func admin() async throws -> AdminState {
        try await api.admin()
    }

    // MARK: Veri

    func clearHistory() async -> Bool {
        if demo { return true }
        do {
            try await api.clearHistory()
            histories = [:]
            HistoryCache.save([:])
            await refresh()
            return true
        } catch { lastError = error.localizedDescription; return false }
    }

    func deleteAllData() async -> Bool {
        if !demo {
            do { try await api.deleteDevice() } catch { lastError = error.localizedDescription; return false }
        }
        api.resetIdentity()
        sites = []
        packages = []
        histories = [:]
        HistoryCache.save([:])
        isAdmin = false
        lastCronAt = nil
        CertStore.shared.clear()
        Prefs.shared.resetAll()
        UNUserNotificationCenter.current().removeAllPendingNotificationRequests()
        if !demo { await syncDevice() }
        return true
    }

    // MARK: Bildirimler ve cihaz ayarları

    func refreshNotificationStatus() async {
        if demo { notificationsAllowed = true; pushToken = pushToken ?? "demo"; return }
        let s = await UNUserNotificationCenter.current().notificationSettings()
        switch s.authorizationStatus {
        case .authorized, .provisional, .ephemeral:
            notificationsAllowed = true
            UIApplication.shared.registerForRemoteNotifications()
        case .denied: notificationsAllowed = false
        default: notificationsAllowed = nil
        }
    }

    func requestNotificationPermissionIfNeeded() async {
        let s = await UNUserNotificationCenter.current().notificationSettings()
        if s.authorizationStatus == .notDetermined {
            let ok = (try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])) ?? false
            notificationsAllowed = ok
            if ok { UIApplication.shared.registerForRemoteNotifications() }
        } else {
            await refreshNotificationStatus()
        }
    }

    func didRegister(token: Data) {
        let hex = token.map { String(format: "%02x", $0) }.joined()
        pushToken = hex
        Task { await syncDevice() }
    }

    private func scheduleDeviceSync() {
        syncTask?.cancel()
        syncTask = Task {
            try? await Task.sleep(nanoseconds: 600_000_000)
            if Task.isCancelled { return }
            await syncDevice()
        }
    }

    func syncDevice() async {
        if demo || !api.isConfigured { return }
        var f = Prefs.shared.serverFields
        if let pushToken {
            f["apnsToken"] = pushToken
            #if DEBUG
            f["apnsEnv"] = "sandbox"
            #else
            f["apnsEnv"] = "production"
            #endif
        }
        do { try await api.updateDevice(f) } catch { lastError = error.localizedDescription }
    }

    /// (başarılı mı, mesaj)
    func sendTestPush() async -> (Bool, String) {
        if demo { return (true, L.s("push.test.sent")) }
        await requestNotificationPermissionIfNeeded()
        if notificationsAllowed == false { return (false, L.s("push.denied")) }
        if pushToken == nil {
            try? await Task.sleep(nanoseconds: 1_500_000_000)
        }
        guard pushToken != nil else { return (false, L.s("error.noToken")) }
        await syncDevice()
        do {
            let r = try await api.testPush()
            return r.outcome == "sent" ? (true, L.s("push.test.sent")) : (false, L.s("push.test.failed", r.reason ?? r.outcome))
        } catch {
            return (false, error.localizedDescription)
        }
    }
}

/// Geçmiş özetlerinin disk önbelleği (Caches klasöründe; silinirse yalnızca ilk açılış yeniden yüklenir).
enum HistoryCache {
    private static var url: URL? {
        FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first?.appendingPathComponent("site-history.json")
    }

    static func load() -> [String: SiteHistorySummary] {
        if ProcessInfo.processInfo.arguments.contains("-UpSiteDemo") { return [:] }
        guard let url, let data = try? Data(contentsOf: url) else { return [:] }
        return (try? JSONDecoder().decode([String: SiteHistorySummary].self, from: data)) ?? [:]
    }

    static func save(_ value: [String: SiteHistorySummary]) {
        guard let url, let data = try? JSONEncoder().encode(value) else { return }
        try? data.write(to: url, options: .atomic)
    }
}

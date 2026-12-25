import SwiftUI
import UIKit
@preconcurrency import UserNotifications

final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(_ application: UIApplication,
                     didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        Task { @MainActor in SiteStore.shared.didRegister(token: deviceToken) }
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        print("Bildirim kaydı başarısız: \(error.localizedDescription)")
    }

    // Uygulama açıkken de bildirim göster
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .list, .sound])
        Task { @MainActor in await SiteStore.shared.refresh() }
    }

    // Bildirime dokunulunca ilgili siteyi aç
    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                withCompletionHandler completionHandler: @escaping () -> Void) {
        let info = response.notification.request.content.userInfo
        let siteId = info["siteId"] as? String
        let isCert = response.notification.request.identifier.hasPrefix("cert.")
        Task { @MainActor in
            if isCert { RootRouter.shared.tab = .certificates }
            else if let siteId {
                RootRouter.shared.tab = .sites
                SiteStore.shared.openSiteId = siteId
            }
            await SiteStore.shared.refresh()
        }
        completionHandler()
    }
}

@MainActor
final class RootRouter: ObservableObject {
    static let shared = RootRouter()
    enum Tab: Hashable { case sites, certificates, settings }
    @Published var tab: Tab = .sites
    /// Davet bağlantısından gelen paket anahtarı: "Pakete katıl" sayfası bununla açılır.
    @Published var invite: Invite?

    struct Invite: Identifiable { let id = UUID(); let key: String }

    /// https://alpp.studio/upsite/join/?k=XXXX-XXXX-XXXX ya da upsite://join?k=…
    @discardableResult
    func handle(_ url: URL) -> Bool {
        let isWeb = (url.scheme == "https" || url.scheme == "http") && url.host == "alpp.studio" && url.path.hasPrefix("/upsite/join")
        let isScheme = url.scheme == "upsite" && (url.host == "join" || url.path.contains("join"))
        guard isWeb || isScheme else { return false }
        let raw = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "k" || $0.name == "key" }?.value ?? ""
        let key = raw.uppercased().filter { $0.isLetter || $0.isNumber }
        guard key.count >= 8 else { return false }
        invite = Invite(key: key)
        return true
    }

    static func inviteURL(_ key: String) -> URL {
        URL(string: "https://alpp.studio/upsite/join/?k=\(SitePackage.pretty(key))")!
    }

    init() {
        // Ekran görüntüleri için: -UpSiteTab certs|settings
        let args = ProcessInfo.processInfo.arguments
        if let i = args.firstIndex(of: "-UpSiteTab"), i + 1 < args.count {
            switch args[i + 1] {
            case "certs": tab = .certificates
            case "settings": tab = .settings
            default: tab = .sites
            }
        }
    }
}

@main
struct UpSiteApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @Environment(\.scenePhase) private var scenePhase
    @StateObject private var store = SiteStore.shared
    @StateObject private var certs = CertStore.shared
    @StateObject private var prefs = Prefs.shared
    @StateObject private var router = RootRouter.shared
    @StateObject private var updates = UpdateChecker.shared

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(store)
                .environmentObject(certs)
                .environmentObject(prefs)
                .environmentObject(router)
                .environmentObject(updates)
                .environmentObject(CollapseState.shared)
                .preferredColorScheme(prefs.colorScheme)
                .tint(Theme.accent)
                .id(prefs.language)
                .onOpenURL { router.handle($0) }
                .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { activity in
                    if let url = activity.webpageURL { router.handle(url) }
                }
        }
        .onChange(of: scenePhase) { phase in
            guard phase == .active else { return }
            Task {
                await store.refreshNotificationStatus()
                await store.refresh()
                await store.syncDevice()
                await certs.checkIfDue(store.sites)
                await updates.checkInBackground()
            }
        }
    }
}

struct RootView: View {
    @EnvironmentObject private var router: RootRouter
    @EnvironmentObject private var store: SiteStore
    @EnvironmentObject private var certs: CertStore
    @EnvironmentObject private var updates: UpdateChecker
    @State private var splash = true

    /// Hatırlatma açılış animasyonu bitince gelir; "Şimdi değil" ile kapatılabilir.
    private var showUpdatePrompt: Binding<Bool> {
        Binding(get: { updates.promptVisible && updates.release != nil && !splash && !store.demo },
                set: { if !$0 && updates.promptVisible { updates.notNow() } })
    }

    var body: some View {
        // TabView her zaman yerinde kalır; açılış animasyonu üstüne kapanır.
        tabs
            .overlay {
                if splash { SplashView().transition(.opacity) }
            }
            .task { await launch() }
            .sheet(item: $router.invite) { inv in JoinPackageView(initialKey: inv.key) }
            .sheet(isPresented: showUpdatePrompt) {
                if let release = updates.release {
                    UpdatePromptView(release: release)
                        .environmentObject(updates)
                        .presentationDetents([.medium, .large])
                        .presentationDragIndicator(.visible)
                }
            }
    }

    /// Açılış: en az 1,3 sn animasyon; bu sırada siteler ve sertifikalar hazırlanır (en fazla 3 sn beklenir).
    private func launch() async {
        guard splash else { return }
        let started = Date()
        let work = Task { @MainActor in
            await store.refresh()
            await certs.checkIfDue(store.sites)
        }
        try? await Task.sleep(nanoseconds: 1_300_000_000)
        _ = await withTaskGroup(of: Bool.self) { group in
            group.addTask { await work.value; return true }
            group.addTask {
                let left = max(0, 3 - Date().timeIntervalSince(started))
                try? await Task.sleep(nanoseconds: UInt64(left * 1_000_000_000))
                return false
            }
            let first = await group.next()
            group.cancelAll()
            return first ?? false
        }
        withAnimation(.easeOut(duration: 0.35)) { splash = false }
        if !store.demo { await updates.checkInBackground() }
    }

    private var tabs: some View {
        TabView(selection: $router.tab) {
            SitesView()
                .tabItem { Label(L.s("tab.sites"), systemImage: "waveform.path.ecg") }
                .tag(RootRouter.Tab.sites)
            CertificatesView()
                .tabItem { Label(L.s("tab.certs"), systemImage: "checkmark.shield") }
                .tag(RootRouter.Tab.certificates)
            SettingsView()
                .tabItem { Label(L.s("tab.settings"), systemImage: "gearshape") }
                .tag(RootRouter.Tab.settings)
        }
        .toolbarBackground(Theme.tabBar, for: .tabBar)
        .toolbarBackground(.visible, for: .tabBar)
    }
}

// MARK: - Güncelleme hatırlatması

/// İsteğe bağlı "yeni sürüm" hatırlatması.
///
/// App Review kuralları (yönerge 5.6 — sunucunun açtığı zorunlu güncelleme ekranı inceleme sırasında
/// gizlenen bir özellik sayıldı):
/// - Uygulamayı asla engellemez: "App Store'da güncelle" ya da "Şimdi değil".
/// - Uzaktan anahtar yok: tek kaynak Apple'ın herkese açık App Store sorgusu.
/// - Aynı denetim Ayarlar'da "Güncellemeleri denetle" olarak herkese (inceleyene de) açık.
@MainActor
final class UpdateChecker: ObservableObject {
    static let shared = UpdateChecker()

    struct Release: Equatable { let version: String; let notes: String? }
    enum Status: Equatable { case idle, checking, upToDate, available(Release), failed }

    @Published private(set) var release: Release?
    @Published private(set) var status: Status = .idle
    @Published var promptVisible = false

    private let appID = "6830828921"
    private var lastCheck: Date?
    private let minimumInterval: TimeInterval = 6 * 60 * 60
    private let remindAgainAfter: TimeInterval = 3 * 24 * 60 * 60

    /// Açılışta ve uygulama öne gelince. Sessiz: hata olursa hiçbir şey göstermez.
    func checkInBackground() async {
        if let lastCheck, Date().timeIntervalSince(lastCheck) < minimumInterval { return }
        lastCheck = Date()
        guard let latest = try? await fetchLatest() else { return }
        apply(latest)
        if let release, shouldRemind(about: release) { promptVisible = true }
    }

    /// Ayarlar'daki "Güncellemeleri denetle".
    func checkNow() async {
        status = .checking
        lastCheck = Date()
        do {
            apply(try await fetchLatest())
            status = release.map(Status.available) ?? .upToDate
        } catch {
            status = .failed
        }
    }

    /// Sunucunun bildirdiği son sürüm. App Store sorgusu yeni sürümü geç gösterdiğinde de hatırlatma çıksın diye.
    func considerServerLatest(_ version: String?) {
        guard let version, !version.isEmpty, Self.isVersion(AppInfo.version, olderThan: version) else { return }
        if let release, !Self.isVersion(release.version, olderThan: version) { return }
        let r = Release(version: version, notes: release?.notes)
        release = r
        if shouldRemind(about: r) { promptVisible = true }
    }

    func notNow() {
        promptVisible = false
        guard let release else { return }
        UserDefaults.standard.set(release.version, forKey: "updateDismissedVersion")
        UserDefaults.standard.set(Date(), forKey: "updateDismissedAt")
    }

    private func apply(_ latest: Release?) {
        if let latest, Self.isVersion(AppInfo.version, olderThan: latest.version) {
            // Sunucunun bildirdiği daha yeni bir sürüm varsa onu koru (App Store sorgusu geç güncellenebilir)
            if let release, Self.isVersion(latest.version, olderThan: release.version) { return }
            release = latest
        } else if let release, Self.isVersion(AppInfo.version, olderThan: release.version) {
            // App Store sorgusu henüz eski sürümü gösteriyor; sunucudan gelen bilgi geçerli kalsın
            return
        } else {
            release = nil
            promptVisible = false
        }
    }

    private func shouldRemind(about release: Release) -> Bool {
        let d = UserDefaults.standard
        guard d.string(forKey: "updateDismissedVersion") == release.version,
              let at = d.object(forKey: "updateDismissedAt") as? Date else { return true }
        return Date().timeIntervalSince(at) > remindAgainAfter
    }

    private struct Lookup: Decodable {
        struct Item: Decodable { let version: String; let releaseNotes: String? }
        let results: [Item]
    }

    /// Mağazadaki sürüm; uygulama mağazada (henüz) yoksa nil.
    private func fetchLatest() async throws -> Release? {
        for country in ["tr", "us"] {
            var c = URLComponents(string: "https://itunes.apple.com/lookup")!
            c.queryItems = [URLQueryItem(name: "id", value: appID),
                            URLQueryItem(name: "country", value: country),
                            URLQueryItem(name: "t", value: String(Int(Date().timeIntervalSince1970)))]
            let request = URLRequest(url: c.url!, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 10)
            let (data, _) = try await URLSession.shared.data(for: request)
            if let item = try JSONDecoder().decode(Lookup.self, from: data).results.first {
                let notes = item.releaseNotes?.trimmingCharacters(in: .whitespacesAndNewlines)
                return Release(version: item.version, notes: notes?.isEmpty == false ? notes : nil)
            }
        }
        return nil
    }

    /// "2.2" < "2.10", "2.2" == "2.2.0".
    nonisolated static func isVersion(_ a: String, olderThan b: String) -> Bool {
        let x = a.split(separator: ".").map { Int($0) ?? 0 }
        let y = b.split(separator: ".").map { Int($0) ?? 0 }
        for i in 0..<max(x.count, y.count) {
            let l = i < x.count ? x[i] : 0, r = i < y.count ? y[i] : 0
            if l != r { return l < r }
        }
        return false
    }
}

/// "UpSite'ın yeni sürümü hazır" — her zaman atlanabilir.
struct UpdatePromptView: View {
    @EnvironmentObject private var updates: UpdateChecker
    @Environment(\.openURL) private var openURL
    let release: UpdateChecker.Release

    var body: some View {
        VStack(spacing: 14) {
            LogoMark(size: 64)
                .padding(.top, 20)
            Text(L.s("update.title"))
                .font(.title3.weight(.bold))
                .foregroundStyle(Theme.text)
                .multilineTextAlignment(.center)
            Text(L.s("update.body"))
                .font(.body)
                .foregroundStyle(Theme.text2)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
            if let notes = release.notes {
                VStack(alignment: .leading, spacing: 6) {
                    Text(L.s("update.whatsNew"))
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(Theme.text3)
                    Text(notes)
                        .font(.subheadline)
                        .foregroundStyle(Theme.text2)
                        .lineLimit(6)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(14)
                .background(Theme.surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            }
            Spacer(minLength: 0)
            Button(L.s("update.button")) {
                updates.promptVisible = false
                openURL(AppInfo.appStoreURL)
            }
            .buttonStyle(PrimaryButtonStyle())
            Button(L.s("update.later")) { updates.notNow() }
                .font(.headline)
                .foregroundStyle(Theme.text2)
                .frame(maxWidth: .infinity, minHeight: 44)
            Text(L.s("update.available", release.version))
                .font(.footnote)
                .foregroundStyle(Theme.text3)
        }
        .padding(.horizontal, 24)
        .padding(.bottom, 8)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.bg.ignoresSafeArea())
    }
}

/// Ayarlar'ın en altındaki "Güncellemeleri denetle".
struct UpdateCheckRow: View {
    @EnvironmentObject private var updates: UpdateChecker
    @Environment(\.openURL) private var openURL

    var body: some View {
        VStack(spacing: 6) {
            switch updates.status {
            case .available(let release):
                Text(L.s("update.available", release.version))
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Theme.accent)
                Button(L.s("update.button")) { openURL(AppInfo.appStoreURL) }
                    .font(.subheadline.weight(.semibold))
                    .frame(minHeight: 44)
            case .checking:
                Text(L.s("update.checking"))
                    .font(.footnote)
                    .foregroundStyle(Theme.text3)
                    .frame(minHeight: 44)
            default:
                if updates.status == .upToDate {
                    Text(L.s("update.latest")).font(.footnote).foregroundStyle(Theme.text2)
                } else if updates.status == .failed {
                    Text(L.s("update.failed")).font(.footnote).foregroundStyle(Theme.text3)
                        .multilineTextAlignment(.center)
                }
                Button {
                    Task { await updates.checkNow() }
                } label: {
                    Label(L.s("update.check"), systemImage: "arrow.triangle.2.circlepath")
                        .font(.subheadline.weight(.semibold))
                }
                .frame(minHeight: 44)
            }
        }
    }
}

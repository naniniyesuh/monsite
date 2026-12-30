import SwiftUI

enum SitesRoute: Hashable {
    case site(String)
    case package(String)
}

struct SitesView: View {
    @EnvironmentObject private var store: SiteStore
    @EnvironmentObject private var collapse: CollapseState
    @State private var addTo: AddTarget?
    @State private var joining = false
    @State private var path: [SitesRoute] = []

    /// Site ekleme sayfasının hangi pakete açılacağı
    struct AddTarget: Identifiable { let id = UUID(); let packageId: String? }

    var body: some View {
        NavigationStack(path: $path) {
            List {
                if !store.sites.isEmpty {
                    Section {
                        SummaryCard()
                            .listRowInsets(EdgeInsets())
                            .listRowBackground(Color.clear)
                    }
                }

                if let err = store.lastError {
                    Section {
                        Label(err, systemImage: "exclamationmark.triangle.fill")
                            .font(.subheadline)
                            .foregroundStyle(Theme.warn)
                            .themedRow()
                    }
                } else if store.probeOffline {
                    Section {
                        Label(store.probe?.seen.map { L.s("probe.offlineSince", SiteText.relative($0)) } ?? L.s("probe.offline"),
                              systemImage: "antenna.radiowaves.left.and.right.slash")
                            .font(.subheadline)
                            .foregroundStyle(Theme.warn)
                            .themedRow()
                    }
                } else if store.serverLate {
                    Section {
                        Label(L.s("server.late"), systemImage: "clock.badge.exclamationmark")
                            .font(.subheadline)
                            .foregroundStyle(Theme.warn)
                            .themedRow()
                    }
                }

                if store.sites.isEmpty && store.packages.isEmpty && store.loadedOnce {
                    Section { EmptySites(add: { addTo = AddTarget(packageId: nil) }, join: { joining = true }) }
                        .listRowBackground(Color.clear)
                }

                ForEach(store.packages) { pkg in
                    let all = store.sites(in: pkg)
                    // Sorunlu siteler (erişilemeyen, bir kontrol noktasından erişilemeyen, yanıt vermeyen) paketin en üstünde;
                    // kendi aralarında ve geri kalanlar mevcut sırasını korur.
                    let sorted = all.enumerated().sorted { ($0.element.attentionRank, $0.offset) < ($1.element.attentionRank, $1.offset) }.map(\.element)
                    let problems = all.filter(\.needsAttention).count
                    // İzlemesi kapalı paketler varsayılan olarak kapalı başlar
                    let defaultCollapsed = !pkg.isMonitoring
                    let collapsed = collapse.isCollapsed("sites", pkg.id, default: defaultCollapsed)
                    Section {
                        if pkg.inMaintenance || pkg.quietEnd.map({ $0 > Date() }) == true {
                            MaintenanceBanner(pkg: pkg)
                                .themedRow()
                        }
                        // Paket kapalıyken de sorunlu siteler görünür kalır
                        let list = collapsed ? sorted.filter(\.needsAttention) : sorted
                        Group {
                            ForEach(list) { site in
                                NavigationLink(value: SitesRoute.site(site.id)) { SiteRow(site: site, showBars: false) }
                                    .themedRow()
                                    .swipeActions {
                                        Button(role: .destructive) {
                                            Task { await store.delete(site) }
                                        } label: { Label(L.s("action.delete"), systemImage: "trash") }
                                        if site.isMonitored {
                                            Button {
                                                Task { await store.setMuted(site, !site.isMuted) }
                                            } label: {
                                                Label(site.isMuted ? L.s("mute.off") : L.s("mute.on"), systemImage: site.isMuted ? "bell" : "bell.slash")
                                            }
                                            .tint(Theme.paused)
                                            Button {
                                                Task { await store.update(site, paused: !site.paused) }
                                            } label: {
                                                Label(site.paused ? L.s("action.resume") : L.s("action.pause"),
                                                      systemImage: site.paused ? "play.fill" : "pause.fill")
                                            }
                                            .tint(Theme.warn)
                                        }
                                    }
                            }
                            if all.isEmpty && !collapsed {
                                Button { addTo = AddTarget(packageId: pkg.id) } label: {
                                    Label(L.s("sites.emptyPackage"), systemImage: "plus.circle")
                                        .font(.subheadline)
                                        .foregroundStyle(Theme.accent)
                                }
                                .themedRow()
                            }
                        }
                    } header: {
                        CollapsibleHeader(title: pkg.name, collapsed: collapsed,
                                          toggle: { collapse.toggle("sites", pkg.id, default: defaultCollapsed) },
                                          openPackage: { path.append(.package(pkg.id)) }) {
                            if pkg.members > 1 { HeaderPill(text: "\(pkg.members)", icon: "person.2.fill") }
                            HeaderPill(text: "\(all.count)")
                            if problems > 0 {
                                HeaderPill(text: "\(problems)", icon: "exclamationmark.triangle.fill", color: Theme.warn, bg: Theme.warnBg)
                            }
                            if !pkg.isMonitoring {
                                HeaderPill(text: L.s("package.monitoringOffShort"), icon: "pause.fill", color: Theme.paused, bg: Theme.pausedBg)
                            }
                            if pkg.inMaintenance {
                                HeaderPill(text: L.s("maintenance.short"), icon: "wrench.and.screwdriver.fill", color: Theme.warn, bg: Theme.warnBg)
                            }
                            if pkg.isMuted {
                                HeaderPill(text: "", icon: "bell.slash.fill", color: Theme.text3, bg: Theme.pausedBg)
                            }
                        }
                        .contextMenu {
                            if pkg.isMonitoring {
                                Button {
                                    Task { try? await store.setMaintenance(pkg, !pkg.inMaintenance) }
                                } label: {
                                    Label(pkg.inMaintenance ? L.s("maintenance.end") : L.s("maintenance.start"), systemImage: "wrench.and.screwdriver")
                                }
                            }
                            Button {
                                Task { await store.setPackageMuted(pkg, !pkg.isMuted) }
                            } label: {
                                Label(pkg.isMuted ? L.s("mute.packageOff") : L.s("mute.packageOn"), systemImage: pkg.isMuted ? "bell" : "bell.slash")
                            }
                            Button {
                                Task { try? await store.setMonitoring(pkg, !pkg.isMonitoring) }
                            } label: {
                                Label(pkg.isMonitoring ? L.s("package.monitoringTurnOff") : L.s("package.monitoringTurnOn"),
                                      systemImage: pkg.isMonitoring ? "pause.circle" : "play.circle")
                            }
                            Button { path.append(.package(pkg.id)) } label: { Label(L.s("package.open"), systemImage: "ellipsis.circle") }
                        }
                    }
                }
            }
            .listStyle(.insetGrouped)
            .themedList()
            .navigationTitle(L.s("tab.sites"))
            .navigationDestination(for: SitesRoute.self) { route in
                switch route {
                case .site(let id): SiteDetailView(siteId: id)
                case .package(let id): PackageView(packageId: id)
                }
            }
            .toolbar {
                ToolbarItem(placement: .primaryAction) {
                    Button { addTo = AddTarget(packageId: nil) } label: {
                        Image(systemName: "plus")
                            .font(.headline)
                            .foregroundStyle(.white)
                            .frame(width: 32, height: 32)
                            .background(Theme.accentFill, in: Circle())
                    }
                    .accessibilityLabel(L.s("sites.add"))
                }
            }
            .refreshable { await store.refresh() }
            .sheet(item: $addTo) { t in AddSiteView(packageId: t.packageId) }
            .sheet(isPresented: $joining) { JoinPackageView() }
            .task { if !store.loadedOnce { await store.refresh() } }
            // Erişilemeyen site varken sunucu ona 30 sn'de bir bakıyor: uygulama açıkken sonucu kendiliğinden göster.
            .task(id: store.downSites.map(\.id)) {
                while !Task.isCancelled && !store.downSites.isEmpty {
                    let now = Date().timeIntervalSince1970
                    let wait = (floor(now / 30) + 1) * 30 + 8 - now   // kontrol bitsin diye birkaç sn sonra
                    try? await Task.sleep(nanoseconds: UInt64(wait * 1_000_000_000))
                    if Task.isCancelled { break }
                    await store.refresh()
                }
            }
            .onAppear {
                // Ekran görüntüleri için: -UpSiteAdd
                if ProcessInfo.processInfo.arguments.contains("-UpSiteAdd") { addTo = AddTarget(packageId: nil) }
                if let id = store.openSiteId { path = [.site(id)]; store.openSiteId = nil }
            }
            .onChange(of: store.openSiteId) { id in
                if let id { path = [.site(id)]; store.openSiteId = nil }
            }
        }
    }
}

/// Paket bakımdayken (ya da bakım yeni bittiyse) bölümün başında görünen bant.
struct MaintenanceBanner: View {
    @EnvironmentObject private var store: SiteStore
    let pkg: SitePackage
    @State private var busy = false

    var body: some View {
        HStack(alignment: .center, spacing: 10) {
            Image(systemName: "wrench.and.screwdriver.fill").foregroundStyle(Theme.warn)
            VStack(alignment: .leading, spacing: 2) {
                Text(pkg.inMaintenance ? L.s("maintenance.on") : L.s("maintenance.grace"))
                    .font(.subheadline.weight(.semibold)).foregroundStyle(Theme.text)
                Text(detail).font(.caption).foregroundStyle(Theme.text3)
            }
            Spacer(minLength: 8)
            if pkg.inMaintenance {
                Button(L.s("maintenance.endShort")) {
                    busy = true
                    Task { try? await store.setMaintenance(pkg, false); busy = false }
                }
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Theme.accent)
                .disabled(busy)
                .buttonStyle(.borderless)
            }
        }
        .padding(.vertical, 2)
    }

    private var detail: String {
        if pkg.inMaintenance {
            return pkg.maintenanceStart.map { L.s("maintenance.since", SiteText.span(from: $0)) } ?? L.s("maintenance.onDetail")
        }
        return L.s("maintenance.graceDetail")
    }
}

private struct SummaryCard: View {
    @EnvironmentObject private var store: SiteStore

    var body: some View {
        // "Son kontrol" satırı kaldırıldı: her sitenin sıklığı farklı olduğu için tek bir saat anlamlı değildi
        // (ayrıca grubun yuvarlak köşesi bu satırın ilk harfini üçgen gibi kesiyordu). Sunucu gecikirse
        // listenin üstünde ayrı bir uyarı satırı çıkıyor.
        HStack(spacing: 0) {
            metric("\(store.upCount)", L.s("summary.up"), Theme.up)
            metric("\(store.downSites.count)", L.s("summary.down"), store.downSites.isEmpty ? Theme.text : Theme.down)
        }
        .padding(16)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(Theme.divider))
    }

    private func metric(_ value: String, _ label: String, _ color: Color) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(value).font(.title2.weight(.heavy)).monospacedDigit().foregroundStyle(color)
            Text(label).font(.caption).foregroundStyle(Theme.text3)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }
}

struct SiteRow: View {
    let site: Site
    let showBars: Bool
    var packageName: String? = nil

    var body: some View {
        HStack(alignment: showBars ? .top : .center, spacing: 12) {
            Group {
                if site.isSuspect {
                    // Yanıt vermiyor, kesinti onayı bekleniyor
                    Circle().fill(Theme.warn).frame(width: 12, height: 12).frame(width: 24, height: 24)
                        .accessibilityLabel(L.s("suspect.label"))
                } else {
                    StatusLight(status: site.displayStatus)
                }
            }
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Text(site.name).font(.body.weight(.semibold)).foregroundStyle(Theme.text).lineLimit(1)
                    if site.isMuted {
                        Image(systemName: "bell.slash.fill").font(.caption2).foregroundStyle(Theme.text3)
                            .accessibilityLabel(L.s("mute.label"))
                    }
                    if site.isMonitored, site.abroad?.isDown == true {
                        Image(systemName: "globe").font(.caption2).foregroundStyle(Theme.warn)
                            .accessibilityLabel(L.s("abroad.downShort"))
                    }
                    Spacer(minLength: 8)
                    if showBars {
                        Text(site.codeText).font(.footnote.weight(.bold)).foregroundStyle(Theme.down)
                    }
                }
                Text([packageName, SiteText.meta(site)].compactMap { $0 }.joined(separator: " · "))
                    .font(.footnote)
                    .foregroundStyle(site.displayStatus == .down ? Theme.down : Theme.text3)
                    .lineLimit(2)
                if showBars {
                    UptimeBars(values: site.recentOK).padding(.top, 4)
                }
            }
            if !showBars && site.isMonitored {
                Text(CheckInterval.label(site.intervalMin)).font(.caption).foregroundStyle(Theme.text3)
            }
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .combine)
    }
}

enum SiteText {
    static func relative(_ d: Date) -> String {
        let f = RelativeDateTimeFormatter()
        f.locale = L.locale
        f.unitsStyle = .full
        return f.localizedString(for: d, relativeTo: Date())
    }

    /// "3 gündür", "20 saattir", "15 dakikadır" / "for 3 days" … (en büyük birim)
    static func span(from: Date, to: Date = Date()) -> String {
        let mins = max(1, Int(to.timeIntervalSince(from) / 60))
        if mins >= 1440 { let d = mins / 1440; return d == 1 ? L.s("span.day1") : L.s("span.days", d) }
        if mins >= 60 { let h = mins / 60; return h == 1 ? L.s("span.hour1") : L.s("span.hours", h) }
        return mins == 1 ? L.s("span.minute1") : L.s("span.minutes", mins)
    }

    @MainActor static func meta(_ s: Site) -> String {
        if !s.isMonitored {
            // Sertifika bilgisi varsa onu göster: izlemesi kapalı paketler çoğunlukla sertifika takibi için
            if let r = CertStore.shared.records[s.host], let d = r.daysLeft { return L.s("site.monitoringOffCert", d) }
            return L.s("site.monitoringOff")
        }
        if s.isSuspect, let pkg = SiteStore.shared.package(s.packageId) {
            return L.s("suspect.meta", s.failCount ?? 1, max(1, pkg.retries))
        }
        switch s.displayStatus {
        case .paused: return L.s("site.paused")
        case .unknown: return L.s("site.waiting")
        case .down:
            return s.since.map { L.s("site.downFor", span(from: $0)) } ?? L.s("status.down")
        case .up:
            if let since = s.since { return L.s("site.upFor", span(from: since)) }
            return L.s("site.up")
        }
    }
}

private struct EmptySites: View {
    let add: () -> Void
    let join: () -> Void

    var body: some View {
        VStack(spacing: 14) {
            LogoMark(size: 64)
            Text(L.s("empty.title")).font(.title3.weight(.bold)).foregroundStyle(Theme.text)
            Text(L.s("empty.body")).font(.subheadline).foregroundStyle(Theme.text2).multilineTextAlignment(.center)
            Button(L.s("sites.add"), action: add).buttonStyle(PrimaryButtonStyle()).padding(.top, 4)
            Button(L.s("package.join"), action: join)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Theme.accent)
        }
        .padding(.vertical, 24)
        .frame(maxWidth: .infinity)
    }
}

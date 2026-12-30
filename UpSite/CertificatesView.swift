import SwiftUI

struct CertificatesView: View {
    @EnvironmentObject private var store: SiteStore
    @EnvironmentObject private var certs: CertStore
    @EnvironmentObject private var prefs: Prefs
    @EnvironmentObject private var collapse: CollapseState
    @State private var filter = 0
    @State private var path: [String] = []
    @State private var reportFor: SitePackage?

    /// Paketteki, sertifikası takip edilen benzersiz alan adları
    private func hosts(_ pkg: SitePackage) -> [String] { certs.trackedHosts(store.sites(in: pkg)) }

    private func record(_ host: String) -> CertRecord {
        certs.records[host] ?? CertRecord(host: host, trusted: false, checkedAt: .distantPast)
    }

    private func isExpiring(_ r: CertRecord) -> Bool { (r.daysLeft ?? Int.max) <= prefs.certThresholdDays }

    private func rows(_ pkg: SitePackage) -> [CertRecord] {
        let sorted = hosts(pkg).map(record).sorted { ($0.daysLeft ?? Int.max, $0.host) < ($1.daysLeft ?? Int.max, $1.host) }
        switch filter {
        case 1: return sorted.filter(isExpiring)
        case 2: return sorted.filter(\.recentlyChanged)
        case 3: return sorted.filter { $0.pq == false }
        default: return sorted
        }
    }

    private var expiringSoon: [CertRecord] {
        certs.trackedHosts(store.sites).compactMap { certs.records[$0] }
            .filter(isExpiring)
            .sorted { ($0.daysLeft ?? 0) < ($1.daysLeft ?? 0) }
    }

    var body: some View {
        NavigationStack(path: $path) {
            List {
                Section {
                    Picker("", selection: $filter) {
                        Text(L.s("certs.filter.all")).tag(0)
                        Text(L.s("certs.filter.soon")).tag(1)
                        Text(L.s("certs.filter.changed")).tag(2)
                        Text(L.s("certs.filter.noPQ")).tag(3)
                    }
                    .pickerStyle(.segmented)
                    .listRowInsets(EdgeInsets())
                    .listRowBackground(Color.clear)
                }

                if let first = expiringSoon.first, filter == 0 {
                    Section {
                        HStack(spacing: 10) {
                            Image(systemName: "exclamationmark.triangle").foregroundStyle(Theme.warn)
                            Text(expiringSoon.count == 1
                                 ? L.s("certs.banner.one", first.host, max(0, first.daysLeft ?? 0))
                                 : L.s("certs.banner.many", expiringSoon.count, prefs.certThresholdDays))
                                .font(.subheadline)
                                .foregroundStyle(Theme.warn)
                        }
                        .listRowBackground(Theme.warnBg)
                    }
                }

                let groups = store.packages.map { ($0, rows($0)) }.filter { !$0.1.isEmpty }
                if groups.isEmpty {
                    Section {
                        Text(store.sites.isEmpty ? L.s("certs.empty") : L.s("certs.emptyFilter"))
                            .font(.subheadline).foregroundStyle(Theme.text3).themedRow()
                    }
                }
                ForEach(groups, id: \.0.id) { pkg, list in
                    // Uzun listeler varsayılan olarak kapalı başlar
                    let defaultCollapsed = hosts(pkg).count > 30
                    let collapsed = filter == 0 && collapse.isCollapsed("certs", pkg.id, default: defaultCollapsed)
                    Section {
                        if !collapsed {
                            ForEach(list) { r in
                                NavigationLink(value: r.host) { CertRow(record: r) }
                                    .themedRow()
                            }
                        }
                    } header: {
                        let progress = certs.packageProgress[pkg.id]
                        CollapsibleHeader(title: pkg.name, collapsed: collapsed,
                                          toggle: { collapse.toggle("certs", pkg.id, default: defaultCollapsed) },
                                          refresh: { Task { await certs.checkPackage(pkg.id, hosts: hosts(pkg)) } },
                                          refreshing: progress != nil,
                                          report: { reportFor = pkg }) {
                            if let progress {
                                HeaderPill(text: "\(progress.done)/\(progress.total)", color: Theme.accent)
                            } else {
                                HeaderPill(text: "\(list.count)")
                                let soon = list.filter(isExpiring).count
                                if soon > 0 { HeaderPill(text: "\(soon)", icon: "exclamationmark.triangle.fill", color: Theme.warn, bg: Theme.warnBg) }
                            }
                        }
                    } footer: {
                        if pkg.id == groups.last?.0.id { Text(L.s("certs.footer")) }
                    }
                }
            }
            .listStyle(.insetGrouped)
            .themedList()
            .navigationTitle(L.s("tab.certs"))
            .navigationDestination(for: String.self) { host in CertDetailView(host: host) }
            .toolbar {
                ToolbarItem(placement: .primaryAction) {
                    Button {
                        Task { await certs.checkAll(store.sites) }
                    } label: {
                        if !certs.checking.isEmpty { ProgressView() }
                        else { Label(L.s("certs.refreshAll"), systemImage: "arrow.clockwise").labelStyle(.titleAndIcon) }
                    }
                    .disabled(!certs.checking.isEmpty)
                }
            }
            .refreshable { await certs.checkAll(store.sites) }
            .sheet(item: $reportFor) { pkg in CertReportView(packageId: pkg.id) }
            .onAppear {
                // Ekran görüntüleri için: -UpSiteOpenCert alan.adi
                let args = ProcessInfo.processInfo.arguments
                if path.isEmpty, let i = args.firstIndex(of: "-UpSiteOpenCert"), i + 1 < args.count { path = [args[i + 1]] }
                // Ekran görüntüleri için: -UpSiteReport paketKimliği
                if reportFor == nil, let i = args.firstIndex(of: "-UpSiteReport"), i + 1 < args.count { reportFor = store.package(args[i + 1]) }
            }
        }
    }
}

/// Kuantum dirençli anahtar değişimi rozeti: destekliyorsa yeşil "PQ", desteklemiyorsa üstü çizili gri "PQ".
struct PQBadge: View {
    let pq: Bool?
    var body: some View {
        if let pq {
            Text("PQ")
                .font(.system(size: 10, weight: .heavy, design: .rounded))
                .strikethrough(!pq, color: Theme.text3)
                .foregroundStyle(pq ? Theme.up : Theme.text3)
                .padding(.horizontal, 5).padding(.vertical, 1.5)
                .background(pq ? Theme.upBg : Color.clear, in: Capsule())
                .overlay(Capsule().strokeBorder(pq ? Theme.upBorder : Theme.border))
                .accessibilityLabel(pq ? L.s("pq.supported") : L.s("pq.notSupported"))
        }
    }
}

private struct CertRow: View {
    let record: CertRecord
    @EnvironmentObject private var certs: CertStore
    @EnvironmentObject private var prefs: Prefs

    var body: some View {
        let busy = certs.checking.contains(record.host)
        HStack(spacing: 10) {
            DaysPill(days: record.daysLeft, threshold: prefs.certThresholdDays, failed: record.notAfter == nil)
            VStack(alignment: .leading, spacing: 4) {
                // Adres satırın tüm genişliğini kullanır; gerekirse iki satıra noktalardan bölünür,
                // yine sığmazsa biraz küçülür, en son ortadan kısaltılır.
                Text(HostWrap.breakable(record.host))
                    .font(.body.weight(.semibold)).foregroundStyle(Theme.text)
                    .lineLimit(2).minimumScaleFactor(0.8).truncationMode(.middle)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityLabel(record.host)
                if hasBadges {
                    HStack(spacing: 5) {
                        PQBadge(pq: record.pq)
                        if record.recentlyChanged { badge(L.s("certs.renewed"), fill: Theme.accentFill) }
                        if failed { badge(L.s("certs.badge.error"), fill: Theme.down) }
                        else if untrusted { badge(L.s("certs.untrusted"), fill: Theme.down) }
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Button {
                Task { await certs.check(record.host); certs.scheduleReminders() }
            } label: {
                if busy { ProgressView().controlSize(.small) } else { Image(systemName: "arrow.clockwise").font(.subheadline.weight(.semibold)) }
            }
            .buttonStyle(.borderless)
            .frame(width: 32, height: 44)
            .contentShape(Rectangle())
            .disabled(busy)
            .accessibilityLabel(L.s("certs.refreshOne", record.host))
        }
        .padding(.vertical, 2)
    }

    private var failed: Bool { record.notAfter == nil && record.checkedAt != .distantPast && record.error != nil }
    private var untrusted: Bool { record.notAfter != nil && !record.trusted }
    private var hasBadges: Bool { record.pq != nil || record.recentlyChanged || failed || untrusted }

    private func badge(_ text: String, fill: Color) -> some View {
        Text(text)
            .font(.caption2.weight(.bold)).foregroundStyle(.white)
            .lineLimit(1)
            .padding(.horizontal, 7).padding(.vertical, 2)
            .background(fill, in: Capsule())
    }
}

/// Alan adlarının yalnızca noktalardan satır atlaması için noktalardan sonra sıfır genişlikli boşluk ekler.
enum HostWrap {
    static func breakable(_ host: String) -> String {
        host.replacingOccurrences(of: ".", with: ".\u{200B}")
    }
}

struct DaysPill: View {
    let days: Int?
    let threshold: Int
    let failed: Bool

    var body: some View {
        let (bg, fg): (Color, Color) = {
            guard let d = days else { return (Theme.pausedBg, Theme.paused) }
            if d < 0 { return (Theme.downBg, Theme.down) }
            if d <= threshold { return (Theme.warnBg, Theme.warn) }
            return (Theme.upBg, Theme.up)
        }()
        VStack(spacing: 0) {
            if let d = days {
                Text("\(d)").font(.headline.weight(.heavy)).monospacedDigit()
                Text(L.s("certs.days")).font(.caption2.weight(.semibold))
            } else {
                Image(systemName: failed ? "questionmark" : "ellipsis").font(.headline)
            }
        }
        .foregroundStyle(fg)
        .frame(width: 56, height: 50)
        .background(bg, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(days.map { L.s("certs.daysA11y", $0) } ?? L.s("certs.notChecked"))
    }
}

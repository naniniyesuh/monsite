import SwiftUI

struct SiteDetailView: View {
    let siteId: String
    @EnvironmentObject private var store: SiteStore
    @EnvironmentObject private var certs: CertStore
    @EnvironmentObject private var prefs: Prefs
    @Environment(\.dismiss) private var dismiss
    @State private var monitorError: String?
    @State private var checking = false
    @State private var editing = false
    @State private var confirmDelete = false
    @State private var pickingInterval = false
    @State private var codesText = ""
    @State private var codesError: String?
    @State private var savingCodes = false
    /// "Hayır, gerçek hata" denen kodlar (site + kod), bu telefonda
    @AppStorage("dismissedCodeHints") private var dismissedHints = ""
    @Environment(\.openURL) private var openURL

    var body: some View {
        if let site = store.site(siteId) {
            content(site)
        } else {
            Text(L.s("site.deleted")).foregroundStyle(Theme.text3).frame(maxWidth: .infinity, maxHeight: .infinity).background(Theme.bg)
        }
    }

    private func hintKey(_ site: Site, _ code: Int) -> String { "\(site.id):\(code)" }
    private func hintDismissed(_ site: Site, _ code: Int) -> Bool { dismissedHints.split(separator: "|").contains { $0 == hintKey(site, code) } }
    private func dismissHint(_ site: Site, _ code: Int) {
        var list = dismissedHints.split(separator: "|").map(String.init)
        list.append(hintKey(site, code))
        dismissedHints = list.suffix(200).joined(separator: "|")
    }

    private func codesDirty(_ site: Site) -> Bool {
        codesText.trimmingCharacters(in: .whitespaces) != (site.okCodes ?? "")
    }

    private func saveTyped(_ site: Site) async {
        guard codesDirty(site) else { return }
        switch OkCodes.normalize(codesText) {
        case .failure: codesError = L.s("codes.invalid")
        case .success(let v): await saveCodes(site, v)
        }
    }

    private func saveCodes(_ site: Site, _ codes: String?) async {
        savingCodes = true
        defer { savingCodes = false }
        do {
            try await store.setOkCodes(site, codes)
            codesText = codes ?? ""
            codesError = nil
        } catch {
            codesError = error.localizedDescription
        }
    }

    private func content(_ site: Site) -> some View {
        // Son bilinen geçmiş özeti: ekran yarım bir halden değil, bununla açılır; yenisi gelince sessizce güncellenir.
        let summary = store.histories[site.id]
        return List {
            Section {
                // Adrese dokununca site tarayıcıda açılır (kesintiyi gözle görmek için).
                Button {
                    if let u = URL(string: site.url) { openURL(u) }
                } label: {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(site.name).font(.title.weight(.heavy)).foregroundStyle(Theme.text).multilineTextAlignment(.leading)
                        HStack(spacing: 4) {
                            Text(site.url).lineLimit(1).truncationMode(.middle)
                            Image(systemName: "arrow.up.right.square").font(.footnote.weight(.semibold))
                        }
                        .font(.subheadline)
                        .foregroundStyle(Theme.accent)
                        if store.packages.count > 1, let pkg = store.package(site.packageId) {
                            // Label simgeyle yazı arasında geniş boşluk bırakıyordu
                            HStack(spacing: 5) {
                                Image(systemName: "square.stack.3d.up")
                                Text(pkg.name)
                            }
                            .font(.footnote).foregroundStyle(Theme.text3)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .buttonStyle(.plain)
                .accessibilityHint(L.s("detail.openHint"))
                .listRowBackground(Color.clear)
                .listRowSeparator(.hidden)
                // Üstte biraz boşluk: grubun yuvarlak köşesi başlığın ilk harfini kesmesin.
                .listRowInsets(EdgeInsets(top: 6, leading: 4, bottom: 8, trailing: 4))

                StatusHero(site: site)
                    .listRowInsets(EdgeInsets())
                    .listRowBackground(Color.clear)
                    .listRowSeparator(.hidden)

                if site.isMonitored, store.turkeyProbe, let pkg = store.package(site.packageId) {
                    VantageCard(site: site, pkg: pkg, probe: store.probe, offline: store.probeOffline, probeSeen: store.probe?.seen, summary: summary)
                        .listRowInsets(EdgeInsets(top: 8, leading: 0, bottom: 0, trailing: 0))
                        .listRowBackground(Color.clear)
                        .listRowSeparator(.hidden)
                }
                if let pkg = store.package(site.packageId), site.isMonitored, pkg.inMaintenance || pkg.quietEnd.map({ $0 > Date() }) == true {
                    MaintenanceBanner(pkg: pkg)
                        .padding(12)
                        .background(Theme.warnBg, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Theme.warnBorder))
                        .listRowInsets(EdgeInsets(top: 8, leading: 0, bottom: 0, trailing: 0))
                        .listRowBackground(Color.clear)
                        .listRowSeparator(.hidden)
                }

                HStack(spacing: 8) {
                    Button { pickingInterval = true } label: {
                        fact(CheckInterval.label(site.intervalMin), L.s("detail.interval"), editable: true)
                    }
                    .buttonStyle(.plain)
                    .accessibilityHint(L.s("detail.intervalHint"))
                    fact(site.lastCheck.map { $0.formatted(Date.FormatStyle(date: .omitted, time: .shortened, locale: L.locale)) } ?? "—", L.s("detail.last"))
                    fact(site.nextCheck.map {
                        // Kesintide 30 sn'de bir bakıldığı için saniye de gösterilir (yoksa "Son kontrol"le aynı dakika görünür).
                        $0.formatted(Date.FormatStyle(date: .omitted, time: site.displayStatus == .down ? .standard : .shortened, locale: L.locale))
                    } ?? "—", L.s("detail.next"))
                }
                .listRowInsets(EdgeInsets(top: 12, leading: 0, bottom: 0, trailing: 0))
                .listRowBackground(Color.clear)
                .listRowSeparator(.hidden)

                // Türkiye kontrol noktası varken IP'ler her kontrol noktasının satırında gösterilir
                if !(site.isMonitored && store.turkeyProbe), let ips = site.ips, !ips.isEmpty {
                    ResolvedIPCard(ips: ips, shares: summary?.ipShares ?? [])
                        .listRowInsets(EdgeInsets(top: 8, leading: 0, bottom: 0, trailing: 0))
                        .listRowBackground(Color.clear)
                        .listRowSeparator(.hidden)
                }
            }

            if let code = site.suggestibleCode, !hintDismissed(site, code) {
                Section {
                    CodeHintCard(code: code,
                                 accept: { Task { await saveCodes(site, OkCodes.adding(code, to: site.okCodes)) } },
                                 dismiss: { dismissHint(site, code) })
                        .themedRow()
                }
            }

            Section {
                VStack(alignment: .leading, spacing: 12) {
                    HStack(alignment: .firstTextBaseline) {
                        Text(summary?.uptimePercent.map { L.percent($0) } ?? "—")
                            .font(.title2.weight(.heavy)).foregroundStyle(Theme.text)
                        Spacer()
                        // Yer hep ayrılı: veri gelince satır kaymasın.
                        Text(summary.map { L.s("detail.checks", $0.total, $0.failed) } ?? " ")
                            .font(.footnote).foregroundStyle(Theme.text3)
                    }
                    // Geçmiş hiç yüklenmediyse çubuklar boş (gri) başlar. Son 24 sonuç burada kullanılmaz:
                    // 48 çubuğun yalnızca sağ yarısını doldurup sonra tamamı dolmuş gibi görünüyordu.
                    UptimeBars(values: summary?.bars ?? [], height: 28, count: SiteHistorySummary.barCount)
                        .animation(.easeOut(duration: 0.25), value: summary?.bars)
                    HStack {
                        Text(L.s("detail.7daysAgo"))
                        Spacer()
                        Text(L.s("detail.now"))
                    }
                    .font(.caption).foregroundStyle(Theme.text3)
                }
                .padding(.vertical, 6)
                .themedRow()
            } header: {
                SectionLabel(text: L.s("detail.last7"))
            }

            if let events = summary?.events, !events.isEmpty {
                Section {
                    // Olaylar uzun olabilir: 6'dan fazlaysa sabit yükseklikte kendi içinde kaydırılır
                    Group {
                        if events.count > 6 {
                            ScrollView { eventList(events) }
                                .frame(height: 300)
                                .scrollIndicators(.visible)
                        } else {
                            eventList(events)
                        }
                    }
                    .themedRow()
                } header: {
                    HStack {
                        SectionLabel(text: L.s("detail.events"))
                        Spacer()
                        if events.count > 6 { Text("\(events.count)").font(.caption).foregroundStyle(Theme.text3) }
                    }
                }
            }

            if !site.isMonitored, let pkg = store.package(site.packageId) {
                Section {
                    HStack(alignment: .top, spacing: 10) {
                        Image(systemName: "pause.circle.fill").foregroundStyle(Theme.paused).font(.title3)
                        Text(L.s("detail.monitoringOff", pkg.name)).font(.subheadline).foregroundStyle(Theme.text2)
                    }
                    .themedRow()
                    Button(L.s("package.monitoringTurnOn")) {
                        Task {
                            do { try await store.setMonitoring(pkg, true) } catch { monitorError = error.localizedDescription }
                        }
                    }
                    .themedRow()
                } footer: {
                    if let monitorError { Text(monitorError).foregroundStyle(Theme.down) }
                }
            }

            if site.isHTTPS {
                Section {
                    NavigationLink { CertDetailView(host: site.host) } label: {
                        HStack(spacing: 8) {
                            Image(systemName: "lock.fill").foregroundStyle(Theme.text3)
                            Text(L.s("detail.certificate")).foregroundStyle(Theme.text)
                            Spacer()
                            if let r = certs.records[site.host] {
                                PQBadge(pq: r.pq)
                                if let d = r.daysLeft {
                                    Text(L.s("certs.daysA11y", d)).font(.subheadline)
                                        .foregroundStyle(d <= prefs.certThresholdDays ? Theme.warn : Theme.text3)
                                }
                            }
                        }
                    }
                    .themedRow()
                }
            }

            Section {
                // Herkes için sessize alınmışsa telefondaki anahtar açık ve değiştirilemez görünür.
                Toggle(isOn: Binding(get: { site.isSilenced }, set: { v in Task { await store.setMuted(site, v) } })) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(L.s("mute.siteTitle"))
                        Text(site.isMutedAll ? L.s("mute.allLockedHint") : L.s("mute.siteHint")).font(.footnote).foregroundStyle(Theme.text3)
                    }
                }
                .tint(Theme.accent)
                .disabled(site.isMutedAll)
                .themedRow()
                Toggle(isOn: Binding(get: { site.isMutedAll }, set: { v in Task { await store.setMutedAll(site, v) } })) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(L.s("mute.allTitle"))
                        Text(L.s("mute.allHint")).font(.footnote).foregroundStyle(Theme.text3)
                    }
                }
                .tint(Theme.accent)
                .themedRow()
                if !site.isSilenced {
                    Toggle(L.s("notify.down"), isOn: Binding(get: { site.notifyDown }, set: { v in Task { await store.update(site, notifyDown: v) } }))
                        .themedRow()
                    Toggle(L.s("notify.up"), isOn: Binding(get: { site.notifyUp }, set: { v in Task { await store.update(site, notifyUp: v) } }))
                        .themedRow()
                }
            } header: {
                SectionLabel(text: L.s("detail.notifications"))
            } footer: {
                if store.package(site.packageId)?.isMuted == true { Text(L.s("mute.packageMutedNote")) }
            }
            .tint(Theme.barUp)

            if site.isMonitored {
                Section {
                    HStack(spacing: 10) {
                        TextField(OkCodes.defaultText, text: $codesText)
                            .keyboardType(.numbersAndPunctuation)
                            .autocorrectionDisabled()
                            .textInputAutocapitalization(.never)
                            .submitLabel(.done)
                            .onSubmit { Task { await saveTyped(site) } }
                            .onChange(of: codesText) { _ in codesError = nil }
                            .accessibilityLabel(L.s("codes.title"))
                        if savingCodes {
                            ProgressView()
                        } else if codesDirty(site) {
                            Button(L.s("codes.save")) { Task { await saveTyped(site) } }
                                .buttonStyle(.borderless).font(.subheadline.weight(.semibold))
                        }
                    }
                    .themedRow()
                    if site.okCodes != nil {
                        Button(L.s("codes.reset")) { Task { await saveCodes(site, nil) } }
                            .font(.subheadline)
                            .themedRow()
                    }
                } header: {
                    SectionLabel(text: L.s("codes.title"))
                } footer: {
                    VStack(alignment: .leading, spacing: 4) {
                        if let codesError { Text(codesError).foregroundStyle(Theme.down) }
                        Text(L.s("codes.footer"))
                    }
                }
                .onAppear { codesText = site.okCodes ?? "" }
                .onChange(of: site.okCodes) { v in codesText = v ?? "" }
            }

            Section {
                if site.isMonitored {
                Button {
                    checking = true
                    Task {
                        await store.checkNow(site)
                        await store.loadHistory(site)
                        checking = false
                    }
                } label: {
                    HStack {
                        if checking { ProgressView().tint(.white) }
                        Text(checking ? (store.turkeyProbe ? L.s("detail.checkingTR") : L.s("detail.checking")) : L.s("detail.checkNow"))
                    }
                }
                .buttonStyle(PrimaryButtonStyle())
                .disabled(checking || site.paused)
                .listRowInsets(EdgeInsets())
                .listRowBackground(Color.clear)

                Button(site.paused ? L.s("detail.resume") : L.s("detail.pause")) {
                    Task { await store.update(site, paused: !site.paused) }
                }
                .frame(maxWidth: .infinity)
                .foregroundStyle(site.paused ? Theme.accent : Theme.warn)
                .listRowBackground(Color.clear)
                }

                Button(L.s("detail.delete"), role: .destructive) { confirmDelete = true }
                    .frame(maxWidth: .infinity)
                    .foregroundStyle(Theme.down)
                    .listRowBackground(Color.clear)
            }
        }
        .listStyle(.insetGrouped)
        .themedList()
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button(L.s("action.edit")) { editing = true }
            }
        }
        .sheet(isPresented: $editing) { EditSiteView(site: site) }
        .sheet(isPresented: $pickingInterval) { IntervalSheet(site: site) }
        .confirmationDialog(L.s("detail.deleteConfirm", site.name), isPresented: $confirmDelete, titleVisibility: .visible) {
            Button(L.s("action.delete"), role: .destructive) {
                Task { await store.delete(site); dismiss() }
            }
            Button(L.s("action.cancel"), role: .cancel) {}
        }
        .task(id: site.id) { await store.loadHistory(site) }
        // Durum ya da son kontrol değişince (ör. kesintideki otomatik yenileme) olaylar ve çubuklar da tazelensin.
        .onChange(of: "\(site.status)|\(site.lastCheckAt ?? 0)") { _ in
            if !checking { Task { await store.loadHistory(site) } }
        }
        .refreshable {
            await store.refresh()
            await store.loadHistory(site)
        }
    }

    private func fact(_ value: String, _ label: String, editable: Bool = false) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 4) {
                Text(value).font(.headline).foregroundStyle(Theme.text).lineLimit(1).minimumScaleFactor(0.7)
                if editable { Image(systemName: "chevron.up.chevron.down").font(.caption2.weight(.bold)).foregroundStyle(Theme.accent) }
            }
            Text(label).font(.caption).foregroundStyle(Theme.text3)
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Theme.divider))
        .accessibilityElement(children: .combine)
    }

    private func eventList(_ events: [SiteHistory.Event]) -> some View {
        LazyVStack(alignment: .leading, spacing: 14) {
            ForEach(events, id: \.self) { e in
                HStack(alignment: .top, spacing: 12) {
                    Circle().fill(e.kind == "down" ? Theme.down : Theme.up).frame(width: 10, height: 10).padding(.top, 5)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(eventTitle(e)).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.text)
                        Text(e.date.formatted(Date.FormatStyle(date: .abbreviated, time: .shortened, locale: L.locale))).font(.footnote).foregroundStyle(Theme.text3)
                    }
                    Spacer(minLength: 0)
                }
                .accessibilityElement(children: .combine)
            }
        }
        .padding(.vertical, 8)
    }

    private func eventTitle(_ e: SiteHistory.Event) -> String {
        if e.kind == "up" { return L.s("event.up") }
        if let c = e.code { return L.s("event.downCode", c) }
        return L.s("event.down") + " · " + L.s("error.kind.\(e.error ?? "connect")")
    }
}

/// Türkiye kontrol noktası varken: ana durum Türkiye'den, yurt dışından erişim bilgi olarak.
private struct VantageCard: View {
    let site: Site
    let pkg: SitePackage
    let probe: SiteState.Probe?
    let offline: Bool
    let probeSeen: Date?
    let summary: SiteHistorySummary?

    private var fromTurkey: Bool { site.checkedFrom == "tr" }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if fromTurkey {
                row(flag: "🇹🇷", title: Vantage.turkeyName(probe), value: turkeyText, color: turkeyColor,
                    note: offline ? probeSeen.map { L.s("probe.offlineSince", SiteText.relative($0)) } ?? L.s("probe.offline")
                        : (pkg.notifiesTurkey ? nil : L.s("vantage.notifyOff")),
                    ips: site.ips, shares: summary?.ipShares ?? [])
            } else {
                row(flag: "🌍", title: Vantage.globalName(probe), value: turkeyText, color: turkeyColor,
                    note: pkg.notifiesGlobal ? nil : L.s("vantage.notifyOff"),
                    ips: site.ips, shares: summary?.ipShares ?? [])
            }
            if fromTurkey, pkg.usesGlobal {
                Divider().overlay(Theme.divider)
                row(flag: "🌍", title: Vantage.globalName(probe), value: abroadText, color: abroadColor, note: abroadNote,
                    ips: site.abroad?.ips, shares: summary?.abroadIpShares ?? [])
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Theme.divider))
        .accessibilityElement(children: .combine)
    }

    private func row(flag: String, title: String, value: String, color: Color, note: String?,
                     ips: [String]?, shares: [(ip: String, percent: Double)]) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(flag).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                HStack {
                    Text(title).font(.subheadline).foregroundStyle(Theme.text2)
                    Spacer(minLength: 8)
                    Text(value).font(.subheadline.weight(.semibold)).foregroundStyle(color)
                }
                if let note { Text(note).font(.caption).foregroundStyle(Theme.text3) }
                // Bu kontrol noktasında çözülen IP'ler; birden fazla IP döndüyse son 7 günün dağılımı
                if !shares.isEmpty {
                    Text(shares.map { "\($0.ip) \(L.percent($0.percent.rounded()))" }.joined(separator: " · "))
                        .font(.caption.monospacedDigit()).foregroundStyle(Theme.text2)
                        .textSelection(.enabled)
                        .fixedSize(horizontal: false, vertical: true)
                } else if let ips, !ips.isEmpty {
                    Text(ips.joined(separator: ", "))
                        .font(.caption.monospaced()).foregroundStyle(Theme.text2)
                        .textSelection(.enabled)
                        .lineLimit(2)
                }
            }
        }
    }

    private var turkeyText: String {
        switch site.displayStatus {
        case .up: return L.s("status.up")
        case .down: return L.s("status.down")
        default: return L.s("status.unknown")
        }
    }
    private var turkeyColor: Color { site.displayStatus == .up ? Theme.up : site.displayStatus == .down ? Theme.down : Theme.text3 }

    private var abroadText: String {
        guard let a = site.abroad else { return "—" }
        switch a.status {
        case "up": return L.s("status.up")
        case "down": return L.s("status.down")
        default: return L.s("abroad.notYet")
        }
    }
    private var abroadColor: Color {
        guard let a = site.abroad else { return Theme.text3 }
        return a.status == "up" ? Theme.up : a.status == "down" ? Theme.warn : Theme.text3
    }
    private var abroadNote: String? {
        guard let a = site.abroad else { return nil }
        var parts: [String] = []
        if a.isDown {
            if let c = a.code { parts.append("HTTP \(c)") } else if let e = a.error { parts.append(L.s("error.kind.\(e)")) }
            if let since = a.sinceDate { parts.append(L.s("site.downFor", SiteText.span(from: since))) }
        }
        if let at = a.checkedAt { parts.append(L.s("abroad.checked", SiteText.relative(at))) }
        if !pkg.notifiesGlobal { parts.append(L.s("vantage.notifyOffShort")) }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }
}

/// Son kontrolde alan adının çözüldüğü IP'ler ve (birden fazla IP döndüyse) son 7 gündeki dağılımı.
private struct ResolvedIPCard: View {
    let ips: [String]
    let shares: [(ip: String, percent: Double)]

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            VStack(alignment: .leading, spacing: 2) {
                Text(ips.joined(separator: ", "))
                    .font(.system(.headline, design: .monospaced))
                    .foregroundStyle(Theme.text)
                    .lineLimit(2)
                    .minimumScaleFactor(0.7)
                    .textSelection(.enabled)
                Text(L.s("detail.ip")).font(.caption).foregroundStyle(Theme.text3)
            }
            if !shares.isEmpty {
                Text(L.s("detail.ipShare", shares.map { "\($0.ip) \(L.percent($0.percent.rounded()))" }.joined(separator: " · ")))
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(Theme.text2)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Theme.divider))
        .accessibilityElement(children: .combine)
    }
}

private struct StatusHero: View {
    let site: Site

    var body: some View {
        let st = site.displayStatus
        HStack(spacing: 14) {
            StatusBadge(status: st, size: 52)
            VStack(alignment: .leading, spacing: 2) {
                Text(title(st)).font(.title3.weight(.bold)).foregroundStyle(color(st))
                Text(subtitle).font(.subheadline).foregroundStyle(Theme.text2)
            }
            Spacer(minLength: 0)
        }
        .padding(18)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(border(st)))
        .accessibilityElement(children: .combine)
    }

    private var subtitle: String {
        var parts: [String] = []
        if let c = site.lastCode, c > 0 { parts.append("HTTP \(c)") }
        else if site.displayStatus == .down, let e = site.lastError { parts.append(L.s("error.kind.\(e)")) }
        parts.append(SiteText.meta(site))
        return parts.joined(separator: " · ")
    }

    private func title(_ s: SiteStatus) -> String {
        switch s {
        case .up: return L.s("status.up")
        case .down: return L.s("status.down")
        case .paused: return L.s("status.paused")
        case .unknown: return L.s("status.unknown")
        }
    }

    private func color(_ s: SiteStatus) -> Color {
        switch s {
        case .up: return Theme.up
        case .down: return Theme.down
        default: return Theme.text2
        }
    }

    private func border(_ s: SiteStatus) -> Color {
        switch s {
        case .up: return Theme.upBorder
        case .down: return Theme.downBorder
        default: return Theme.divider
        }
    }
}

/// Site ayrıntısında "Sıklık" kutusuna dokununca açılan kısa seçim.
struct IntervalSheet: View {
    let site: Site
    @EnvironmentObject private var store: SiteStore
    @Environment(\.dismiss) private var dismiss
    @State private var interval = CheckInterval.defaultValue

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    IntervalPicker(selection: $interval).themedRow()
                } footer: {
                    if store.package(site.packageId)?.members ?? 1 > 1 { Text(L.s("detail.intervalShared")) }
                }
            }
            .themedList()
            .navigationTitle(L.s("add.interval"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(L.s("action.cancel")) { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(L.s("action.save")) {
                        Task {
                            if interval != site.intervalMin { await store.update(site, interval: interval) }
                            dismiss()
                        }
                    }
                    .fontWeight(.bold)
                }
            }
            .onAppear { interval = CheckInterval.clamp(site.intervalMin) }
        }
        .presentationDetents([.medium])
    }
}


/// Akıllı öneri: site 2xx dışı bir kod döndürüyor; bir servisse ve bu kod normal davranışıysa tek dokunuşla başarılı sayılır.
private struct CodeHintCard: View {
    let code: Int
    let accept: () -> Void
    let dismiss: () -> Void

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: "info.circle.fill").font(.title3).foregroundStyle(Theme.warn)
            VStack(alignment: .leading, spacing: 8) {
                Text(L.s("codes.hintTitle", code)).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.text)
                Text(L.s("codes.hintBody", code)).font(.footnote).foregroundStyle(Theme.text2)
                HStack(spacing: 14) {
                    Button(L.s("codes.hintAccept", code), action: accept)
                        .buttonStyle(.borderedProminent).tint(Theme.accentFill).font(.footnote.weight(.semibold))
                    Button(L.s("codes.hintDismiss"), action: dismiss)
                        .buttonStyle(.borderless).font(.footnote).foregroundStyle(Theme.text3)
                }
            }
        }
        .padding(.vertical, 4)
    }
}

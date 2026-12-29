import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// Paket sayfası: anahtar, üyeler, ortak ayarlar ve ayrılma.
struct PackageView: View {
    let packageId: String
    @EnvironmentObject private var store: SiteStore
    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var copied = false
    @State private var confirm: Confirm?
    @State private var errorText: String?
    @State private var pickingFile = false
    @State private var importing: ImportItem?
    @State private var monitorError: String?
    @State private var showingFormat = false

    enum Confirm: Identifiable { case rotate, leave, delete; var id: Self { self } }

    var body: some View {
        if let pkg = store.package(packageId) {
            content(pkg)
        } else {
            Text(L.s("package.gone")).foregroundStyle(Theme.text3).frame(maxWidth: .infinity, maxHeight: .infinity).background(Theme.bg)
        }
    }

    private func content(_ pkg: SitePackage) -> some View {
        List {
            Section {
                TextField(L.s("package.name"), text: $name)
                    .font(.title3.weight(.bold))
                    .submitLabel(.done)
                    .onSubmit { save(pkg) }
                    .themedRow()
                HStack {
                    Label(L.s("package.membersShort", pkg.members), systemImage: "person.2.fill")
                    Spacer()
                    Label(L.s("package.sitesShort", store.sites(in: pkg).count), systemImage: "globe")
                }
                .font(.subheadline)
                .foregroundStyle(Theme.text2)
                .themedRow()
            } header: { SectionLabel(text: L.s("package.title")) }

            Section {
                Toggle(isOn: Binding(get: { pkg.isMonitoring }, set: { on in
                    Task {
                        do { try await store.setMonitoring(pkg, on); monitorError = nil } catch { monitorError = error.localizedDescription }
                    }
                })) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(L.s("package.monitoring"))
                        Text(pkg.isMonitoring ? L.s("package.monitoringOnHint") : L.s("package.monitoringOffHint"))
                            .font(.footnote).foregroundStyle(Theme.text3)
                    }
                }
                .tint(Theme.barUp)
                .themedRow()
                Button { pickingFile = true } label: {
                    Label(L.s("import.fromFile"), systemImage: "doc.text")
                }
                .themedRow()
                Button { showingFormat = true } label: {
                    Label(L.s("import.formatTitle"), systemImage: "questionmark.circle")
                }
                .themedRow()
            } header: {
                SectionLabel(text: L.s("package.sitesSection"))
            } footer: {
                VStack(alignment: .leading, spacing: 6) {
                    if let monitorError { Text(monitorError).foregroundStyle(Theme.down) }
                    Text(L.s("import.footer"))
                }
            }

            if pkg.isMonitoring && store.turkeyProbe {
                VantageSection(pkg: pkg, error: $monitorError)
            }

            Section {
                if pkg.isMonitoring {
                    Toggle(isOn: Binding(get: { pkg.inMaintenance }, set: { on in
                        Task {
                            do { try await store.setMaintenance(pkg, on); monitorError = nil } catch { monitorError = error.localizedDescription }
                        }
                    })) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(L.s("maintenance.title"))
                            Text(pkg.inMaintenance ? L.s("maintenance.onHint") : L.s("maintenance.offHint"))
                                .font(.footnote).foregroundStyle(Theme.text3)
                        }
                    }
                    .tint(Theme.warn)
                    .themedRow()
                }
                Toggle(isOn: Binding(get: { pkg.isMuted }, set: { on in Task { await store.setPackageMuted(pkg, on) } })) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(L.s("mute.packageTitle"))
                        Text(L.s("mute.packageHint")).font(.footnote).foregroundStyle(Theme.text3)
                    }
                }
                .tint(Theme.accent)
                .themedRow()
            } header: {
                SectionLabel(text: L.s("notifications.section"))
            } footer: {
                Text(pkg.isMonitoring ? L.s("maintenance.footer") : L.s("mute.packageFooter"))
            }

            Section {
                VStack(alignment: .leading, spacing: 10) {
                    Text(pkg.prettyKey)
                        .font(.system(.title2, design: .monospaced).weight(.bold))
                        .foregroundStyle(Theme.text)
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .center)
                        .padding(.vertical, 8)
                    HStack(spacing: 10) {
                        Button {
                            UIPasteboard.general.string = pkg.prettyKey
                            copied = true
                        } label: {
                            Label(copied ? L.s("package.copied") : L.s("package.copy"), systemImage: copied ? "checkmark" : "doc.on.doc")
                                .frame(maxWidth: .infinity)
                        }
                        .buttonStyle(.bordered)
                        ShareLink(item: L.s("package.shareText", pkg.name, RootRouter.inviteURL(pkg.key).absoluteString)) {
                            Label(L.s("package.share"), systemImage: "square.and.arrow.up").frame(maxWidth: .infinity)
                        }
                        .buttonStyle(.bordered)
                    }
                    .tint(Theme.accent)
                }
                .themedRow()
            } header: {
                SectionLabel(text: L.s("package.key"))
            } footer: {
                Text(L.s("package.keyFooter"))
            }

            Section {
                Stepper(value: Binding(get: { max(1, pkg.retries) }, set: { v in Task { await store.updatePackage(pkg, retries: v) } }), in: 1...10) {
                    HStack {
                        Text(L.s("falseAlarm.retries"))
                        Spacer()
                        Text(L.s("falseAlarm.retriesValue", max(1, pkg.retries), ConfirmTime.text(max(1, pkg.retries))))
                            .foregroundStyle(Theme.text3).monospacedDigit()
                    }
                }
                .themedRow()
                Picker(L.s("falseAlarm.timeout"), selection: Binding(get: { pkg.timeoutS }, set: { v in Task { await store.updatePackage(pkg, timeoutS: v) } })) {
                    ForEach([5, 10, 15, 20, 30], id: \.self) { Text(L.s("falseAlarm.seconds", $0)).tag($0) }
                }
                .themedRow()
            } header: {
                SectionLabel(text: L.s("set.falseAlarm"))
            } footer: {
                Text(L.s("falseAlarm.footer") + (pkg.members > 1 ? " " + L.s("package.sharedSetting") : ""))
            }

            Section {
                if pkg.isOwner && pkg.members > 1 {
                    Button(L.s("package.rotate")) { confirm = .rotate }.foregroundStyle(Theme.accent)
                }
                Button(L.s("package.leave")) { confirm = .leave }.foregroundStyle(Theme.warn)
                if pkg.isOwner && pkg.members > 1 {
                    Button(L.s("package.delete")) { confirm = .delete }.foregroundStyle(Theme.down)
                }
            } footer: {
                if let errorText { Text(errorText).foregroundStyle(Theme.down) }
            }
            .themedRows()
        }
        .listStyle(.insetGrouped)
        .themedList()
        .fileImporter(isPresented: $pickingFile, allowedContentTypes: DomainFile.types) { result in
            if case .success(let url) = result, let text = DomainFile.read(url) {
                importing = ImportItem(parsed: DomainList.parse(text))
            } else if case .success = result {
                errorText = L.s("import.unreadable")
            }
        }
        .sheet(item: $importing) { item in
            ImportSitesView(packageId: pkg.id, parsed: item.parsed)
        }
        .sheet(isPresented: $showingFormat) { ImportFormatView() }
        .navigationTitle(pkg.name)
        .navigationBarTitleDisplayMode(.inline)
        .onAppear { name = pkg.name }
        .onDisappear { save(pkg) }
        .confirmationDialog(confirmTitle(pkg), isPresented: Binding(get: { confirm != nil }, set: { if !$0 { confirm = nil } }), titleVisibility: .visible) {
            switch confirm {
            case .rotate:
                Button(L.s("package.rotate")) { run { try await store.rotateKey(pkg) } }
            case .leave:
                Button(L.s("package.leave"), role: .destructive) { run { try await store.leave(pkg, delete: false); dismiss() } }
            case .delete:
                Button(L.s("package.delete"), role: .destructive) { run { try await store.leave(pkg, delete: true); dismiss() } }
            case .none:
                EmptyView()
            }
            Button(L.s("action.cancel"), role: .cancel) {}
        }
    }

    private func confirmTitle(_ pkg: SitePackage) -> String {
        switch confirm {
        case .rotate: return L.s("package.rotateConfirm")
        case .leave: return pkg.members > 1 ? L.s("package.leaveConfirm", pkg.name) : L.s("package.leaveLastConfirm", pkg.name)
        case .delete: return L.s("package.deleteConfirm", pkg.name, pkg.members)
        case .none: return ""
        }
    }

    private func save(_ pkg: SitePackage) {
        let n = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !n.isEmpty, n != pkg.name else { return }
        Task { await store.updatePackage(pkg, name: n) }
    }

    private func run(_ op: @escaping () async throws -> Void) {
        Task {
            do { try await op(); errorText = nil } catch { errorText = error.localizedDescription }
        }
    }
}

/// Yeni paket oluşturma
struct CreatePackageView: View {
    @EnvironmentObject private var store: SiteStore
    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var monitoring = true
    @State private var parsed: DomainList.Parsed?
    @State private var pickingFile = false
    @State private var saving = false
    @State private var error: String?
    @FocusState private var focused: Bool
    var onCreated: (SitePackage) -> Void = { _ in }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField(L.s("package.namePlaceholder"), text: $name)
                        .focused($focused)
                        .submitLabel(.done)
                        .onSubmit(create)
                        .themedRow()
                } header: {
                    SectionLabel(text: L.s("package.name"))
                } footer: {
                    VStack(alignment: .leading, spacing: 6) {
                        if let error { Text(error).foregroundStyle(Theme.down) }
                        Text(L.s("package.createFooter"))
                    }
                }

                Section {
                    Button { pickingFile = true } label: {
                        HStack {
                            Label(parsed == nil ? L.s("import.fromFile") : L.s("import.chosen", parsed?.hosts.count ?? 0), systemImage: "doc.text")
                            Spacer()
                            if parsed != nil { Image(systemName: "checkmark.circle.fill").foregroundStyle(Theme.up) }
                        }
                    }
                    .themedRow()
                    Toggle(isOn: $monitoring) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(L.s("package.monitoring"))
                            Text(monitoring ? L.s("package.monitoringOnHint") : L.s("package.monitoringOffHint"))
                                .font(.footnote).foregroundStyle(Theme.text3)
                        }
                    }
                    .tint(Theme.barUp)
                    .disabled(tooMany)
                    .themedRow()
                } header: {
                    SectionLabel(text: L.s("package.sitesSection"))
                } footer: {
                    Text(tooMany ? L.s("import.tooManyCreate", parsed?.hosts.count ?? 0) : L.s("import.footer"))
                }
            }
            .themedList()
            .fileImporter(isPresented: $pickingFile, allowedContentTypes: DomainFile.types) { result in
                guard case .success(let url) = result else { return }
                if let text = DomainFile.read(url) {
                    let p = DomainList.parse(text)
                    parsed = p
                    if p.hosts.count > 50 { monitoring = false }
                } else {
                    error = L.s("import.unreadable")
                }
            }
            .navigationTitle(L.s("package.create"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(L.s("action.cancel")) { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    if saving { ProgressView() } else {
                        Button(L.s("package.createButton"), action: create)
                            .fontWeight(.bold)
                            .disabled(name.trimmingCharacters(in: .whitespaces).isEmpty)
                    }
                }
            }
            .onAppear { focused = true }
        }
    }

    private var tooMany: Bool { (parsed?.hosts.count ?? 0) > 50 }

    private func create() {
        let n = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !n.isEmpty, !saving else { return }
        saving = true
        Task {
            do {
                let p = try await store.createPackage(name: n, monitoring: monitoring && !tooMany)
                if let hosts = parsed?.hosts, !hosts.isEmpty {
                    _ = try await store.importDomains(p, hosts, interval: 60)
                }
                dismiss()
                onCreated(p)
            } catch {
                self.error = error.localizedDescription
            }
            saving = false
        }
    }
}

/// Anahtarla pakete katılma
struct JoinPackageView: View {
    /// Davet bağlantısından gelen anahtar; doldurulur, "Katıl" kullanıcıya bırakılır.
    var initialKey: String? = nil
    @EnvironmentObject private var store: SiteStore
    @Environment(\.dismiss) private var dismiss
    @State private var key = ""
    @State private var joining = false
    @State private var error: String?
    @FocusState private var focused: Bool

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("XXXX-XXXX-XXXX", text: Binding(get: { key }, set: { key = SitePackage.pretty($0) }))
                        .font(.system(.title3, design: .monospaced).weight(.semibold))
                        .textInputAutocapitalization(.characters)
                        .autocorrectionDisabled()
                        .focused($focused)
                        .submitLabel(.join)
                        .onSubmit(join)
                        .themedRow()
                } header: {
                    SectionLabel(text: L.s("package.key"))
                } footer: {
                    VStack(alignment: .leading, spacing: 6) {
                        if let error { Text(error).foregroundStyle(Theme.down) }
                        Text(initialKey != nil ? L.s("package.inviteFooter") : L.s("package.joinFooter"))
                    }
                }
            }
            .themedList()
            .navigationTitle(L.s("package.join"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(L.s("action.cancel")) { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    if joining { ProgressView() } else {
                        Button(L.s("package.joinButton"), action: join)
                            .fontWeight(.bold)
                            .disabled(key.filter { $0.isLetter || $0.isNumber }.count < 8)
                    }
                }
            }
            .onAppear {
                if let initialKey, key.isEmpty { key = SitePackage.pretty(initialKey) } else { focused = true }
            }
        }
    }

    private func join() {
        guard !joining else { return }
        joining = true
        Task {
            do {
                _ = try await store.joinPackage(key: key)
                await store.requestNotificationPermissionIfNeeded()
                dismiss()
            } catch {
                self.error = error.localizedDescription
            }
            joining = false
        }
    }
}

// MARK: - Yönetici

/// Yalnızca yönetici cihazında görünür: paketler, siteleri ve haber akışı.
struct AdminView: View {
    @EnvironmentObject private var store: SiteStore
    @State private var data: AdminState?
    @State private var error: String?

    var body: some View {
        List {
            if let data {
                Section {
                    HStack(spacing: 0) {
                        metric("\(data.totals.packages)", L.s("admin.packages"), limit: data.limits.packages)
                        metric("\(data.totals.sites)", L.s("admin.sites"))
                        metric("\(data.totals.devices)", L.s("admin.devices"))
                    }
                    .listRowBackground(Theme.surface)
                } footer: {
                    Text(L.s("admin.limits", data.limits.sitesPerPackage, data.limits.members, data.limits.packagesPerDevice))
                }

                Section {
                    if data.log.isEmpty {
                        Text(L.s("admin.noNews")).foregroundStyle(Theme.text3)
                    }
                    ForEach(data.log, id: \.self) { e in
                        HStack(alignment: .top, spacing: 12) {
                            Image(systemName: icon(e.kind)).foregroundStyle(color(e.kind)).frame(width: 22).padding(.top, 2)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(L.s("admin.kind.\(e.kind)", e.text)).foregroundStyle(Theme.text)
                                Text(e.date.formatted(Date.FormatStyle(date: .abbreviated, time: .shortened, locale: L.locale)))
                                    .font(.footnote).foregroundStyle(Theme.text3)
                            }
                        }
                    }
                } header: { SectionLabel(text: L.s("admin.news")) }
                .themedRows()

                Section {
                    ForEach(data.packages) { p in
                        DisclosureGroup {
                            if p.sites.isEmpty { Text(L.s("admin.noSites")).font(.footnote).foregroundStyle(Theme.text3) }
                            ForEach(p.sites, id: \.self) { s in
                                HStack {
                                    Circle().fill(s.paused ? Theme.paused : (s.status == "down" ? Theme.down : Theme.up)).frame(width: 8, height: 8)
                                    Text(s.url.replacingOccurrences(of: "https://", with: "")).font(.footnote).foregroundStyle(Theme.text2).lineLimit(1)
                                    Spacer()
                                    Text(CheckInterval.label(s.intervalMin)).font(.caption).foregroundStyle(Theme.text3)
                                }
                            }
                        } label: {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(p.name).foregroundStyle(Theme.text)
                                Text(L.s("admin.packageMeta", p.members, p.sites.count,
                                         Date(timeIntervalSince1970: p.createdAt / 1000).formatted(Date.FormatStyle(date: .abbreviated, time: .omitted, locale: L.locale))))
                                    .font(.footnote).foregroundStyle(Theme.text3)
                            }
                        }
                    }
                } header: { SectionLabel(text: L.s("admin.allPackages")) }
                .themedRows()
            } else if let error {
                Text(error).foregroundStyle(Theme.warn).themedRow()
            } else {
                ProgressView().frame(maxWidth: .infinity).listRowBackground(Color.clear)
            }
        }
        .listStyle(.insetGrouped)
        .themedList()
        .navigationTitle(L.s("admin.title"))
        .task { await load() }
        .refreshable { await load() }
    }

    private func load() async {
        do { data = try await store.admin(); error = nil } catch { self.error = error.localizedDescription }
    }

    private func metric(_ value: String, _ label: String, limit: Int? = nil) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(value).font(.title2.weight(.heavy)).monospacedDigit().foregroundStyle(Theme.text)
            Text(limit.map { "\(label) / \($0)" } ?? label).font(.caption).foregroundStyle(Theme.text3)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.vertical, 6)
    }

    private func icon(_ kind: String) -> String {
        switch kind {
        case "created": return "plus.square.fill"
        case "deleted": return "trash.fill"
        case "joined": return "person.badge.plus"
        default: return "shippingbox.fill"
        }
    }

    private func color(_ kind: String) -> Color {
        switch kind {
        case "created": return Theme.up
        case "deleted": return Theme.down
        default: return Theme.accent
        }
    }
}

// MARK: - Dosyadan toplu ekleme

struct ImportItem: Identifiable { let id = UUID(); let parsed: DomainList.Parsed }

/// Seçilen metin dosyasını okur (satır başına bir alan adı).
enum DomainFile {
    static let types: [UTType] = [.plainText, .text, .commaSeparatedText, .utf8PlainText, .data]

    static func read(_ url: URL) -> String? {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        guard let data = try? Data(contentsOf: url), data.count < 5_000_000 else { return nil }
        return String(data: data, encoding: .utf8) ?? String(data: data, encoding: .windowsCP1254) ?? String(data: data, encoding: .isoLatin1)
    }
}

/// Dosyadan okunan alan adlarını önizleyip pakete ekler.
struct ImportSitesView: View {
    let packageId: String
    let parsed: DomainList.Parsed
    @EnvironmentObject private var store: SiteStore
    @Environment(\.dismiss) private var dismiss
    @State private var interval = 60
    @State private var working = false
    @State private var result: APIClient.ImportResult?
    @State private var error: String?

    private var pkg: SitePackage? { store.package(packageId) }
    private var existing: Int { pkg.map { store.sites(in: $0).count } ?? 0 }
    /// İzlemesi açık pakete 50'den fazla site eklenemez
    private var tooManyForMonitoring: Bool { (pkg?.isMonitoring ?? false) && existing + parsed.hosts.count > 50 }

    var body: some View {
        NavigationStack {
            Form {
                if let result {
                    Section {
                        Label(L.s("import.added", result.added), systemImage: "checkmark.circle.fill").foregroundStyle(Theme.up)
                        if result.duplicates > 0 { Text(L.s("import.duplicates", result.duplicates)).foregroundStyle(Theme.text2) }
                        if result.invalid > 0 { Text(L.s("import.invalid", result.invalid)).foregroundStyle(Theme.text2) }
                        if result.overLimit > 0 { Text(L.s("import.overLimit", result.overLimit)).foregroundStyle(Theme.warn) }
                    }
                    .themedRows()
                } else {
                    Section {
                        HStack {
                            Text(L.s("import.found"))
                            Spacer()
                            Text("\(parsed.hosts.count)").font(.headline).monospacedDigit()
                        }
                        if parsed.invalid > 0 { Text(L.s("import.invalid", parsed.invalid)).font(.footnote).foregroundStyle(Theme.text3) }
                        if parsed.duplicates > 0 { Text(L.s("import.duplicatesInFile", parsed.duplicates)).font(.footnote).foregroundStyle(Theme.text3) }
                    } header: {
                        SectionLabel(text: pkg?.name ?? "")
                    } footer: {
                        Text(parsed.hosts.prefix(6).joined(separator: ", ") + (parsed.hosts.count > 6 ? "…" : ""))
                    }
                    .themedRows()

                    if pkg?.isMonitoring == true && !tooManyForMonitoring {
                        Section {
                            IntervalPicker(selection: $interval).themedRow()
                        } header: { SectionLabel(text: L.s("add.interval")) }
                    }

                    if tooManyForMonitoring {
                        Section {
                            Label(L.s("import.tooMany", existing + parsed.hosts.count), systemImage: "exclamationmark.triangle.fill")
                                .font(.subheadline).foregroundStyle(Theme.warn)
                                .themedRow()
                        } footer: { Text(L.s("import.tooManyFooter")) }
                    }

                    if let error {
                        Section { Text(error).foregroundStyle(Theme.down).themedRow() }
                    }
                }
            }
            .themedList()
            .navigationTitle(L.s("import.title"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(result == nil ? L.s("action.cancel") : L.s("action.ok")) { dismiss() }
                }
                if result == nil {
                    ToolbarItem(placement: .confirmationAction) {
                        if working { ProgressView() } else {
                            Button(tooManyForMonitoring ? L.s("import.turnOffAndAdd") : L.s("import.add", parsed.hosts.count)) { run() }
                                .fontWeight(.bold)
                                .disabled(parsed.hosts.isEmpty)
                        }
                    }
                }
            }
        }
    }

    private func run() {
        guard let pkg, !working else { return }
        working = true
        Task {
            do {
                if tooManyForMonitoring { try await store.setMonitoring(pkg, false) }
                let fresh = store.package(packageId) ?? pkg
                result = try await store.importDomains(fresh, parsed.hosts, interval: interval)
                error = nil
            } catch {
                self.error = error.localizedDescription
            }
            working = false
        }
    }
}


/// Dosyadan ekleme için dosya biçimi, sınırlar ve paylaşılabilir örnek dosya.
struct ImportFormatView: View {
    @Environment(\.dismiss) private var dismiss

    /// Örnek dosyanın içeriği (açıklama satırları # ile başlar ve yok sayılır)
    static var sample: String { L.s("import.sampleFile") }

    private var sampleURL: URL {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(L.s("import.sampleFileName"))
        try? Self.sample.data(using: .utf8)?.write(to: url, options: .atomic)
        return url
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    rule("text.alignleft", L.s("import.rule.lines"))
                    rule("link", L.s("import.rule.domain"))
                    rule("arrow.turn.down.right", L.s("import.rule.path"))
                    rule("scissors", L.s("import.rule.cleanup"))
                    rule("textformat", L.s("import.rule.encoding"))
                    rule("number", L.s("import.rule.comments"))
                } header: { SectionLabel(text: L.s("import.formatRules")) }

                Section {
                    rule("square.stack.3d.up", L.s("import.limit.package"))
                    rule("waveform.path.ecg", L.s("import.limit.monitored"))
                    rule("doc.on.doc", L.s("import.limit.duplicates"))
                } header: { SectionLabel(text: L.s("import.formatLimits")) }

                Section {
                    Text(Self.sample)
                        .font(.system(.footnote, design: .monospaced))
                        .foregroundStyle(Theme.text2)
                        .textSelection(.enabled)
                        .themedRow()
                    ShareLink(item: sampleURL) {
                        Label(L.s("import.shareSample"), systemImage: "square.and.arrow.up")
                    }
                    .themedRow()
                } header: { SectionLabel(text: L.s("import.sample")) }
            }
            .listStyle(.insetGrouped)
            .themedList()
            .navigationTitle(L.s("import.formatTitle"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button(L.s("action.done")) { dismiss() } } }
        }
    }

    private func rule(_ icon: String, _ text: String) -> some View {
        Label { Text(text).font(.subheadline).foregroundStyle(Theme.text) } icon: { Image(systemName: icon).foregroundStyle(Theme.accent) }
            .themedRow()
    }
}


/// Paket sayfası: kontrol noktaları (kontrol ve bildirim anahtarları; ikisi de paketteki herkes için geçerli).
struct VantageSection: View {
    @EnvironmentObject private var store: SiteStore
    let pkg: SitePackage
    @Binding var error: String?

    var body: some View {
        Section {
            vantage(flag: "🇹🇷", name: Vantage.turkeyName(store.probe), checks: pkg.usesTurkey, notifies: pkg.notifiesTurkey, lastOn: pkg.usesTurkey && !pkg.usesGlobal,
                    setCheck: { on in try await store.setVantages(pkg, turkey: on, global: pkg.usesGlobal) },
                    setNotify: { on in try await store.setVantageNotify(pkg, turkey: on, global: pkg.notifiesGlobal) })
            vantage(flag: "🌍", name: Vantage.globalName(store.probe), checks: pkg.usesGlobal, notifies: pkg.notifiesGlobal, lastOn: pkg.usesGlobal && !pkg.usesTurkey,
                    setCheck: { on in try await store.setVantages(pkg, turkey: pkg.usesTurkey, global: on) },
                    setNotify: { on in try await store.setVantageNotify(pkg, turkey: pkg.notifiesTurkey, global: on) })
        } header: {
            SectionLabel(text: L.s("vantage.section"))
        } footer: {
            Text(L.s("vantage.footer"))
        }
    }

    @ViewBuilder
    private func vantage(flag: String, name: String, checks: Bool, notifies: Bool, lastOn: Bool,
                         setCheck: @escaping (Bool) async throws -> Void, setNotify: @escaping (Bool) async throws -> Void) -> some View {
        Toggle(isOn: Binding(get: { checks }, set: { on in run { try await setCheck(on) } })) {
            Label { Text(name) } icon: { Text(flag) }
        }
        .disabled(lastOn)
        .tint(Theme.barUp)
        .themedRow()
        if checks {
            Toggle(isOn: Binding(get: { notifies }, set: { on in run { try await setNotify(on) } })) {
                Text(L.s("vantage.notify")).font(.subheadline).foregroundStyle(Theme.text2).padding(.leading, 34)
            }
            .tint(Theme.accent)
            .themedRow()
        }
    }

    private func run(_ op: @escaping () async throws -> Void) {
        Task {
            do { try await op(); error = nil } catch { self.error = error.localizedDescription }
        }
    }
}


/// Kesinti onayı süresi: N kontrol 30 sn arayla → ilk başarısızlıktan bildirime (N-1)×30 sn.
enum ConfirmTime {
    static func text(_ checks: Int) -> String {
        let s = (checks - 1) * 30
        if s == 0 { return L.s("falseAlarm.immediate") }
        if s % 60 == 0 { return L.s("falseAlarm.minutes", s / 60) }
        return s < 60 ? L.s("falseAlarm.secondsShort", s) : L.s("falseAlarm.minutesHalf", s / 60)
    }
}

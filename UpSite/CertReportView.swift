import SwiftUI
import UIKit

/// Bir paketteki tüm alan adlarının sertifika ve kuantum uyumluluğu (PQ) özeti; CSV ve PDF olarak paylaşılabilir.
struct CertReportView: View {
    let packageId: String
    @EnvironmentObject private var store: SiteStore
    @EnvironmentObject private var certs: CertStore
    @EnvironmentObject private var prefs: Prefs
    @Environment(\.dismiss) private var dismiss
    @State private var sort = 0
    @State private var shareURL: ShareFile?

    struct ShareFile: Identifiable { let id = UUID(); let url: URL }

    private var pkg: SitePackage? { store.package(packageId) }

    private var report: CertReport {
        let hosts = pkg.map { certs.trackedHosts(store.sites(in: $0)) } ?? []
        return CertReport(packageName: pkg?.name ?? "", hosts: hosts, records: certs.records, threshold: prefs.certThresholdDays)
    }

    var body: some View {
        let r = report
        let progress = certs.packageProgress[packageId]
        NavigationStack {
            List {
                Section {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(r.packageName).font(.title2.weight(.heavy)).foregroundStyle(Theme.text)
                        Text(L.s("report.subtitle", r.rows.count, r.lastChecked.map { SiteText.relative($0) } ?? "—"))
                            .font(.subheadline).foregroundStyle(Theme.text3)
                    }
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets(top: 6, leading: 4, bottom: 6, trailing: 4))

                    LazyVGrid(columns: [GridItem(.flexible(), spacing: 8), GridItem(.flexible(), spacing: 8)], spacing: 8) {
                        tile("\(r.valid)", L.s("report.valid"), Theme.up)
                        tile("\(r.expiring)", L.s("report.expiring", r.threshold), r.expiring > 0 ? Theme.warn : Theme.text)
                        tile("\(r.expired)", L.s("report.expired"), r.expired > 0 ? Theme.down : Theme.text)
                        tile("\(r.problem)", L.s("report.problem"), r.problem > 0 ? Theme.down : Theme.text)
                    }
                    .listRowInsets(EdgeInsets())
                    .listRowBackground(Color.clear)
                }

                Section {
                    VStack(alignment: .leading, spacing: 10) {
                        HStack(alignment: .firstTextBaseline) {
                            Text(r.pqPercent.map { L.percent($0) } ?? "—").font(.title2.weight(.heavy)).foregroundStyle(Theme.text)
                            Text(L.s("report.pqReady")).font(.subheadline).foregroundStyle(Theme.text2)
                            Spacer()
                        }
                        ShareBar(parts: [(Double(r.pqYes), Theme.barUp), (Double(r.pqNo), Theme.warn), (Double(r.pqUnknown), Theme.pausedBg)])
                            .frame(height: 10)
                        HStack(spacing: 14) {
                            legend(Theme.barUp, L.s("report.pqYes", r.pqYes))
                            legend(Theme.warn, L.s("report.pqNo", r.pqNo))
                            legend(Theme.pausedBg, L.s("report.pqUnknown", r.pqUnknown))
                        }
                        .font(.caption).foregroundStyle(Theme.text2)
                    }
                    .padding(.vertical, 6)
                    .themedRow()
                } header: { SectionLabel(text: L.s("report.pqSection")) } footer: { Text(L.s("report.pqFooter")) }

                Section {
                    ForEach(r.buckets, id: \.label) { b in
                        HStack {
                            Text(b.label).foregroundStyle(Theme.text)
                            Spacer()
                            Text("\(b.count)").monospacedDigit().foregroundStyle(b.count > 0 && b.urgent ? Theme.warn : Theme.text2)
                        }
                        .font(.subheadline)
                        .themedRow()
                    }
                } header: { SectionLabel(text: L.s("report.expirySection")) }

                if !r.issuers.isEmpty {
                    Section {
                        ForEach(r.issuers, id: \.name) { i in
                            HStack {
                                Text(i.name).foregroundStyle(Theme.text).lineLimit(1)
                                Spacer()
                                Text("\(i.count)").monospacedDigit().foregroundStyle(Theme.text2)
                            }
                            .font(.subheadline)
                            .themedRow()
                        }
                    } header: { SectionLabel(text: L.s("report.issuerSection")) }
                }

                Section {
                    Picker("", selection: $sort) {
                        Text(L.s("report.sortExpiry")).tag(0)
                        Text(L.s("report.sortPQ")).tag(1)
                        Text(L.s("report.sortName")).tag(2)
                    }
                    .pickerStyle(.segmented)
                    .listRowInsets(EdgeInsets())
                    .listRowBackground(Color.clear)
                    ForEach(r.sorted(sort)) { row in
                        HStack(spacing: 10) {
                            DaysPill(days: row.daysLeft, threshold: r.threshold, failed: row.notAfter == nil)
                                .scaleEffect(0.8).frame(width: 46, height: 42)
                            VStack(alignment: .leading, spacing: 2) {
                                HStack(spacing: 6) {
                                    Text(row.host).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.text).lineLimit(1)
                                    PQBadge(pq: row.pq)
                                }
                                Text(row.issuer ?? row.error ?? L.s("certs.notChecked")).font(.caption).foregroundStyle(Theme.text3).lineLimit(1)
                            }
                        }
                        .themedRow()
                    }
                } header: { SectionLabel(text: L.s("report.listSection")) }
            }
            .listStyle(.insetGrouped)
            .themedList()
            .navigationTitle(L.s("report.title"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(L.s("action.done")) { dismiss() } }
                ToolbarItem(placement: .primaryAction) {
                    Menu {
                        Button { shareURL = ShareFile(url: r.writeCSV()) } label: { Label(L.s("report.csv"), systemImage: "tablecells") }
                        Button { shareURL = ShareFile(url: r.writePDF()) } label: { Label(L.s("report.pdf"), systemImage: "doc.richtext") }
                    } label: { Image(systemName: "square.and.arrow.up") }
                    .accessibilityLabel(L.s("report.share"))
                }
                ToolbarItem(placement: .bottomBar) {
                    Button {
                        Task { await certs.checkPackage(packageId, hosts: r.rows.map(\.host)) }
                    } label: {
                        if let progress { Text(L.s("report.checking", progress.done, progress.total)) }
                        else { Label(L.s("certs.checkAll"), systemImage: "arrow.clockwise").labelStyle(.titleAndIcon) }
                    }
                    .disabled(progress != nil || r.rows.isEmpty)
                }
            }
            .sheet(item: $shareURL) { f in ActivityView(items: [f.url]) }
        }
    }

    private func tile(_ value: String, _ label: String, _ color: Color) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(value).font(.title2.weight(.heavy)).monospacedDigit().foregroundStyle(color)
            Text(label).font(.caption).foregroundStyle(Theme.text3).lineLimit(2)
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Theme.divider))
        .accessibilityElement(children: .combine)
    }

    private func legend(_ color: Color, _ text: String) -> some View {
        HStack(spacing: 4) {
            Circle().fill(color).frame(width: 8, height: 8)
            Text(text)
        }
    }
}

/// Oranlı yatay çubuk
private struct ShareBar: View {
    let parts: [(Double, Color)]
    var body: some View {
        GeometryReader { geo in
            let total = max(1, parts.reduce(0) { $0 + $1.0 })
            HStack(spacing: 2) {
                ForEach(Array(parts.enumerated()), id: \.offset) { _, p in
                    if p.0 > 0 {
                        RoundedRectangle(cornerRadius: 3).fill(p.1).frame(width: max(3, geo.size.width * p.0 / total - 2))
                    }
                }
                Spacer(minLength: 0)
            }
        }
        .accessibilityHidden(true)
    }
}

/// Paylaşım sayfası
struct ActivityView: UIViewControllerRepresentable {
    let items: [Any]
    func makeUIViewController(context: Context) -> UIActivityViewController { UIActivityViewController(activityItems: items, applicationActivities: nil) }
    func updateUIViewController(_ vc: UIActivityViewController, context: Context) {}
}

/// Rapor verisi (görünümden bağımsız; CSV ve PDF de buradan üretilir).
struct CertReport {
    struct Row: Identifiable {
        var id: String { host }
        let host: String
        let notAfter: Date?
        let daysLeft: Int?
        let issuer: String?
        let trusted: Bool?
        let pq: Bool?
        let checkedAt: Date?
        let error: String?
    }

    let packageName: String
    let rows: [Row]
    let threshold: Int

    init(packageName: String, hosts: [String], records: [String: CertRecord], threshold: Int) {
        self.packageName = packageName
        self.threshold = threshold
        rows = hosts.map { h in
            let r = records[h]
            let checked = (r?.checkedAt).flatMap { $0 == .distantPast ? nil : $0 }
            return Row(host: h, notAfter: r?.notAfter, daysLeft: r?.daysLeft, issuer: r?.issuer,
                       trusted: r.map(\.trusted), pq: r?.pq, checkedAt: checked, error: r?.error)
        }
    }

    var valid: Int { rows.filter { ($0.daysLeft ?? -1) > threshold && $0.trusted == true }.count }
    var expiring: Int { rows.filter { guard let d = $0.daysLeft else { return false }; return d >= 0 && d <= threshold }.count }
    var expired: Int { rows.filter { ($0.daysLeft ?? 0) < 0 }.count }
    /// Okunamayan ya da güvenilmeyen (süresi dolmamış) sertifikalar
    var problem: Int { rows.filter { $0.notAfter == nil || ($0.trusted == false && ($0.daysLeft ?? 0) >= 0) }.count }
    var pqYes: Int { rows.filter { $0.pq == true }.count }
    var pqNo: Int { rows.filter { $0.pq == false }.count }
    var pqUnknown: Int { rows.filter { $0.pq == nil }.count }
    var pqPercent: Double? { pqYes + pqNo == 0 ? nil : Double(pqYes) / Double(pqYes + pqNo) * 100 }
    var lastChecked: Date? { rows.compactMap(\.checkedAt).min() }

    var buckets: [(label: String, count: Int, urgent: Bool)] {
        let d = rows.compactMap(\.daysLeft)
        return [
            (L.s("report.bucket.expired"), d.filter { $0 < 0 }.count, true),
            (L.s("report.bucket.7"), d.filter { $0 >= 0 && $0 <= 7 }.count, true),
            (L.s("report.bucket.30"), d.filter { $0 > 7 && $0 <= 30 }.count, true),
            (L.s("report.bucket.90"), d.filter { $0 > 30 && $0 <= 90 }.count, false),
            (L.s("report.bucket.more"), d.filter { $0 > 90 }.count, false),
            (L.s("report.bucket.unknown"), rows.count - d.count, false),
        ]
    }

    var issuers: [(name: String, count: Int)] {
        let groups = Dictionary(grouping: rows.compactMap(\.issuer), by: { $0 })
        let list: [(name: String, count: Int)] = groups.map { (name: $0.key, count: $0.value.count) }
        return Array(list.sorted { $0.count != $1.count ? $0.count > $1.count : $0.name < $1.name }.prefix(6))
    }

    func sorted(_ mode: Int) -> [Row] {
        switch mode {
        case 1: return rows.sorted { (pqRank($0.pq), $0.host) < (pqRank($1.pq), $1.host) }
        case 2: return rows.sorted { $0.host < $1.host }
        default: return rows.sorted { ($0.daysLeft ?? Int.max, $0.host) < ($1.daysLeft ?? Int.max, $1.host) }
        }
    }

    private func pqRank(_ v: Bool?) -> Int { v == false ? 0 : v == nil ? 1 : 2 }

    // MARK: Dışa aktarma

    private var fileBase: String {
        let safe = packageName.components(separatedBy: CharacterSet(charactersIn: "/\\:?%*|\"<>")).joined(separator: "-")
        let day = Date().formatted(.iso8601.year().month().day())
        return "UpSite-\(safe.isEmpty ? "paket" : safe)-\(L.s("report.fileSuffix"))-\(day)"
    }

    private func dateText(_ d: Date?) -> String {
        d.map { $0.formatted(.iso8601.year().month().day()) } ?? ""
    }

    private func pqText(_ v: Bool?) -> String {
        switch v {
        case true?: return L.s("pq.supported")
        case false?: return L.s("pq.notSupported")
        case nil: return L.s("pq.unknown")
        }
    }

    /// Excel'de doğrudan açılan CSV (Türkçede ayraç ";", UTF-8 BOM ile).
    func writeCSV() -> URL {
        let sep = L.current == .tr ? ";" : ","
        func cell(_ s: String) -> String {
            let needs = s.contains(sep) || s.contains("\"") || s.contains("\n")
            return needs ? "\"" + s.replacingOccurrences(of: "\"", with: "\"\"") + "\"" : s
        }
        var lines = [[L.s("report.col.host"), L.s("report.col.expires"), L.s("report.col.days"), L.s("report.col.issuer"),
                      L.s("report.col.trusted"), L.s("report.col.pq"), L.s("report.col.checked"), L.s("report.col.error")].map(cell).joined(separator: sep)]
        for r in sorted(0) {
            lines.append([r.host, dateText(r.notAfter), r.daysLeft.map(String.init) ?? "", r.issuer ?? "",
                          r.trusted.map { $0 ? L.s("certDetail.yes") : L.s("certDetail.no") } ?? "", pqText(r.pq),
                          r.checkedAt.map { $0.formatted(.iso8601) } ?? "", r.error ?? ""].map(cell).joined(separator: sep))
        }
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(fileBase + ".csv")
        var data = Data([0xEF, 0xBB, 0xBF])
        data.append(lines.joined(separator: "\r\n").data(using: .utf8) ?? Data())
        try? data.write(to: url, options: .atomic)
        return url
    }

    /// A4 PDF: özet ve tüm alan adlarının tablosu.
    func writePDF() -> URL {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(fileBase + ".pdf")
        let page = CGRect(x: 0, y: 0, width: 595, height: 842)
        let margin: CGFloat = 40
        let renderer = UIGraphicsPDFRenderer(bounds: page)
        let title = UIFont.systemFont(ofSize: 20, weight: .heavy)
        let body = UIFont.systemFont(ofSize: 10)
        let bold = UIFont.systemFont(ofSize: 10, weight: .semibold)
        let small = UIFont.systemFont(ofSize: 8)
        let gray = UIColor.darkGray
        let cols: [(String, CGFloat)] = [(L.s("report.col.host"), 170), (L.s("report.col.expires"), 70), (L.s("report.col.days"), 40),
                                         (L.s("report.col.pq"), 70), (L.s("report.col.issuer"), 165)]
        let data = renderer.pdfData { ctx in
            var y: CGFloat = 0
            var pageNo = 0
            func newPage() {
                ctx.beginPage()
                pageNo += 1
                y = margin
                draw(L.s("report.pdfFooter", pageNo), at: CGPoint(x: margin, y: page.height - 28), font: small, color: gray)
            }
            func draw(_ s: String, at p: CGPoint, font: UIFont, color: UIColor = .black, width: CGFloat? = nil) {
                let attrs: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: color]
                if let width {
                    let style = NSMutableParagraphStyle(); style.lineBreakMode = .byTruncatingTail
                    var a = attrs; a[.paragraphStyle] = style
                    (s as NSString).draw(in: CGRect(x: p.x, y: p.y, width: width, height: font.lineHeight + 2), withAttributes: a)
                } else {
                    (s as NSString).draw(at: p, withAttributes: attrs)
                }
            }
            func header() {
                var x = margin
                for (name, w) in cols { draw(name, at: CGPoint(x: x, y: y), font: bold, width: w - 6); x += w }
                y += 16
                UIColor.lightGray.setFill(); UIRectFill(CGRect(x: margin, y: y - 3, width: page.width - 2 * margin, height: 0.5))
            }

            newPage()
            draw(packageName, at: CGPoint(x: margin, y: y), font: title); y += 28
            draw(L.s("report.pdfSubtitle", rows.count, Date().formatted(Date.FormatStyle(date: .long, time: .shortened, locale: L.locale))),
                 at: CGPoint(x: margin, y: y), font: body, color: gray); y += 22
            let summary = [
                L.s("report.valid") + ": \(valid)", L.s("report.expiring", threshold) + ": \(expiring)",
                L.s("report.expired") + ": \(expired)", L.s("report.problem") + ": \(problem)",
                L.s("report.pqYes", pqYes) + " · " + L.s("report.pqNo", pqNo) + " · " + L.s("report.pqUnknown", pqUnknown),
            ]
            for line in summary { draw(line, at: CGPoint(x: margin, y: y), font: body); y += 14 }
            y += 12
            header()
            for r in sorted(0) {
                if y > page.height - 56 { newPage(); header() }
                var x = margin
                let cells = [r.host, dateText(r.notAfter), r.daysLeft.map(String.init) ?? "—", pqText(r.pq), r.issuer ?? (r.error ?? "")]
                for (i, (_, w)) in cols.enumerated() {
                    let color: UIColor = (i == 2 && (r.daysLeft ?? 999) <= threshold) ? .systemOrange : .black
                    draw(cells[i], at: CGPoint(x: x, y: y), font: body, color: color, width: w - 6)
                    x += w
                }
                y += 14
            }
        }
        try? data.write(to: url, options: .atomic)
        return url
    }
}

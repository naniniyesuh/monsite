import SwiftUI
import UIKit

/// Bir alan adının sertifika ve kuantum dirençli anahtar değişimi ayrıntıları.
struct CertDetailView: View {
    let host: String
    @EnvironmentObject private var store: SiteStore
    @EnvironmentObject private var certs: CertStore
    @EnvironmentObject private var prefs: Prefs
    @Environment(\.openURL) private var openURL
    @State private var copied = false

    private var record: CertRecord { certs.records[host] ?? CertRecord(host: host, trusted: false, checkedAt: .distantPast) }

    private var packages: [String] {
        store.packages.filter { p in store.sites(in: p).contains { $0.host == host } }.map(\.name)
    }

    var body: some View {
        let r = record
        let busy = certs.checking.contains(host)
        List {
            Section {
                Button {
                    if let u = URL(string: "https://\(host)/") { openURL(u) }
                } label: {
                    VStack(alignment: .leading, spacing: 4) {
                        HStack(spacing: 6) {
                            Text(host).font(.title2.weight(.heavy)).foregroundStyle(Theme.text).multilineTextAlignment(.leading)
                            Image(systemName: "arrow.up.right.square").font(.subheadline.weight(.semibold)).foregroundStyle(Theme.accent)
                        }
                        if !packages.isEmpty {
                            Label(packages.joined(separator: ", "), systemImage: "square.stack.3d.up")
                                .font(.footnote).foregroundStyle(Theme.text3)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .buttonStyle(.plain)
                .accessibilityHint(L.s("detail.openHint"))
                .listRowBackground(Color.clear)
                .listRowInsets(EdgeInsets(top: 0, leading: 4, bottom: 8, trailing: 4))
            }

            Section {
                HStack(spacing: 14) {
                    DaysPill(days: r.daysLeft, threshold: prefs.certThresholdDays, failed: r.notAfter == nil)
                    VStack(alignment: .leading, spacing: 3) {
                        Text(headline(r)).font(.headline).foregroundStyle(Theme.text)
                        if let e = r.error, r.notAfter == nil || !r.trusted {
                            Text(e).font(.footnote).foregroundStyle(Theme.down)
                        } else if r.recentlyChanged, let prev = r.previousNotAfter {
                            Text(L.s("certs.newCert", date(prev))).font(.footnote).foregroundStyle(Theme.accent)
                        }
                    }
                }
                .padding(.vertical, 4)
                .themedRow()
            } header: { SectionLabel(text: L.s("certDetail.certificate")) }

            Section {
                row(L.s("certDetail.expires"), r.notAfter.map(date) ?? "—")
                row(L.s("certDetail.issued"), r.notBefore.map(date) ?? "—")
                row(L.s("certDetail.issuer"), r.issuer ?? "—")
                row(L.s("certDetail.trusted"), r.notAfter == nil ? "—" : (r.trusted ? L.s("certDetail.yes") : L.s("certDetail.no")),
                    color: r.notAfter != nil && !r.trusted ? Theme.down : nil)
                if let fp = r.fingerprint {
                    Button {
                        UIPasteboard.general.string = fp
                        copied = true
                    } label: {
                        VStack(alignment: .leading, spacing: 4) {
                            HStack {
                                Text(L.s("certDetail.fingerprint")).foregroundStyle(Theme.text)
                                Spacer()
                                Image(systemName: copied ? "checkmark" : "doc.on.doc").font(.footnote).foregroundStyle(Theme.accent)
                            }
                            Text(grouped(fp)).font(.caption.monospaced()).foregroundStyle(Theme.text3).textSelection(.enabled)
                        }
                    }
                    .accessibilityHint(L.s("certDetail.copyHint"))
                }
                row(L.s("certDetail.checked"), r.checkedAt == .distantPast ? L.s("certs.notChecked")
                    : r.checkedAt.formatted(Date.FormatStyle(date: .abbreviated, time: .shortened, locale: L.locale)))
            }
            .themedRows()

            Section {
                HStack(alignment: .top, spacing: 12) {
                    Image(systemName: r.pq == true ? "lock.shield.fill" : (r.pq == false ? "lock.open.trianglebadge.exclamationmark" : "questionmark.circle"))
                        .font(.title2)
                        .foregroundStyle(r.pq == true ? Theme.up : (r.pq == false ? Theme.warn : Theme.text3))
                        .frame(width: 32)
                    VStack(alignment: .leading, spacing: 4) {
                        Text(r.pq == true ? L.s("pq.supported") : (r.pq == false ? L.s("pq.notSupported") : L.s("pq.unknown")))
                            .font(.headline).foregroundStyle(Theme.text)
                        Text("X25519MLKEM768").font(.caption.monospaced()).foregroundStyle(Theme.text3)
                    }
                }
                .padding(.vertical, 4)
                .themedRow()
            } header: {
                SectionLabel(text: L.s("pq.title"))
            } footer: {
                Text(r.pq == false ? L.s("pq.explainNo") : L.s("pq.explain"))
            }

            Section {
                Button {
                    Task { await certs.check(host); certs.scheduleReminders() }
                } label: {
                    HStack {
                        Spacer()
                        if busy { ProgressView().tint(.white) } else { Text(L.s("certDetail.recheck")) }
                        Spacer()
                    }
                }
                .buttonStyle(PrimaryButtonStyle())
                .disabled(busy)
                .listRowInsets(EdgeInsets())
                .listRowBackground(Color.clear)
            }
        }
        .listStyle(.insetGrouped)
        .themedList()
        .navigationTitle(L.s("certDetail.title"))
        .navigationBarTitleDisplayMode(.inline)
    }

    private func headline(_ r: CertRecord) -> String {
        guard let d = r.daysLeft else { return r.checkedAt == .distantPast ? L.s("certs.notChecked") : L.s("cert.error.read") }
        if d < 0 { return L.s("certDetail.expired", -d) }
        return L.s("certs.daysA11y", d)
    }

    private func date(_ d: Date) -> String { d.formatted(Date.FormatStyle(date: .long, time: .omitted, locale: L.locale)) }

    private func grouped(_ fp: String) -> String {
        stride(from: 0, to: fp.count, by: 2).map { i -> String in
            let a = fp.index(fp.startIndex, offsetBy: i)
            return String(fp[a..<fp.index(a, offsetBy: 2)])
        }.joined(separator: ":")
    }

    private func row(_ label: String, _ value: String, color: Color? = nil) -> some View {
        HStack(alignment: .firstTextBaseline) {
            Text(label).foregroundStyle(Theme.text)
            Spacer(minLength: 12)
            Text(value).foregroundStyle(color ?? Theme.text2).multilineTextAlignment(.trailing)
        }
    }
}

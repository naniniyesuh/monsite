import SwiftUI

/// Siteler ve Sertifikalar sekmelerindeki paket bölümlerinin açık/kapalı durumu (cihazda saklanır).
@MainActor
final class CollapseState: ObservableObject {
    static let shared = CollapseState()
    @Published private var map: [String: Bool]
    private let key = "collapsedSections"

    private init() {
        map = (UserDefaults.standard.dictionary(forKey: key) as? [String: Bool]) ?? [:]
    }

    func isCollapsed(_ scope: String, _ id: String, default d: Bool) -> Bool { map["\(scope):\(id)"] ?? d }

    func toggle(_ scope: String, _ id: String, default d: Bool) {
        map["\(scope):\(id)"] = !isCollapsed(scope, id, default: d)
        UserDefaults.standard.set(map, forKey: key)
    }
}

/// Katlanabilir paket başlığı: dokununca açılır/kapanır; sağda isteğe bağlı rozetler ve paket sayfası düğmesi.
struct CollapsibleHeader<Badges: View>: View {
    let title: String
    let collapsed: Bool
    let toggle: () -> Void
    var openPackage: (() -> Void)? = nil
    /// Sertifikalar sekmesi: paketteki tüm siteleri şimdi kontrol et
    var refresh: (() -> Void)? = nil
    var refreshing = false
    /// Sertifikalar sekmesi: paket raporu
    var report: (() -> Void)? = nil
    @ViewBuilder var badges: () -> Badges

    var body: some View {
        HStack(spacing: 6) {
            Button(action: { withAnimation(.easeInOut(duration: 0.2)) { toggle() } }) {
                HStack(spacing: 6) {
                    Image(systemName: "chevron.down")
                        .font(.caption2.weight(.bold))
                        .foregroundStyle(Theme.text3)
                        .rotationEffect(.degrees(collapsed ? -90 : 0))
                    Text(title.uppercased(with: L.locale))
                        .font(.footnote.weight(.semibold))
                        .tracking(0.6)
                        .foregroundStyle(Theme.text3)
                        .lineLimit(1)
                    badges()
                    Spacer(minLength: 4)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(title)
            .accessibilityValue(collapsed ? L.s("section.collapsed") : L.s("section.expanded"))
            .accessibilityHint(L.s("section.toggleHint"))

            if let report {
                Button(action: report) {
                    Image(systemName: "chart.bar.doc.horizontal")
                        .font(.body)
                        .foregroundStyle(Theme.accent)
                        .frame(width: 32, height: 28)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(L.s("report.open"))
            }
            if let refresh {
                Button(action: refresh) {
                    Group {
                        if refreshing { ProgressView().controlSize(.small) }
                        else { Image(systemName: "arrow.clockwise").font(.body) }
                    }
                    .foregroundStyle(Theme.accent)
                    .frame(width: 32, height: 28)
                }
                .buttonStyle(.plain)
                .disabled(refreshing)
                .accessibilityLabel(L.s("certs.checkAll"))
            }
            if let openPackage {
                Button(action: openPackage) {
                    Image(systemName: "ellipsis.circle")
                        .font(.body)
                        .foregroundStyle(Theme.accent)
                        .frame(width: 32, height: 28)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(L.s("package.open"))
            }
        }
        .textCase(nil)
    }
}

/// Başlıkta küçük sayı/etiket rozeti.
struct HeaderPill: View {
    let text: String
    var icon: String? = nil
    var color: Color = Theme.text3
    var bg: Color = Theme.surface

    var body: some View {
        HStack(spacing: 3) {
            if let icon { Image(systemName: icon) }
            if !text.isEmpty { Text(text) }
        }
        .font(.caption2.weight(.semibold))
        .foregroundStyle(color)
        .padding(.horizontal, 6).padding(.vertical, 2)
        .background(bg, in: Capsule())
    }
}

/// Dosyadan okunan site listesi: satır başına bir site. Yalnızca alan adı varsa site "https://alanadi/" olarak
/// eklenir (sertifika takibi için); satırda yol varsa ("ornek.gov.tr/portal") tam adres korunur. Port ve
/// kullanıcı bilgisi atılır. Sunucu aynı kuralı uygular (normalizeImport).
enum DomainList {
    /// hosts: sunucuya gönderilecek girdiler (alan adı ya da tam adres)
    struct Parsed { var hosts: [String]; var invalid: Int; var duplicates: Int }

    static func parse(_ text: String) -> Parsed {
        var hosts: [String] = []
        var seen = Set<String>()
        var invalid = 0, duplicates = 0
        for raw in text.components(separatedBy: .newlines) {
            let line = raw.trimmingCharacters(in: .whitespacesAndNewlines).trimmingCharacters(in: CharacterSet(charactersIn: "\u{FEFF}\"'"))
            if line.isEmpty || line.hasPrefix("#") { continue }
            guard let entry = entry(from: line) else { invalid += 1; continue }
            if seen.insert(entry).inserted { hosts.append(entry) } else { duplicates += 1 }
        }
        return Parsed(hosts: hosts, invalid: invalid, duplicates: duplicates)
    }

    /// Bir satırı girdiye çevirir: "ornek.gov.tr" ya da "https://ornek.gov.tr/portal". Geçersizse nil.
    static func entry(from line: String) -> String? {
        let first = line.split(whereSeparator: { $0 == " " || $0 == "\t" || $0 == "," || $0 == ";" }).first.map(String.init) ?? ""
        guard let host = host(from: first) else { return nil }
        var rest = first
        let scheme = rest.lowercased().hasPrefix("http://") ? "http" : "https"
        if let r = rest.range(of: "://") { rest = String(rest[r.upperBound...]) }
        guard let i = rest.firstIndex(where: { $0 == "/" || $0 == "?" }) else { return host }
        var tail = String(rest[i...])
        if let hash = tail.firstIndex(of: "#") { tail = String(tail[..<hash]) }
        if tail == "/" || tail == "?" || tail.isEmpty { return host }
        if !tail.hasPrefix("/") { tail = "/" + tail }
        return "\(scheme)://\(host)\(tail)"
    }

    static func host(from line: String) -> String? {
        var s = line.split(whereSeparator: { $0 == " " || $0 == "\t" || $0 == "," || $0 == ";" }).first.map(String.init) ?? ""
        if let r = s.range(of: "://") { s = String(s[r.upperBound...]) }
        if s.hasPrefix("*.") { s.removeFirst(2) }
        if let i = s.firstIndex(where: { $0 == "/" || $0 == "?" || $0 == "#" }) { s = String(s[..<i]) }
        if let at = s.lastIndex(of: "@") { s = String(s[s.index(after: at)...]) }
        if let colon = s.lastIndex(of: ":"), s[s.index(after: colon)...].allSatisfy(\.isNumber) { s = String(s[..<colon]) }
        if s.hasSuffix(".") { s.removeLast() }
        s = s.lowercased()
        let labels = s.split(separator: ".", omittingEmptySubsequences: false)
        guard labels.count >= 2, s.count <= 253,
              labels.allSatisfy({ !$0.isEmpty && $0.count <= 63 && !$0.hasPrefix("-") && !$0.hasSuffix("-")
                                  && $0.allSatisfy { $0.isLetter || $0.isNumber || $0 == "-" } }),
              let tld = labels.last, tld.contains(where: \.isLetter),
              !s.hasSuffix(".local"), !s.hasSuffix(".internal") else { return nil }
        return s
    }
}

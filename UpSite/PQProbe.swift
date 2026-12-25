import Foundation
import Network

/// Sunucunun kuantum dirençli X25519MLKEM768 anahtar değişimini destekleyip desteklemediğini ölçer.
///
/// Yöntem: yalnızca X25519MLKEM768 (0x11EC) grubunu teklif eden, anahtar payı boş bir TLS 1.3
/// ClientHello gönderilir. Destekleyen sunucu bu grubu seçen bir HelloRetryRequest döner;
/// desteklemeyen sunucu uyarı (alert) gönderir ya da başka bir grup seçer. Şifreleme yapılmaz,
/// yalnızca sunucunun ilk yanıtı okunur. iOS hangi grubun kullanıldığını uygulamaya söylemediği için
/// bu ölçüm ayrı bir TCP bağlantısıyla yapılır. Bu dosya uygulamanın başka hiçbir parçasına bağlı değildir
/// (CI'da macOS üzerinde gerçek sunuculara karşı ayrıca derlenip denenir).
enum PQProbe {
    enum Outcome: Equatable {
        /// X25519MLKEM768 seçildi
        case supported
        /// Bağlantı kuruldu ama grup seçilmedi (uyarı, TLS 1.2 ya da başka grup)
        case notSupported
        /// Bağlanılamadı ya da yanıt anlaşılamadı: sonuç bilinmiyor
        case failed(String)
    }

    static let group: UInt16 = 0x11EC

    static func check(host: String, port: UInt16 = 443, timeout: TimeInterval = 10) async -> Outcome {
        guard let nwPort = NWEndpoint.Port(rawValue: port) else { return .failed("port") }
        let conn = NWConnection(host: NWEndpoint.Host(host), port: nwPort, using: .tcp)
        let queue = DispatchQueue(label: "pqprobe.\(host)")
        let once = Once()

        return await withCheckedContinuation { (cont: CheckedContinuation<Outcome, Never>) in
            func finish(_ o: Outcome) {
                guard once.take() else { return }
                conn.cancel()
                cont.resume(returning: o)
            }
            var buffer = Data()
            func receive() {
                conn.receive(minimumIncompleteLength: 1, maximumLength: 16_384) { data, _, isComplete, error in
                    if let data { buffer.append(data) }
                    switch parse(buffer) {
                    case .some(let o): finish(o)
                    case .none:
                        if isComplete {
                            // Yanıt vermeden kapatan sunucu: bağlantı kuruldu ama grup kabul edilmedi.
                            finish(buffer.isEmpty ? .notSupported : .failed("short"))
                        } else if let error {
                            finish(.failed("\(error)"))
                        } else if buffer.count > 32_768 {
                            finish(.failed("too-long"))
                        } else {
                            receive()
                        }
                    }
                }
            }
            conn.stateUpdateHandler = { state in
                switch state {
                case .ready:
                    conn.send(content: clientHello(host: host), completion: .contentProcessed { err in
                        if let err { finish(.failed("\(err)")) } else { receive() }
                    })
                case .failed(let e): finish(.failed("\(e)"))
                case .waiting(let e): finish(.failed("\(e)"))
                default: break
                }
            }
            conn.start(queue: queue)
            queue.asyncAfter(deadline: .now() + timeout) { finish(.failed("timeout")) }
        }
    }

    // MARK: - ClientHello

    static func clientHello(host: String) -> Data {
        var ext = Bytes()
        // server_name
        let name = Array(host.utf8)
        ext.u16(0x0000); ext.u16(UInt16(name.count + 5)); ext.u16(UInt16(name.count + 3)); ext.u8(0); ext.u16(UInt16(name.count)); ext.raw(name)
        // supported_groups: yalnızca X25519MLKEM768
        ext.u16(0x000A); ext.u16(4); ext.u16(2); ext.u16(group)
        // signature_algorithms
        let sigs: [UInt16] = [0x0403, 0x0804, 0x0401, 0x0503, 0x0805, 0x0501, 0x0806, 0x0601]
        ext.u16(0x000D); ext.u16(UInt16(sigs.count * 2 + 2)); ext.u16(UInt16(sigs.count * 2)); sigs.forEach { ext.u16($0) }
        // supported_versions: TLS 1.3
        ext.u16(0x002B); ext.u16(3); ext.u8(2); ext.u16(0x0304)
        // psk_key_exchange_modes: psk_dhe_ke
        ext.u16(0x002D); ext.u16(2); ext.u8(1); ext.u8(1)
        // key_share: boş liste (sunucu grubu HelloRetryRequest ile seçer)
        ext.u16(0x0033); ext.u16(2); ext.u16(0)

        var hello = Bytes()
        hello.u16(0x0303)
        hello.raw(random(32))
        hello.u8(32); hello.raw(random(32))           // eski oturum kimliği (ara kutularla uyum için)
        hello.u16(6); hello.u16(0x1301); hello.u16(0x1302); hello.u16(0x1303)
        hello.u8(1); hello.u8(0)                       // sıkıştırma yok
        hello.u16(UInt16(ext.b.count)); hello.raw(ext.b)

        var hs = Bytes()
        hs.u8(0x01); hs.u24(hello.b.count); hs.raw(hello.b)
        var rec = Bytes()
        rec.u8(0x16); rec.u16(0x0301); rec.u16(UInt16(hs.b.count)); rec.raw(hs.b)
        return Data(rec.b)
    }

    // MARK: - Yanıt

    /// HelloRetryRequest'in sabit "random" değeri (RFC 8446 §4.1.3)
    static let hrrRandom: [UInt8] = [
        0xCF, 0x21, 0xAD, 0x74, 0xE5, 0x9A, 0x61, 0x11, 0xBE, 0x1D, 0x8C, 0x02, 0x1E, 0x65, 0xB8, 0x91,
        0xC2, 0xA2, 0x11, 0x16, 0x7B, 0xBB, 0x8C, 0x5E, 0x07, 0x9E, 0x09, 0xE2, 0xC8, 0xA8, 0x33, 0x9C,
    ]

    /// Yeterli veri yoksa nil (okumaya devam).
    static func parse(_ data: Data) -> Outcome? {
        let b = [UInt8](data)
        guard b.count >= 5 else { return nil }
        let type = b[0]
        let len = Int(b[3]) << 8 | Int(b[4])
        if type == 0x15 { return .notSupported }                 // alert: handshake_failure vb.
        guard type == 0x16 else { return .failed("record \(type)") }
        guard b.count >= 5 + len else { return nil }
        var r = Reader(Array(b[5..<(5 + len)]))
        guard r.u8() == 0x02, let hlen = r.u24(), hlen <= r.left else { return .failed("not-server-hello") }
        guard r.u16() != nil, let rand = r.take(32) else { return .failed("short") }
        _ = rand  // HelloRetryRequest ise hrrRandom'dur; her iki durumda da key_share seçilen grubu verir
        guard let sidLen = r.u8(), r.take(Int(sidLen)) != nil, r.u16() != nil, r.u8() != nil else { return .failed("short") }
        guard let extLen = r.u16() else { return .notSupported }  // uzantısız ServerHello: TLS 1.2
        var e = Reader(r.take(Int(extLen)) ?? [])
        var selected: UInt16?
        var tls13 = false
        while e.left >= 4 {
            guard let t = e.u16(), let l = e.u16(), let body = e.take(Int(l)) else { break }
            var x = Reader(body)
            if t == 0x002B, x.u16() == 0x0304 { tls13 = true }
            if t == 0x0033 { selected = x.u16() }                // HRR: seçilen grup; ServerHello: payın grubu
        }
        guard tls13 else { return .notSupported }
        return selected == group ? .supported : .notSupported
    }

    // MARK: - Yardımcılar

    private final class Once: @unchecked Sendable {
        private let lock = NSLock()
        private var done = false
        func take() -> Bool { lock.lock(); defer { lock.unlock() }; if done { return false }; done = true; return true }
    }

    private struct Bytes {
        var b: [UInt8] = []
        mutating func u8(_ v: UInt8) { b.append(v) }
        mutating func u16(_ v: UInt16) { b.append(UInt8(v >> 8)); b.append(UInt8(v & 0xFF)) }
        mutating func u24(_ v: Int) { b.append(UInt8((v >> 16) & 0xFF)); b.append(UInt8((v >> 8) & 0xFF)); b.append(UInt8(v & 0xFF)) }
        mutating func raw(_ v: [UInt8]) { b.append(contentsOf: v) }
    }

    private struct Reader {
        let b: [UInt8]
        var i = 0
        init(_ b: [UInt8]) { self.b = b }
        var left: Int { b.count - i }
        mutating func u8() -> UInt8? { guard left >= 1 else { return nil }; defer { i += 1 }; return b[i] }
        mutating func u16() -> UInt16? { guard left >= 2 else { return nil }; defer { i += 2 }; return UInt16(b[i]) << 8 | UInt16(b[i + 1]) }
        mutating func u24() -> Int? { guard left >= 3 else { return nil }; defer { i += 3 }; return Int(b[i]) << 16 | Int(b[i + 1]) << 8 | Int(b[i + 2]) }
        mutating func take(_ n: Int) -> [UInt8]? { guard n >= 0, left >= n else { return nil }; defer { i += n }; return Array(b[i..<(i + n)]) }
    }

    private static func random(_ n: Int) -> [UInt8] { (0..<n).map { _ in UInt8.random(in: 0...255) } }
}

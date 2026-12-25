// CI denemesi: PQProbe'u gerçek sunuculara karşı çalıştırır.
// swiftc UpSite/PQProbe.swift Tools/pqprobe/main.swift -o pqprobe && ./pqprobe
import Foundation

let cases: [(host: String, port: UInt16, expect: PQProbe.Outcome?)] = [
    ("cloudflare.com", 443, .supported),            // X25519MLKEM768'i destekler
    ("www.google.com", 443, .supported),
    ("tls-v1-2.badssl.com", 1012, .notSupported),   // yalnızca TLS 1.2
    ("example.com", 443, nil),                       // bilgi için
    ("alpp.studio", 443, nil),
    ("github.com", 443, nil),
]

var failed = false
for c in cases {
    let r = await PQProbe.check(host: c.host, port: c.port)
    let ok = c.expect == nil || c.expect == r
    if !ok { failed = true }
    print("\(ok ? "ok  " : "FAIL") \(c.host):\(c.port) → \(r)")
}
exit(failed ? 1 : 0)

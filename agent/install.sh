#!/usr/bin/env bash
# UpSite Türkiye kontrol noktası kurulumu (Ubuntu 24.04; root olarak çalıştırın).
#
# Ne yapar:
#  - "upsite" adında yetkisiz bir sistem kullanıcısı açar.
#  - Bu sunucuya özel bir erişim anahtarı üretir (/etc/upsite-agent/token; yalnızca root ve upsite okur).
#    Anahtar sunucudan hiç çıkmaz; sonunda yalnızca parmak izi (SHA-256) yazılır.
#  - Ajanı /opt/upsite-agent/agent.py olarak yazar ve systemd hizmeti olarak başlatır.
#  - Kendiliğinden güncellenmez: yeni sürüm için bu betik yeniden çalıştırılır (anahtar korunur).
# Kaldırmak için: bash install.sh --uninstall
set -euo pipefail

[ "$(id -u)" = "0" ] || { echo "Lütfen root olarak çalıştırın (sudo -i)."; exit 1; }

if [ "${1:-}" = "--uninstall" ]; then
  systemctl disable --now upsite-agent.service 2>/dev/null || true
  rm -f /etc/systemd/system/upsite-agent.service
  systemctl daemon-reload
  rm -rf /opt/upsite-agent /etc/upsite-agent
  userdel upsite 2>/dev/null || true
  echo "UpSite ajanı kaldırıldı."
  exit 0
fi

if ! command -v python3 >/dev/null; then
  apt-get update -qq && apt-get install -y -qq python3 ca-certificates
fi

id upsite >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin upsite
install -d -m 755 /opt/upsite-agent
install -d -m 750 -o root -g upsite /etc/upsite-agent
if [ ! -s /etc/upsite-agent/token ]; then
  ( umask 027; python3 -c 'import secrets; print(secrets.token_hex(32))' > /etc/upsite-agent/token )
fi
chown root:upsite /etc/upsite-agent/token
chmod 640 /etc/upsite-agent/token

cat > /opt/upsite-agent/agent.py <<'UPSITE_AGENT_PY'
#!/usr/bin/env python3
"""UpSite Türkiye kontrol noktası ajanı.

Sunucuya (Cloudflare Worker) düzenli aralıklarla sorar, sırası gelen siteleri bu sunucunun bulunduğu yerden
(Türkiye) kontrol eder ve sonuçları geri gönderir. Dışarıdan bağlantı kabul etmez, yalnızca standart Python
kütüphanesini kullanır.

Hatalı alarm koruması: her turda bağımsız referans adresleri de yoklanır. Bu sunucunun kendi internet
bağlantısı gittiyse sonuçlar "net.ok = false" ile gönderilir ve sunucu onları hiç uygulamaz.

Ayarlar (ortam değişkenleri, isteğe bağlı):
  UPSITE_API         sunucu adresi (varsayılan https://upsite-api.alpp.workers.dev)
  UPSITE_TOKEN_FILE  erişim anahtarı dosyası (varsayılan /etc/upsite-agent/token)
  UPSITE_CANARIES    referans adresleri (virgülle; varsayılan Google, Cloudflare, Apple, türkiye.gov.tr)
"""

import json
import os
import socket
import ssl
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor

VERSION = "1.0"
API = os.environ.get("UPSITE_API", "https://upsite-api.alpp.workers.dev").rstrip("/")
TOKEN_FILE = os.environ.get("UPSITE_TOKEN_FILE", "/etc/upsite-agent/token")
USER_AGENT = "UpSite/2.0 (+https://alpp.studio/upsite/)"
WORKERS = 32
RETRY_WAIT_S = 2.0
# Kontrol noktasının kendi internetini sınamak için bağımsız adresler; biri yanıt verirse bağlantı var sayılır.
CANARIES = [u for u in os.environ.get("UPSITE_CANARIES", "").split(",") if u] or [
    "https://www.google.com/generate_204",
    "https://www.cloudflare.com/cdn-cgi/trace",
    "https://www.apple.com/library/test/success.html",
    "https://www.turkiye.gov.tr/",
]
CANARY_TTL_S = 60


def log(msg):
    print(time.strftime("%Y-%m-%d %H:%M:%S"), msg, flush=True)


class _NoBody(urllib.request.HTTPRedirectHandler):
    """Yönlendirmeleri izler (en fazla 10), urllib'in varsayılanı gibi."""
    max_redirections = 10


_ctx = ssl.create_default_context()
# Site kontrolleri ortamdaki vekil sunucu ayarlarını yok sayar: amaç bu sunucudan doğrudan erişimi ölçmek.
_opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoBody(), urllib.request.HTTPSHandler(context=_ctx))


def classify(exc):
    if isinstance(exc, (socket.timeout, TimeoutError)):
        return "timeout"
    if isinstance(exc, urllib.error.URLError):
        reason = exc.reason
        if isinstance(reason, (socket.timeout, TimeoutError)):
            return "timeout"
        if isinstance(reason, socket.gaierror):
            return "dns"
        if isinstance(reason, (ssl.SSLError, ssl.CertificateError)):
            return "tls"
        text = str(reason).lower()
        if "timed out" in text:
            return "timeout"
        if "certificate" in text or "ssl" in text or "tls" in text:
            return "tls"
        return "connect"
    if isinstance(exc, (ssl.SSLError, ssl.CertificateError)):
        return "tls"
    text = str(exc).lower()
    if "timed out" in text:
        return "timeout"
    return "connect"


def probe(url, timeout):
    """Siteyi bir kez yoklar: son yanıt 200–299 ise erişilebilir. Gövde okunmaz."""
    start = time.monotonic()
    req = urllib.request.Request(url, method="GET", headers={
        "User-Agent": USER_AGENT, "Accept": "text/html,*/*;q=0.8", "Cache-Control": "no-cache",
    })
    try:
        with _opener.open(req, timeout=timeout) as res:
            code = res.status
    except urllib.error.HTTPError as e:
        code = e.code
        e.close()
    except Exception as e:  # noqa: BLE001 — her hata bir sonuç
        return {"ok": False, "code": None, "error": classify(e), "ms": int((time.monotonic() - start) * 1000)}
    ok = 200 <= code < 300
    return {"ok": ok, "code": code, "error": None if ok else "http", "ms": int((time.monotonic() - start) * 1000)}


def resolve(url):
    """Alan adının bu sunucudaki çözümlemesi (ilk IP bağlanılan kabul edilir)."""
    try:
        parts = urllib.parse.urlsplit(url)
        port = parts.port or (443 if parts.scheme == "https" else 80)
        infos = socket.getaddrinfo(parts.hostname, port, type=socket.SOCK_STREAM)
    except Exception:  # noqa: BLE001
        return None
    ips = []
    for info in infos:
        ip = info[4][0]
        if ip not in ips:
            ips.append(ip)
    return ips[:8] or None


def check(job):
    """Sunucunun verdiği kurala göre: rounds tur × (1 + retries) deneme; başarılı olunca durur."""
    timeout = max(3, min(60, int(job.get("timeoutS", 15))))
    retries = max(0, min(5, int(job.get("retries", 0))))
    rounds = max(1, min(3, int(job.get("rounds", 1))))
    attempts = 0
    last = None
    for r in range(rounds):
        for a in range(retries + 1):
            if attempts:
                time.sleep(RETRY_WAIT_S)
            last = probe(job["url"], timeout)
            attempts += 1
            if last["ok"]:
                break
        if last["ok"]:
            break
    out = {"id": job["id"], "attempts": attempts, "ips": resolve(job["url"])}
    out.update(last)
    return out


_net = {"ok": None, "at": 0.0}
_net_lock = threading.Lock()


def net_ok(fresh=False):
    """Bu sunucunun internet bağlantısı var mı? Referans adreslerden biri herhangi bir HTTP yanıtı verirse evet."""
    with _net_lock:
        if not fresh and _net["ok"] is not None and time.monotonic() - _net["at"] < CANARY_TTL_S:
            return _net["ok"]
    ok = False
    for url in CANARIES:
        r = probe(url, 8)
        if r["code"] is not None:
            ok = True
            break
    with _net_lock:
        _net["ok"], _net["at"] = ok, time.monotonic()
    return ok


def api(method, path, token, body=None, timeout=30):
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(API + path, data=data, method=method, headers={
        "Authorization": "Bearer " + token, "Content-Type": "application/json",
        "X-Agent-Version": VERSION, "User-Agent": "UpSite-Agent/" + VERSION,
    })
    with urllib.request.urlopen(req, timeout=timeout, context=_ctx) as res:
        return json.loads(res.read().decode() or "{}")


def read_token():
    with open(TOKEN_FILE) as f:
        token = f.read().strip()
    if len(token) != 64 or any(c not in "0123456789abcdef" for c in token):
        raise SystemExit("Geçersiz anahtar dosyası: " + TOKEN_FILE)
    return token


def run_once(token, pool):
    """Bir tur: yokla, kontrol et, gönder. Bir sonraki yoklamaya kadar beklenecek süreyi döner."""
    if not net_ok():
        log("internet bağlantısı yok; sonuç gönderilmiyor")
        try:
            api("POST", "/v1/agent/hello", token, {"net": {"ok": False}}, timeout=10)
        except Exception:  # noqa: BLE001
            pass
        return 10
    res = api("GET", "/v1/agent/jobs", token)
    jobs = res.get("jobs") or []
    poll = max(5, min(60, int(res.get("pollS", 10))))
    if not jobs:
        return poll
    results = list(pool.map(check, jobs))
    failed = [r for r in results if not r["ok"]]
    # Başarısız kontrol varsa, kontrol sırasında bu sunucunun bağlantısı gitmiş olabilir: yeniden sına.
    ok = net_ok(fresh=True) if failed else True
    out = api("POST", "/v1/agent/results", token, {"net": {"ok": ok}, "results": results})
    log("%d site kontrol edildi, %d erişilemedi%s → kabul %s, değişiklik %s" % (
        len(results), len(failed), "" if ok else " (internet sorunu: gönderilmedi sayılır)",
        out.get("accepted"), out.get("changes")))
    return poll


def main():
    token = read_token()
    log("UpSite ajanı %s başladı → %s" % (VERSION, API))
    backoff = 5
    with ThreadPoolExecutor(max_workers=WORKERS) as pool:
        while True:
            try:
                wait = run_once(token, pool)
                backoff = 5
            except urllib.error.HTTPError as e:
                if e.code == 401:
                    log("sunucu anahtarı tanımıyor (401); parmak izinin sunucuya eklenmesi bekleniyor")
                    wait = 60
                else:
                    log("sunucu hatası: HTTP %s" % e.code)
                    wait = backoff
                    backoff = min(backoff * 2, 120)
            except Exception as e:  # noqa: BLE001
                log("hata: %r" % (e,))
                wait = backoff
                backoff = min(backoff * 2, 120)
            time.sleep(wait)


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "--once":
        # Elle deneme: tek tur çalıştırıp çıkar.
        with ThreadPoolExecutor(max_workers=WORKERS) as p:
            print(run_once(read_token(), p))
    else:
        main()
UPSITE_AGENT_PY
chmod 644 /opt/upsite-agent/agent.py
python3 -m py_compile /opt/upsite-agent/agent.py

cat > /etc/systemd/system/upsite-agent.service <<'SVC'
[Unit]
Description=UpSite Türkiye kontrol noktası
After=network-online.target
Wants=network-online.target

[Service]
User=upsite
Group=upsite
ExecStart=/usr/bin/python3 /opt/upsite-agent/agent.py
Restart=always
RestartSec=15
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
ReadOnlyPaths=/etc/upsite-agent
Environment=PYTHONDONTWRITEBYTECODE=1

[Install]
WantedBy=multi-user.target
SVC

systemctl daemon-reload
systemctl enable -q upsite-agent.service
systemctl restart upsite-agent.service

fp=$(tr -d '\n' < /etc/upsite-agent/token | sha256sum | cut -d' ' -f1)
echo
echo "Kurulum tamam. Ajan çalışıyor (durum: systemctl status upsite-agent, kayıtlar: journalctl -u upsite-agent -f)."
echo "Parmak izi (Claude'a bunu gönderin):  $fp"

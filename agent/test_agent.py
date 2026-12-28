"""Ajan testleri: yerel HTTP/HTTPS sunucularıyla yoklama, tekrar deneme, hata sınıfları, internet sınaması.
Çalıştırma: python3 -m unittest test_agent (alan adları için /etc/hosts'a site-up.example.com → 127.0.0.1 gerekir).
"""
import http.server
import os
import socket
import ssl
import subprocess
import tempfile
import threading
import time
import unittest

import agent


class Handler(http.server.BaseHTTPRequestHandler):
    hits = {}

    def log_message(self, *a):
        pass

    def do_GET(self):
        Handler.hits[self.path] = Handler.hits.get(self.path, 0) + 1
        if self.path == "/ok":
            self.send_response(200)
        elif self.path == "/down":
            self.send_response(503)
        elif self.path == "/redir":
            self.send_response(302)
            self.send_header("Location", "/ok")
        elif self.path == "/slow":
            time.sleep(4)
            self.send_response(200)
        elif self.path.startswith("/flaky"):
            # ilk 3 istek 500, sonra 200
            self.send_response(500 if Handler.hits[self.path] <= 3 else 200)
        elif self.path == "/ua":
            self.send_response(200 if self.headers.get("User-Agent", "").startswith("UpSite/") else 403)
        else:
            self.send_response(404)
        self.send_header("Content-Length", "0")
        self.end_headers()


def serve(port, tls=False):
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler)
    if tls:
        d = tempfile.mkdtemp()
        key, crt = os.path.join(d, "k.pem"), os.path.join(d, "c.pem")
        subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", crt,
                        "-days", "1", "-subj", "/CN=site-up.example.com"], check=True, capture_output=True)
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.load_cert_chain(crt, key)
        srv.socket = ctx.wrap_socket(srv.socket, server_side=True)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


class AgentTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.http = serve(18081)
        cls.https = serve(18443, tls=True)
        agent.RETRY_WAIT_S = 0.05
        cls.base = "http://site-up.example.com:18081"

    def test_probe_status_codes(self):
        self.assertEqual(agent.probe(self.base + "/ok", 5)["ok"], True)
        r = agent.probe(self.base + "/down", 5)
        self.assertEqual((r["ok"], r["code"], r["error"]), (False, 503, "http"))
        r = agent.probe(self.base + "/redir", 5)
        self.assertEqual((r["ok"], r["code"]), (True, 200))
        self.assertEqual(agent.probe(self.base + "/ua", 5)["code"], 200, "UpSite kullanıcı aracısı gönderiliyor")

    def test_probe_errors(self):
        r = agent.probe(self.base + "/slow", 1)
        self.assertEqual((r["ok"], r["error"]), (False, "timeout"))
        r = agent.probe("http://site-up.example.com:18099/", 3)
        self.assertEqual(r["error"], "connect")
        r = agent.probe("http://nonexistent-host.invalid/", 3)
        self.assertEqual(r["error"], "dns")
        r = agent.probe("https://site-up.example.com:18443/ok", 3)
        self.assertEqual((r["ok"], r["error"]), (False, "tls"), "kendinden imzalı sertifika reddedilir")

    def test_check_rounds_and_retries(self):
        r = agent.check({"id": "a", "url": self.base + "/down", "timeoutS": 5, "retries": 2, "rounds": 2})
        self.assertEqual((r["ok"], r["attempts"], r["code"]), (False, 6, 503))
        self.assertEqual(r["ips"], ["127.0.0.1"])
        r = agent.check({"id": "b", "url": self.base + "/flaky1", "timeoutS": 5, "retries": 2, "rounds": 2})
        self.assertEqual((r["ok"], r["attempts"]), (True, 4), "ilk tur başarısız, ikinci turun ilk denemesi başarılı")
        r = agent.check({"id": "c", "url": self.base + "/down", "timeoutS": 5, "retries": 0, "rounds": 1})
        self.assertEqual(r["attempts"], 1)

    def test_net_ok(self):
        agent.CANARIES = ["http://site-up.example.com:18099/", self.base + "/down"]
        self.assertTrue(agent.net_ok(fresh=True), "herhangi bir HTTP yanıtı (503 bile) bağlantı var demek")
        agent.CANARIES = ["http://site-up.example.com:18099/"]
        self.assertFalse(agent.net_ok(fresh=True))
        self.assertFalse(agent.net_ok(), "önbellekten")


if __name__ == "__main__":
    unittest.main()

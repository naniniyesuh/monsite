#!/usr/bin/env python3
"""UpSite: yeni sürümü App Store Connect'te hazırlayıp incelemeye gönderir (App Store Connect API).

Ne yapar (her adım yeniden çalıştırılabilir; var olanı günceller):
  1. 2.2 sürümünü bulur ya da oluşturur, "onaydan sonra otomatik yayınla" yapar
  2. Her dilde "Bu sürümdeki yenilikler" metnini yazar (tr → Türkçe, diğerleri → İngilizce)
  3. Derleme 2.2 (7) işlenene kadar bekler (en çok 40 dk), şifreleme beyanını yapar, sürüme ekler
  4. İncelemeye gönderir (--no-submit ile göndermez)

Anahtar: ~/.appstoreconnect/private_keys/AuthKey_<KEY_ID>.p8 (Uyku Sesleri'nde kullandığın anahtar).
  python3 Tools/asc_release.py --key-id <KEY_ID> --issuer <ISSUER_ID>
Anahtar klasöründe tek bir .p8 varsa --key-id gerekmez. Değerler ilk çalıştırmada
~/.appstoreconnect/upsite.json dosyasına yazılır; sonra yalnızca `python3 Tools/asc_release.py` yeter.
Ek paket gerekmez: imza sistemdeki openssl ile atılır.
"""
import argparse
import base64
import glob
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request

API = "https://api.appstoreconnect.apple.com"
BUNDLE_ID = "studio.alpp.monsite"
VERSION = "2.2"
BUILD = "7"
SAVED = os.path.expanduser("~/.appstoreconnect/upsite.json")

WHATS_NEW = {
    "tr": """• Site ayrıntısında, kontrol sırasında çözülen IP adresi. Birden fazla IP dönen sitelerde (ör. GSLB) son 7 günde hangi IP'nin ne oranda döndüğü de görünür.
• Bir site erişilemez olunca, sıklığı ne olursa olsun 30 saniyede bir kontrol edilir; düzeldiği an fark edilir. Bildirim yine yalnızca bir kez gelir.
• Daha az yanlış alarm: kesinti, kontrol iki tam tur üst üste başarısız olunca bildirilir.
• Site ayrıntısı artık son bilinen haliyle açılıyor; küçük görsel düzeltmeler.""",
    "en": """• Site details now show the IP address resolved during the check. For sites that return more than one IP (e.g. GSLB), you also see how often each IP was returned over the last 7 days.
• When a site goes down, it's checked every 30 seconds regardless of its interval, so recovery is noticed right away. You still get a single notification.
• Fewer false alarms: an outage is reported only after two full rounds of checks fail in a row.
• Site details open with the last known data; small visual fixes.""",
}


# ---------------------------------------------------------------- API

def der_to_raw(der):
    """openssl ASN.1 DER ECDSA imzası verir; JWT r || s ister (32'şer bayt)."""
    def read_int(buf, i):
        assert buf[i] == 0x02
        length = buf[i + 1]
        value = buf[i + 2:i + 2 + length]
        return value.lstrip(b"\0").rjust(32, b"\0"), i + 2 + length
    i = 2 if der[1] < 0x80 else 3
    r, i = read_int(der, i)
    s, _ = read_int(der, i)
    return r + s


def pretty_errors(text):
    try:
        return "\n".join(f"  {e.get('title')}: {e.get('detail')}" for e in json.loads(text)["errors"])
    except Exception:
        return text


class ASC:
    def __init__(self, key_id, issuer):
        self.key_id, self.issuer = key_id, issuer
        self.key_path = os.path.expanduser(f"~/.appstoreconnect/private_keys/AuthKey_{key_id}.p8")
        if not os.path.exists(self.key_path):
            sys.exit(f"Anahtar dosyası bulunamadı: {self.key_path}")
        self._token, self._token_time = None, 0

    def token(self):
        if self._token and time.time() - self._token_time < 900:
            return self._token
        b64 = lambda b: base64.urlsafe_b64encode(b).rstrip(b"=")
        header = b64(json.dumps({"alg": "ES256", "kid": self.key_id, "typ": "JWT"}).encode())
        now = int(time.time())
        payload = b64(json.dumps({"iss": self.issuer, "iat": now, "exp": now + 1100,
                                  "aud": "appstoreconnect-v1"}).encode())
        signing_input = header + b"." + payload
        der = subprocess.run(["openssl", "dgst", "-sha256", "-sign", self.key_path],
                             input=signing_input, capture_output=True, check=True).stdout
        self._token = (signing_input + b"." + b64(der_to_raw(der))).decode()
        self._token_time = time.time()
        return self._token

    def call(self, method, path, body=None):
        url = path if path.startswith("http") else API + path
        data = json.dumps(body).encode() if body is not None else None
        for attempt in range(5):
            req = urllib.request.Request(url, data=data, method=method, headers={
                "Authorization": "Bearer " + self.token(), "Content-Type": "application/json"})
            try:
                with urllib.request.urlopen(req, timeout=120) as resp:
                    raw = resp.read()
                    return json.loads(raw) if raw else {}
            except urllib.error.HTTPError as e:
                text = e.read().decode(errors="replace")
                if e.code in (429, 500, 502, 503) and attempt < 4:
                    time.sleep(5 * (attempt + 1))
                    continue
                raise SystemExit(f"\n{method} {path} → {e.code}\n{pretty_errors(text)}")
            except urllib.error.URLError:
                if attempt < 4:
                    time.sleep(5)
                    continue
                raise

    def get(self, path):
        return self.call("GET", path)

    def all(self, path):
        items, url = [], path
        while url:
            page = self.get(url)
            items += page.get("data", [])
            url = page.get("links", {}).get("next")
        return items

    def post(self, path, body):
        return self.call("POST", path, body)

    def patch(self, path, body):
        return self.call("PATCH", path, body)


def rel(kind, ident):
    return {"data": {"type": kind, "id": ident}}


# ---------------------------------------------------------------- adımlar

def find_app(asc):
    apps = asc.get(f"/v1/apps?filter[bundleId]={BUNDLE_ID}")["data"]
    if not apps:
        sys.exit(f"App Store Connect'te {BUNDLE_ID} paket kimliğiyle bir uygulama bulunamadı.")
    app = apps[0]
    print(f"Uygulama: {app['attributes']['name']} ({app['id']})")
    return app


def version_for(asc, app_id):
    versions = asc.all(f"/v1/apps/{app_id}/appStoreVersions?filter[platform]=IOS")
    same = next((v for v in versions if v["attributes"]["versionString"] == VERSION), None)
    if same:
        state = same["attributes"].get("appVersionState") or same["attributes"].get("appStoreState")
        print(f"• Sürüm {VERSION} zaten var, durumu: {state}")
        return same, state
    editable = {"PREPARE_FOR_SUBMISSION", "DEVELOPER_REJECTED", "REJECTED", "METADATA_REJECTED", "INVALID_BINARY"}
    version = next((v for v in versions
                    if editable & {v["attributes"].get("appStoreState"), v["attributes"].get("appVersionState")}), None)
    if version is None:
        version = asc.post("/v1/appStoreVersions", {"data": {
            "type": "appStoreVersions",
            "attributes": {"platform": "IOS", "versionString": VERSION, "releaseType": "AFTER_APPROVAL"},
            "relationships": {"app": rel("apps", app_id)}}})["data"]
        print(f"✓ Sürüm {VERSION} oluşturuldu")
    else:
        asc.patch(f"/v1/appStoreVersions/{version['id']}", {"data": {
            "type": "appStoreVersions", "id": version["id"],
            "attributes": {"versionString": VERSION, "releaseType": "AFTER_APPROVAL"}}})
        print(f"✓ Düzenlenebilir sürüm {VERSION} olarak ayarlandı")
    return version, "PREPARE_FOR_SUBMISSION"


def set_whats_new(asc, version):
    locs = asc.all(f"/v1/appStoreVersions/{version['id']}/appStoreVersionLocalizations")
    for loc in locs:
        locale = loc["attributes"]["locale"]
        text = WHATS_NEW["tr" if locale.lower().startswith("tr") else "en"]
        asc.patch(f"/v1/appStoreVersionLocalizations/{loc['id']}", {"data": {
            "type": "appStoreVersionLocalizations", "id": loc["id"], "attributes": {"whatsNew": text}}})
    print(f"✓ Yenilikler metni: {', '.join(l['attributes']['locale'] for l in locs)}")


def wait_for_build(asc, app_id, minutes=40):
    deadline = time.time() + minutes * 60
    shown = None
    while True:
        builds = asc.get(f"/v1/builds?filter[app]={app_id}&filter[version]={BUILD}"
                         f"&filter[preReleaseVersion.version]={VERSION}")["data"]
        if builds:
            state = builds[0]["attributes"]["processingState"]
            if state == "VALID":
                print(f"✓ Derleme {VERSION} ({BUILD}) işlendi")
                return builds[0]
            if state in ("FAILED", "INVALID"):
                sys.exit(f"Derleme {VERSION} ({BUILD}) Apple tarafında reddedildi: {state}. E-postanı kontrol et.")
        else:
            state = "henüz görünmüyor"
        if state != shown:
            print(f"• Derleme {VERSION} ({BUILD}): {state} — bekleniyor (Apple'ın işlemesi 10–30 dk sürebilir)")
            shown = state
        if time.time() > deadline:
            sys.exit("Derleme hâlâ hazır değil. Biraz sonra betiği yeniden çalıştır; kaldığı yerden devam eder.")
        time.sleep(60)


def attach_build(asc, version, build):
    if build["attributes"].get("usesNonExemptEncryption") is None:
        asc.patch(f"/v1/builds/{build['id']}", {"data": {
            "type": "builds", "id": build["id"], "attributes": {"usesNonExemptEncryption": False}}})
        print("✓ Şifreleme beyanı: standart dışı şifreleme yok")
    asc.patch(f"/v1/appStoreVersions/{version['id']}/relationships/build", rel("builds", build["id"]))
    print(f"✓ Derleme sürüme eklendi")


def submit(asc, app_id, version):
    open_states = {"READY_FOR_REVIEW"}
    subs = asc.all(f"/v1/reviewSubmissions?filter[app]={app_id}&filter[platform]=IOS")
    busy = [s for s in subs if s["attributes"].get("state") in ("WAITING_FOR_REVIEW", "IN_REVIEW", "UNRESOLVED_ISSUES")]
    for s in busy:
        items = asc.all(f"/v1/reviewSubmissions/{s['id']}/items?include=appStoreVersion")
        if any(i.get("relationships", {}).get("appStoreVersion", {}).get("data", {}).get("id") == version["id"]
               for i in items):
            print(f"• Sürüm {VERSION} zaten incelemede ({s['attributes']['state']}).")
            return
    sub = next((s for s in subs if s["attributes"].get("state") in open_states), None)
    if sub is None:
        sub = asc.post("/v1/reviewSubmissions", {"data": {
            "type": "reviewSubmissions", "attributes": {"platform": "IOS"},
            "relationships": {"app": rel("apps", app_id)}}})["data"]
    items = asc.all(f"/v1/reviewSubmissions/{sub['id']}/items?include=appStoreVersion")
    if not any(i.get("relationships", {}).get("appStoreVersion", {}).get("data", {}).get("id") == version["id"]
               for i in items):
        asc.post("/v1/reviewSubmissionItems", {"data": {
            "type": "reviewSubmissionItems",
            "relationships": {"reviewSubmission": rel("reviewSubmissions", sub["id"]),
                              "appStoreVersion": rel("appStoreVersions", version["id"])}}})
    asc.patch(f"/v1/reviewSubmissions/{sub['id']}", {"data": {
        "type": "reviewSubmissions", "id": sub["id"], "attributes": {"submitted": True}}})
    print(f"✓ Sürüm {VERSION} ({BUILD}) incelemeye gönderildi. Onaylanınca otomatik yayınlanır.")


# ---------------------------------------------------------------- giriş

def credentials(args):
    saved = {}
    if os.path.exists(SAVED):
        with open(SAVED) as f:
            saved = json.load(f)
    key_id = args.key_id or os.environ.get("ASC_KEY_ID") or saved.get("key_id")
    issuer = args.issuer or os.environ.get("ASC_ISSUER_ID") or saved.get("issuer")
    if not key_id:
        keys = glob.glob(os.path.expanduser("~/.appstoreconnect/private_keys/AuthKey_*.p8"))
        if len(keys) == 1:
            key_id = os.path.basename(keys[0])[len("AuthKey_"):-len(".p8")]
    if not (key_id and issuer):
        sys.exit("--key-id ve --issuer gerekli (Uyku Sesleri'nde Tools/appstore.py'ye verdiğin değerler;\n"
                 "App Store Connect > Kullanıcılar ve Erişim > Entegrasyonlar > App Store Connect API).")
    if {"key_id": key_id, "issuer": issuer} != saved:
        os.makedirs(os.path.dirname(SAVED), exist_ok=True)
        with open(SAVED, "w") as f:
            json.dump({"key_id": key_id, "issuer": issuer}, f)
        os.chmod(SAVED, 0o600)
    return key_id, issuer


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--key-id")
    parser.add_argument("--issuer")
    parser.add_argument("--no-submit", action="store_true", help="incelemeye gönderme")
    args = parser.parse_args()

    asc = ASC(*credentials(args))
    app = find_app(asc)
    version, state = version_for(asc, app["id"])
    if state not in ("PREPARE_FOR_SUBMISSION", "DEVELOPER_REJECTED", "REJECTED", "METADATA_REJECTED", "INVALID_BINARY"):
        print("Bu sürüm artık düzenlenemiyor; yapılacak bir şey yok.")
        return
    set_whats_new(asc, version)
    build = wait_for_build(asc, app["id"])
    attach_build(asc, version, build)
    if args.no_submit:
        print("\n--no-submit: incelemeye gönderilmedi. Sürüm sayfasında 'İncelemeye Ekle' ile gönderebilirsin.")
        return
    submit(asc, app["id"], version)


if __name__ == "__main__":
    main()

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

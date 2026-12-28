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

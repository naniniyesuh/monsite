#!/usr/bin/env bash
# install.sh'yi üretir: agent.py kurulum betiğinin içine gömülür (tek dosya, tek komut).
set -euo pipefail
cd "$(dirname "$0")"
grep -q '^UPSITE_AGENT_PY$' agent.py && { echo "agent.py ayraç satırını içeremez"; exit 1; }
cat install.head.sh agent.py install.tail.sh > install.sh
chmod 755 install.sh
bash -n install.sh
echo "install.sh hazır ($(wc -c < install.sh) bayt)"

#!/usr/bin/env bash
# PitchPulse server setup for Ubuntu. Run as root:  bash setup.sh yourname.duckdns.org
set -euo pipefail
DOMAIN="${1:-}"
[[ "$DOMAIN" =~ ^[A-Za-z0-9.-]+\.[A-Za-z]{2,}$ ]] || { echo "Add your web address:  bash setup.sh yourname.duckdns.org"; exit 1; }
RAW=https://raw.githubusercontent.com/mohammedpatel4554-ui/pitchpulse/main

# a little swap space, as the small server has 512 MB of memory
if ! swapon --show | grep -q .; then
  fallocate -l 1G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
  echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

export DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a
apt-get update -q
apt-get install -yq nodejs caddy curl
[ "$(node -p 'parseInt(process.versions.node)')" -ge 18 ] || { echo "Node is too old. Rebuild the server with Ubuntu 24.04 or newer."; exit 1; }

mkdir -p /opt/pitchpulse
curl -fsSL "$RAW/worker.js" -o /opt/pitchpulse/worker.mjs
curl -fsSL "$RAW/server.mjs" -o /opt/pitchpulse/server.mjs

if [ ! -f /etc/pitchpulse.env ]; then
  echo
  echo "Paste each key and press Enter. Nothing shows as you paste. Press Enter to skip one."
  : > /etc/pitchpulse.env
  chmod 600 /etc/pitchpulse.env
  for name in APIF_KEY BSD_KEY YT_KEY GUARDIAN_KEY; do
    read -rsp "$name: " value < /dev/tty; echo
    value="$(printf '%s' "$value" | tr -cd 'A-Za-z0-9._-')"
    echo "$name=$value" >> /etc/pitchpulse.env
  done
fi

cat > /etc/systemd/system/pitchpulse.service <<EOF
[Unit]
Description=PitchPulse
After=network-online.target
Wants=network-online.target

[Service]
EnvironmentFile=/etc/pitchpulse.env
ExecStart=$(command -v node) /opt/pitchpulse/server.mjs
Restart=always
DynamicUser=yes

[Install]
WantedBy=multi-user.target
EOF

# Caddy adds https by itself and compresses the data
cat > /etc/caddy/Caddyfile <<EOF
$DOMAIN {
	encode gzip
	reverse_proxy 127.0.0.1:8787
}
EOF

systemctl daemon-reload
systemctl enable pitchpulse caddy >/dev/null
systemctl restart pitchpulse caddy
sleep 3
echo
systemctl is-active --quiet pitchpulse && systemctl is-active --quiet caddy && echo "Done. Open https://$DOMAIN/health" || echo "Something did not start. Run:  journalctl -u pitchpulse -u caddy -n 30"

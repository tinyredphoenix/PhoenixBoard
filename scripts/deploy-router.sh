#!/bin/sh
# Deploy built dist/ static UI + optional rpcd helpers to an OpenWrt router.
# Uses plain ssh/tar pipes so it works on OpenWrt Dropbear without sftp-server.
# Usage: ROUTER=192.168.1.1 ./scripts/deploy-router.sh

set -eu

ROUTER="${ROUTER:-192.168.1.1}"
ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"

if [ ! -d "$ROOT_DIR/dist" ]; then
  echo "dist/ missing — run 'npm run build' first." >&2
  exit 1
fi

echo "Deploying PhoenixBoard static UI to root@${ROUTER}:/www/phoenixboard/ ..."
ssh "root@${ROUTER}" "mkdir -p /www/phoenixboard /usr/libexec/rpcd /usr/share/rpcd/acl.d && rm -rf /www/phoenixboard/assets"
tar -C "$ROOT_DIR/dist" -cf - . | ssh "root@${ROUTER}" "tar -C /www/phoenixboard -xf - && touch /www/phoenixboard/index.html"

echo "Installing default-page redirect helper (/www/untangled-home.html -> /phoenixboard/)..."
ssh "root@${ROUTER}" "cat > /www/untangled-home.html" <<'EOF'
<!doctype html><meta http-equiv="refresh" content="0; url=/phoenixboard/"><a href="/phoenixboard/">PhoenixBoard</a>
EOF

echo "Installing rpcd helpers & ACLs (untangled.json, phoenixboard-extras.json, phoenixboard.jiotv, phoenixboard.lan)..."
ssh "root@${ROUTER}" "cat > /usr/share/rpcd/acl.d/untangled.json" < "$ROOT_DIR/openwrt/files/usr/share/rpcd/acl.d/untangled.json"
ssh "root@${ROUTER}" "cat > /usr/share/rpcd/acl.d/phoenixboard-extras.json" < "$ROOT_DIR/openwrt/extras/phoenixboard-extras.json"
ssh "root@${ROUTER}" "cat > /usr/libexec/rpcd/phoenixboard.jiotv && chmod +x /usr/libexec/rpcd/phoenixboard.jiotv" < "$ROOT_DIR/openwrt/extras/jiotv/phoenixboard.jiotv"
ssh "root@${ROUTER}" "cat > /usr/libexec/rpcd/phoenixboard.lan && chmod +x /usr/libexec/rpcd/phoenixboard.lan" < "$ROOT_DIR/openwrt/extras/lan/phoenixboard.lan"

ssh "root@${ROUTER}" "uci -q set uhttpd.main.ubus_prefix='/ubus' && uci -q commit uhttpd && /etc/init.d/rpcd restart && /etc/init.d/uhttpd reload"

echo "Done! Open http://${ROUTER}/phoenixboard/ (or https://${ROUTER}/phoenixboard/)"

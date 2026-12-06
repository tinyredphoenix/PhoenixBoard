#!/bin/sh
# Deploy built dist/ static UI + optional rpcd helpers to an OpenWrt router.
# Usage: ROUTER=192.168.1.1 ./scripts/deploy-router.sh

set -eu

ROUTER="${ROUTER:-192.168.1.1}"
ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"

if [ ! -d "$ROOT_DIR/dist" ]; then
  echo "dist/ missing — run 'npm run build' first." >&2
  exit 1
fi

echo "Deploying static UI to root@${ROUTER}:/www/untangled/ ..."
ssh "root@${ROUTER}" "mkdir -p /www/untangled /usr/libexec/rpcd /usr/share/rpcd/acl.d"
tar -C "$ROOT_DIR/dist" -cf - . | ssh "root@${ROUTER}" "tar -C /www/untangled -xf - && touch /www/untangled/index.html"

echo "Installing rpcd helpers & ACLs (untangled core ACL, phoenixboard.jiotv, usteer ACL)..."
scp "$ROOT_DIR/openwrt/files/usr/share/rpcd/acl.d/untangled.json" "root@${ROUTER}:/usr/share/rpcd/acl.d/untangled.json"
scp "$ROOT_DIR/openwrt/extras/phoenixboard-extras.json" "root@${ROUTER}:/usr/share/rpcd/acl.d/phoenixboard-extras.json"
scp "$ROOT_DIR/openwrt/extras/jiotv/phoenixboard.jiotv" "root@${ROUTER}:/usr/libexec/rpcd/phoenixboard.jiotv"
ssh "root@${ROUTER}" "chmod +x /usr/libexec/rpcd/phoenixboard.jiotv && uci -q set uhttpd.main.ubus_prefix='/ubus' && uci -q commit uhttpd && /etc/init.d/rpcd restart && /etc/init.d/uhttpd reload"

echo "Done! Open http://${ROUTER}/untangled/"

#!/bin/sh
# Invoked only inside the disposable systemd container by qualify-native-upgrade.sh.
set -eu
[ "${ZELAVIS_PROVISIONING_DISPOSABLE:-}" = 1 ] && [ -e /.dockerenv ] || exit 2
FROM=$ZELAVIS_NATIVE_FROM
TO=$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' /workspace/packages/zelavis/package.json | head -1)
TO=${ZELAVIS_QUALIFY_CANDIDATE_VERSION:-$TO}
[ "$FROM" != "$TO" ] || { echo "The candidate still has the version of its source. Set ZELAVIS_QUALIFY_CANDIDATE_VERSION."; exit 2; }
NUMBER=${FROM##*.}
cd /opt
node_version=$(sed -n 's/.*"nodeVersion": "\([^"]*\)".*/\1/p' /workspace/distribution/release.json)
case "$(uname -m)" in aarch64) architecture=arm64 ;; x86_64) architecture=x64 ;; *) exit 2 ;; esac
archive="node-v$node_version-linux-$architecture.tar.gz"
mkdir -p /opt/prepared/runtime /opt/npm-project
curl -fsSL "https://nodejs.org/dist/v$node_version/$archive" -o "$archive"
curl -fsSL "https://nodejs.org/dist/v$node_version/SHASUMS256.txt" -o SHASUMS256.txt
sed -n "/ $archive\$/p" SHASUMS256.txt > node.sha256
sha256sum -c node.sha256 >/dev/null
tar --no-same-owner -xzf "$archive" -C /opt/prepared/runtime
mv "/opt/prepared/runtime/node-v$node_version-linux-$architecture" /opt/prepared/runtime/node
NODE=/opt/prepared/runtime/node/bin/node
printf '{"private":true}\n' > /opt/npm-project/package.json
"$NODE" /opt/prepared/runtime/node/lib/node_modules/npm/bin/npm-cli.js install --prefix /opt/npm-project --registry=https://registry.npmjs.org --ignore-scripts --omit=dev --no-audit --no-fund "zelavis@$FROM" >/dev/null
mv /opt/npm-project/node_modules/zelavis /opt/prepared/platform
mv /opt/npm-project/node_modules /opt/prepared/platform/node_modules
ln -s .. /opt/prepared/platform/node_modules/zelavis
"$NODE" /opt/prepared/platform/dist/cli.js install --from-npm /opt/prepared --public > /opt/installation.log 2>&1 || { sed '/token:/d' /opt/installation.log; exit 1; }
ready() { for _ in $(seq 1 120); do curl -fsS --max-time 2 http://127.0.0.1:3000/zelavis/api/v1/auth/bootstrap >/dev/null 2>&1 && return 0; sleep 1; done; return 1; }
check() { "/opt/zelavis/current/runtime/node/bin/node" --disable-warning=ExperimentalWarning /workspace/distribution/scripts/qualify-native-upgrade.mjs "$1" "$FROM" "$TO"; }
back() { "/opt/zelavis/current/runtime/node/bin/node" /opt/zelavis/current/platform/dist/cli.js install --from-release "/opt/zelavis/releases/$FROM" --allow-downgrade --installed-by script "$@" > /opt/back.log 2>&1; }
ready
"/opt/zelavis/current/runtime/node/bin/node" /workspace/zelavis-services/wordpress/scripts/check-wordpress-provisioning.mjs claim
check create

if [ "$NUMBER" -lt 16 ]; then
  # No persistent host yet: the documented route is one run of the installer, which restarts the Platform.
  check install
  ready
  check unlocked
  if [ "$NUMBER" -lt 15 ]; then
    # A later update removes a release this old, also while a Project still waits for its upgrade.
    rm -rf "/opt/zelavis/releases/$FROM"
    check unreadable
    sh /opt/zelavis/current/platform/dist/installation-assets/install.sh --version 2.0.0-alpha.42 --stage-only > /opt/stage.log 2>&1 || { tail -20 /opt/stage.log; exit 1; }
  fi
  check upgrade
  check upgraded
  systemctl restart zelavis.service
  ready
  check upgraded
  exit 0
fi

check interrupt-candidate
check held
check interrupt-host
ready
check held
check update
check held
systemctl restart zelavis.service
ready
check held

if [ "$NUMBER" -ge 26 ]; then
  back --live || { sed '/token:/d' /opt/back.log | tail -20; exit 1; }
  ready
  check returned
  check held
  check update
  check held
else
  # Installers before alpha.26 cannot read the receipt every later release writes, so no later release returns to them.
  if back --live; then echo "FAIL: returned to $FROM, which this gate records as impossible; qualify that rollback instead"; exit 1; fi
  check held
  printf 'PASS: returning to %s is refused by its own installer; the Platform and its Projects keep running.\n' "$FROM"
fi
if back; then echo "FAIL: the installer replaced the running release with one that cannot read its Projects"; exit 1; fi
grep -q "cannot read this Platform's Projects" /opt/back.log || { sed '/token:/d' /opt/back.log | tail -5; exit 1; }
check held
check upgrade
check upgraded
if back --live; then echo "FAIL: went back to a release that cannot run an upgraded Project"; exit 1; fi
check upgraded
systemctl restart zelavis.service
ready
check upgraded

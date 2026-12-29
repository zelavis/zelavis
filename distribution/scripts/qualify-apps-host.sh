#!/bin/sh
# Installs the packaged Platform and runs each app's own check on it. Invoked only inside the disposable
# systemd container by qualify-apps.sh.
set -eu
[ "${ZELAVIS_PROVISIONING_DISPOSABLE:-}" = 1 ] && [ -e /.dockerenv ] || exit 2
if [ "${ZELAVIS_QUALIFY_NATIVE:-}" = 1 ]; then
  if [ -n "${ZELAVIS_PROVISIONING_FROM_NPM:-}${ZELAVIS_QUALIFY_UPDATE:-}${ZELAVIS_QUALIFY_APPS:-}${ZELAVIS_QUALIFY_CANDIDATE_VERSION:-}${ZELAVIS_QUALIFY_AGENT_NEXT_VERSION:-}" ]; then
    printf 'FAIL: release:qualify:native forbids conflicting provisioning, app selection, or update overrides.\n' >&2
    exit 1
  fi
fi
cd /opt
node_version=$(sed -n 's/.*"nodeVersion": "\([^"]*\)".*/\1/p' /workspace/distribution/release.json)
case "$(uname -m)" in aarch64) architecture=arm64 ;; x86_64) architecture=x64 ;; *) exit 2 ;; esac
archive="node-v$node_version-linux-$architecture.tar.gz"
mkdir -p /opt/prepared/runtime /opt/npm-project
curl -fsSL --retry 4 --retry-connrefused "https://nodejs.org/dist/v$node_version/$archive" -o "$archive"
curl -fsSL --retry 4 --retry-connrefused "https://nodejs.org/dist/v$node_version/SHASUMS256.txt" -o SHASUMS256.txt
sed -n "/ $archive\$/p" SHASUMS256.txt > node.sha256
test -s node.sha256
sha256sum -c node.sha256
tar --no-same-owner -xzf "$archive" -C /opt/prepared/runtime
mv "/opt/prepared/runtime/node-v$node_version-linux-$architecture" /opt/prepared/runtime/node
NODE=/opt/prepared/runtime/node/bin/node
NPM=/opt/prepared/runtime/node/lib/node_modules/npm/bin/npm-cli.js
printf '{"private":true}\n' > /opt/npm-project/package.json
package=/input/zelavis.tgz
if [ -n "${ZELAVIS_PROVISIONING_FROM_NPM:-}" ]; then package="zelavis@$ZELAVIS_PROVISIONING_FROM_NPM"; fi
"$NODE" "$NPM" install --prefix /opt/npm-project --registry=https://registry.npmjs.org --ignore-scripts --omit=dev --no-audit --no-fund "$package"
mv /opt/npm-project/node_modules/zelavis /opt/prepared/platform
mv /opt/npm-project/node_modules /opt/prepared/platform/node_modules
ln -s .. /opt/prepared/platform/node_modules/zelavis
# The previous release is installed with explicitly public management access;
# the candidate fresh install must qualify the private default.
management_exposure=
if [ -n "${ZELAVIS_PROVISIONING_FROM_NPM:-}" ]; then management_exposure=--public; fi
"$NODE" /opt/prepared/platform/dist/cli.js install --from-npm /opt/prepared $management_exposure > /opt/installation.log 2>&1 || { sed '/First-run bootstrap token:/d' /opt/installation.log; exit 1; }
NODE=/opt/zelavis/current/runtime/node/bin/node
SCRIPTS=/workspace/distribution/scripts
# The apps named, or every app that has a check.
apps="${ZELAVIS_QUALIFY_APPS:-$(cd /workspace/zelavis-services && for check in */scripts/check-*-provisioning.mjs; do printf '%s ' "${check%%/*}"; done)}"
# Runs a check as the Platform's own account.
unprivileged() { runuser -u zelavis -- env ZELAVIS_PROVISIONING_DISPOSABLE=1 ZELAVIS_QUALIFY_UPDATE="${ZELAVIS_QUALIFY_UPDATE:-}" "$NODE" "$@"; }
app_check() { unprivileged "/workspace/zelavis-services/$1/scripts/check-$1-provisioning.mjs" "$2"; }
ready() {
  for attempt in $(seq 1 60); do
    if curl -fsS --max-time 2 http://127.0.0.1:3000/zelavis/api/v1/auth/bootstrap >/dev/null; then return 0; fi
    sleep 1
  done
  printf 'FAIL: the Platform did not answer within a minute.\n'; return 1
}
# Runs one phase of an app's check while the Platform is stopped, then starts the Platform again.
offline() {
  systemctl stop zelavis.service zelavis.socket
  app_check "$1" "$2"
  systemctl start zelavis.socket zelavis.service
  ready
}
if [ -z "${ZELAVIS_PROVISIONING_FROM_NPM:-}" ]; then
  mkdir -p /etc/systemd/system/zelavis.service.d
  printf '[Service]\nEnvironment=ZELAVIS_OFFICIAL_SERVICES_DIR=/workspace/zelavis-services\n' > /etc/systemd/system/zelavis.service.d/qualification.conf
  systemctl daemon-reload
  systemctl restart zelavis.service
fi
if [ -f /input/candidate-registry/index.json ]; then
  sh /workspace/distribution/scripts/lib/candidate-registry-host.sh
  systemctl daemon-reload
  systemctl restart zelavis.service
fi
ready
systemctl is-active zelavis-host-agent.service zelavis.service
if [ -z "${ZELAVIS_PROVISIONING_FROM_NPM:-}" ]; then
  systemctl is-active zelavis-traefik.service
  systemctl is-enabled zelavis-traefik.service
  for attempt in $(seq 1 30); do
    if curl -fsS --max-time 2 http://127.0.0.1/zelavis/ >/dev/null; then break; fi
    sleep 1
  done
  server_ip=$(hostname -I | awk '{print $1}')
  curl -fsS --noproxy '*' --max-time 10 "http://$server_ip/zelavis/" >/dev/null
  if curl -fsS --noproxy '*' --max-time 2 "http://$server_ip:3000/zelavis/" >/dev/null 2>&1; then
    printf 'FAIL: the default management listener must be private.\n'; exit 1
  fi
  printf 'PASS: production IP ingress via Traefik; default management listener stays private.\n'
  # Exercise the installed operation as the root Agent, then read as the
  # actual proxy account. Never activate this test generation.
  edge_dir=/var/lib/zelavis/edge/traefik
  stage=/opt/zelavis/current/operations/zelavis.edge-stage/v1/artifact
  for material in original replacement; do
    sh "$stage" --generation qualification --cert-name qualification --cert-pem chain --key-pem "$material"
    key="$edge_dir/certs/qualification.key"
    test "$(stat -c '%U:%G:%a' "$key")" = root:zelavis:640
    test "$(runuser -u zelavis -- cat "$key")" = "$material"
    if runuser -u nobody -- test -r "$key"; then exit 1; fi
  done
  rm "$key" "$edge_dir/certs/qualification.crt"
  rmdir "$edge_dir/generations/qualification"
  printf 'PASS: the proxy can read initial and replacement keys, unrelated users cannot.\n'
fi
stat -c '%U:%G %a %n' /opt/zelavis/host-agent/agent /opt/zelavis/host-agent/agent/token /opt/zelavis/host-agent/agent/agent.sock
"$NODE" "$SCRIPTS/check-installation.mjs" claim
chown zelavis:zelavis /var/lib/zelavis/qualification-session
unprivileged "$SCRIPTS/check-installation.mjs" authority
printf 'deb [trusted=yes] http://127.0.0.1:9 unavailable main\n' > /etc/apt/sources.list.d/zelavis-cancel.list
unprivileged "$SCRIPTS/check-installation.mjs" cancel
rm /etc/apt/sources.list.d/zelavis-cancel.list

# A stopped Project upgrades its recipe, then a running one does without stopping. WordPress keeps running:
# the update and handover gates below use it as the app that must not notice them.
qualify_wordpress() {
  app_check wordpress create
  offline wordpress seed-upgrade
  if [ -n "${ZELAVIS_QUALIFY_UPDATE:-}" ]; then app_check wordpress start-historical; return; fi
  app_check wordpress upgrade
  app_check wordpress stop
  offline wordpress seed-live
  app_check wordpress start-historical
  app_check wordpress live-upgrade
}
# Every other app: create, then upgrade the running Project's recipe under traffic. Stopped once it has qualified:
# the server is a small one (2 CPUs, 4 GiB) and every managed app also runs its Zelavis integration host, so
# seven at once starve the Platform (OOM, timed-out handover).
qualify_app() {
  app_check "$1" create
  for round in $(seq 1 "$2"); do
    app_check "$1" stop
    offline "$1" seed
    app_check "$1" live-upgrade
  done
  app_check "$1" stop
}
for app in $apps; do
  case "$app" in
    wordpress) continue ;;
    # The cheapest app takes three rounds: a request dropped while Caddy reloads happened about once in four
    # runs before reloads held the ingress.
    dokuwiki) qualify_app "$app" 3 ;;
    *) qualify_app "$app" 1 ;;
  esac
done
# Last, because it stays up for what follows.
case " $apps " in *" wordpress "*) wordpress=yes; qualify_wordpress ;; *) wordpress= ;; esac
handover=
if [ -n "${ZELAVIS_QUALIFY_UPDATE:-}" ]; then
  "$NODE" "$SCRIPTS/qualify-installed-update.mjs"
elif [ -n "$wordpress" ] && [ -z "${ZELAVIS_PROVISIONING_FROM_NPM:-}" ]; then
  handover=yes
  "$NODE" "$SCRIPTS/qualify-runtime-handover.mjs"
fi
systemctl restart zelavis.service
ready
if [ -n "$handover" ]; then "$NODE" "$SCRIPTS/qualify-runtime-handover.mjs" cleanup; fi
if [ -n "$wordpress" ]; then app_check wordpress verify-preview; fi
unprivileged "$SCRIPTS/check-installation.mjs" authority
/opt/zelavis/current/bin/zelavis doctor --json
# Prove complete removal restores a policy that normal host maintenance can use.
/opt/zelavis/current/bin/zelavis uninstall --all --confirm DELETE-ALL-ZELAVIS-DATA
[ ! -e /usr/sbin/policy-rc.d.zelavis-owner ]
[ ! -e /usr/sbin/policy-rc.d.zelavis-original ]
[ ! -e /opt/zelavis ]
printf 'PASS: packaged installation, %s and complete uninstall.\n' "$apps"

#!/bin/bash
# Run as root only on a disposable Linux host with a staged, sealed Zelavis release.
# Uses that release's private Node and local shared libraries. No pulls or KVM.
set -euo pipefail
umask 077
version=${1:-}
[[ $EUID = 0 && $(uname -s) = Linux && $version =~ ^[0-9]+\.[0-9]+\.[0-9]+([-+][A-Za-z0-9.-]+)?$ ]] || {
  echo "Expected root on disposable Linux and one installed version." >&2
  exit 1
}
engine=/opt/zelavis/releases/$version
node=$engine/runtime/node/bin/node
tests=$(cd "$(dirname "$0")/../../packages/zelavis/test" && pwd)
[[ -f $engine/runtime-artifact.json && -x $node ]] || exit 1
getent group zelavis >/dev/null
work=$(mktemp -d /var/lib/zelavis-qualification.XXXXXXXX)
image=zelavis-http-qualification:${work##*.}
image=${image,,}
cleanup() {
  if [[ -n ${updated:-} ]]; then docker image rm "$image-next" >/dev/null; fi
  if [[ -n ${created:-} ]]; then docker image rm "$image" >/dev/null; fi
  if [[ -n ${installed:-} ]]; then rm -f -- "$installed"; fi
  rm -rf -- "$work"
}
trap cleanup EXIT
mkdir "$work"/{rootfs,node_modules,test}
ln -s "$engine/platform" "$work/node_modules/zelavis"
ln -s "$engine/platform/node_modules/effect" "$work/node_modules/effect"
ln -s "$engine/platform/dist" "$work/dist"
ln -s "$engine/platform/services" "$work/services"
cp "$tests"/{_signed-operation,docker-project-runtime.test,linux-project-isolation.test}.mjs "$work/test/"
# Build the small HTTP fixture from the same trusted bytes already on this host.
cp "$node" "$work/rootfs/node"
ldd "$node" | awk '/=> \// { print $3 } /^[[:space:]]*\// { print $1 }' |
  while read -r library; do cp -L --parents "$library" "$work/rootfs/"; done
cat > "$work/rootfs/server.cjs" <<'JS'
const fs = require("node:fs");
const counter = "/data/count";
if (fs.existsSync("/data")) {
  const count = fs.existsSync(counter) ? Number(fs.readFileSync(counter)) : 0;
  fs.writeFileSync(counter, String(count + 1));
}
require("node:http").createServer((request, response) => {
  const os = require("node:os");
  const count = fs.existsSync(counter) ? fs.readFileSync(counter) : "";
  response.end([os.hostname(), Object.keys(os.networkInterfaces()).join(","), count].join(":"));
}).listen(8080);
JS
chmod 0755 "$work/rootfs" "$work/rootfs/node"
chmod 0644 "$work/rootfs/server.cjs"
chmod -R a+rX "$work/rootfs"
tar -C "$work/rootfs" -cf - . | docker image import --change 'CMD ["/node","/server.cjs"]' - "$image"
created=yes
digest=$(docker image inspect --format '{{index .RepoDigests 0}}' "$image")
printf '\n// update\n' >> "$work/rootfs/server.cjs"
tar -C "$work/rootfs" -cf - . | docker image import --change 'CMD ["/node","/server.cjs"]' - "$image-next"
updated=yes
next=$(docker image inspect --format '{{index .RepoDigests 0}}' "$image-next")
cat > "$work/server.mjs" <<'JS'
import { createServer } from "node:http";
import { existsSync } from "node:fs";
if (existsSync("/etc/shadow") || existsSync("/opt/zelavis/http")) throw Error("Unexpected host access");
process.once("SIGTERM", () => process.exit(0));
createServer((req,res) => res.end("private:" + process.getuid())).listen({ fd: 3 });
JS
printf "\n// fixture %s\n" "${work##*.}" >> "$work/server.mjs"
module=$(sha256sum "$work/server.mjs" | cut -c1-64)
mkdir -p -m 0755 /opt/zelavis/http
if [[ ! -e /opt/zelavis/http/$module.mjs ]]; then
  installed=/opt/zelavis/http/$module.mjs
  install -m 0644 "$work/server.mjs" "$installed"
fi
for test in docker-project-runtime linux-project-isolation; do
  systemd-run --quiet --collect --wait --pipe --working-directory="$work" \
    -p Delegate=yes -p User=root -p Group=zelavis -p NoNewPrivileges=yes -p PrivateTmp=yes -p UMask=0027 \
    --setenv=ZELAVIS_TEST_HTTP_NEXT="$next" --setenv=ZELAVIS_TEST_HTTP_MODULE="$module" --setenv=ZELAVIS_QUALIFY_LINUX=1 --setenv=ZELAVIS_TEST_HTTP_IMAGE="$digest" \
    "$node" "test/$test.test.mjs"
done

#!/bin/bash
# Prepare one immutable local profile from the selected, root-owned system engine.
set -euo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin LC_ALL=C DEBIAN_FRONTEND=noninteractive
unset NODE_OPTIONS NODE_PATH
umask 022
die() { echo "Firecracker: $*" >&2; exit 1; }
trusted() {
  [[ -e $1 && ! -L $1 && $(stat -c %u "$1") == 0 && -z $(find "$1" -maxdepth 0 -perm /022 -print) ]] ||
    die "Unsafe or missing root-owned path $1"
}
release_source=/opt/zelavis/current
if [[ $# -eq 2 && $1 == --release ]]; then
  release_source=$2
elif [[ $# -ne 0 ]]; then
  die 'Usage: prepare.sh [--release /opt/zelavis/releases/<version>]'
fi
[[ $EUID == 0 && $(uname -sm) == 'Linux x86_64' && -c /dev/kvm && -f /sys/fs/cgroup/cgroup.controllers ]] ||
  die 'Requires root, Linux x86_64, KVM and cgroup v2.'
[[ -z $(find /dev/kvm -perm -002 -print) ]] || die 'Unsafe /dev/kvm permissions.'
: <>/dev/kvm
systemctl show-environment >/dev/null 2>&1 || die 'Requires an active systemd system manager.'
systemctl is-active --quiet zelavis-host-agent.service || die 'Start the system host Agent first.'
getent group zelavis >/dev/null
trusted /etc/zelavis
trusted /opt/zelavis
trusted /opt/zelavis/releases
engine=$(readlink -e "$release_source")
version=${engine##*/}
[[ $engine == /opt/zelavis/releases/"$version" && $version =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[A-Za-z0-9.-]+)?$ ]] || die 'Unexpected system engine.'
trusted "$engine"
platform=$engine/platform
units=$platform/dist/installation-assets/firecracker
node=$engine/runtime/node/bin/node
trusted "$platform"
trusted "$node"
trusted "$engine/operations/zelavis.firecracker-project/v1/artifact"
trusted "$platform/dist/adapters/firecracker/_guest.js"
[[ $("$node" -p 'require(process.argv[1]).version' "$platform/package.json") == "$version" ]] || die 'Engine version mismatch.'
app=$("$node" -p 'require(process.argv[1]).version' "$platform/services/zelavis-app/package.json")
[[ $app =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[A-Za-z0-9.-]+)?$ ]] || die 'Invalid App version.'
base=/etc/zelavis/firecracker
if [[ ! -e $base ]]; then mkdir -m 0755 "$base"; fi
trusted "$base"
exec 9<"$base"
flock -w 30 9
target=$base/$version
sums() { sha256sum firecracker jailer vmlinux rootfs.ext4 VERSION APP_VERSION; }
if [[ -e $target || -L $target ]]; then
  trusted "$target"
  cd "$target"
  for file in firecracker jailer vmlinux rootfs.ext4 VERSION APP_VERSION SHA256SUMS; do
    trusted "$file"
    [[ -f $file ]] || die "Invalid $file"
  done
  [[ -x firecracker && -x jailer && $(cat VERSION) == "$version" && $(cat APP_VERSION) == "$app" ]] &&
    sums | cmp - SHA256SUMS || die 'Existing profile differs. Preserving it for administrator review.'
  echo "Verified $target"
  exit 0
fi
. /etc/os-release
[[ ${ID:-} == ubuntu && ${VERSION_CODENAME:-} == noble ]] || die 'Automatic guest assembly currently supports Ubuntu 24.04.'
avail_kb=$(df -Pk "$base" | awk 'NR==2 { print $4 }')
[[ $avail_kb =~ ^[0-9]+$ && $avail_kb -ge 4194304 ]] || die 'Requires at least 4 GiB of free disk space under /etc/zelavis/firecracker.'
if ! command -v setfacl >/dev/null || ! command -v curl >/dev/null || ! command -v debootstrap >/dev/null || ! command -v mke2fs >/dev/null; then
  apt-get --error-on=any update 9<&-
  apt-get install -y --no-install-recommends --no-remove acl curl debootstrap e2fsprogs 9<&-
fi
work=$(mktemp -d "$base/.build.XXXXXXXX")
trap 'rm -rf --one-file-system -- "$work"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
cd "$work"
mkdir profile
fetch() {
  curl -q --proto '=https' --proto-redir '=https' -fsSL --retry 2 --max-time 300 --max-filesize 268435456 "$1" -o "$2" 9<&-
  echo "$3  $2" | sha256sum -c -
}
fetch https://github.com/firecracker-microvm/firecracker/releases/download/v1.19.0/firecracker-v1.19.0-x86_64.tgz fc.tgz \
  400ed33374acad0ab938d0462bfcc4b86a972ea0ae36c8caaab2cf9dc9df5d4a
fetch https://s3.amazonaws.com/spec.ccfc.min/firecracker-ci/20261216-389b9d58e0cc-0/x86_64/vmlinux-6.18.65 profile/vmlinux \
  7f8ba4d0787cdd4167530c686a041943b999afc1157eaf558240541a679f1030
for binary in firecracker jailer; do
  tar -xOzf fc.tgz "release-v1.19.0-x86_64/$binary-v1.19.0-x86_64" > "profile/$binary"
  chmod 0755 "profile/$binary"
done
guest=$work/guest
debootstrap --force-check-gpg --keyring=/usr/share/keyrings/ubuntu-archive-keyring.gpg --variant=minbase --include=systemd-sysv,udev,socat,libstdc++6 --components=main,universe noble "$guest" https://archive.ubuntu.com/ubuntu 9<&-
# Apply the distro security pocket before freezing the read-only filesystem.
printf 'deb https://security.ubuntu.com/ubuntu noble-security main universe\n' > "$guest/etc/apt/sources.list.d/security.list"
printf '#!/bin/sh\nexit 101\n' > "$guest/usr/sbin/policy-rc.d"
chmod 0755 "$guest/usr/sbin/policy-rc.d"
chroot "$guest" apt-get -q --error-on=any update 9<&-
chroot "$guest" apt-get -qy --no-install-recommends --no-remove upgrade 9<&-
chroot "$guest" apt-get clean 9<&-
rm -rf "$guest/var/lib/apt/lists"
chroot "$guest" useradd --system --user-group --home-dir /var/lib/zelavis/guest --shell /usr/sbin/nologin zelavis-guest
mkdir -p "$guest"/{opt/zelavis-guest/node_modules,var/lib/zelavis/guest}
install -D -m 0755 "$node" "$guest/opt/zelavis-guest/bin/node"
cp -a "$platform" "$guest/opt/zelavis-guest/node_modules/zelavis"
install -m 0644 "$units"/{var-lib-zelavis-guest.mount,zelavis-guest.service,zelavis-vsock@.service} "$guest/etc/systemd/system/"
systemctl --root="$guest" enable zelavis-guest.service
: > "$guest/etc/machine-id"
printf 'zelavis-guest\n' > "$guest/etc/hostname"
rm -f "$guest/var/lib/systemd/random-seed" "$guest/etc/resolv.conf"
printf 'tmpfs /tmp tmpfs mode=1777,nosuid,nodev 0 0\n' > "$guest/etc/fstab"
cd profile
truncate -s 2G rootfs.ext4
mke2fs -q -t ext4 -F -d "$guest" rootfs.ext4
printf '%s\n' "$version" > VERSION
printf '%s\n' "$app" > APP_VERSION
sums > SHA256SUMS
sha256sum --strict --status -c SHA256SUMS
mv -Tn "$work/profile" "$target"
[[ ! -e $work/profile ]] || die 'Concurrent profile installation.'
echo "Prepared $target"

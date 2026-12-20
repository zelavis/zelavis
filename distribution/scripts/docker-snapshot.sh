#!/bin/bash
# Root operator utility. Encrypt a cold snapshot to stdout or stage one from stdin.
# Use the same lock as the signed storage operation. Never touch live data.
set -euo pipefail
export PATH=/usr/bin:/bin LC_ALL=C
unset TAR_OPTIONS
umask 077
die() { echo "$1" >&2; exit 1; }
usage='Usage: docker-snapshot.sh export PROJECT AGE_RECIPIENT >file.age | import PROJECT IDENTITY_FILE TRUSTED_SHA256 <file.age'
[[ $EUID = 0 && $(uname -s) = Linux && $# -ge 3 ]] || die "$usage"
action=$1 project=$2
[[ $project =~ ^[a-z0-9]+(-[a-z0-9]+)*$ && ${#project} -le 256 ]] || die 'Invalid Project id.'
key=$(printf '%s' "$project:0" | sha256sum | cut -c1-32)
state=/var/lib/zelavis-docker
root=$state/$key
private() { [[ -d $1 && ! -L $1 && $(stat -c '%u:%a' "$1") = 0:700 ]]; }
valid() { [[ -d $1 && ! -L $1 && $(stat -c '%u:%g' "$1") = 65532:65532 ]]; }
private "$state" || die 'Missing Docker storage authority.'
exec 9>"$state/${key:0:2}.lock"
flock -w 20 9 || die 'Storage busy.'
private "$root" && [[ -f $root/identity && ! -L $root/identity && $(cat "$root/identity") = "$project" ]] ||
  die 'Restore the Project identity first.'
running=$(env -i PATH="$PATH" HOME=/var/empty docker --host unix:///var/run/docker.sock container ls -aq --filter "name=^/zelavis-http-$key$")
[[ -z $running ]] || die 'Stop the Project before archiving or staging a snapshot.'
# Drop all privilege after entering the otherwise inaccessible snapshot directory.
as_project() {
  setpriv --reuid=65532 --regid=65532 --clear-groups --no-new-privs --bounding-set=-all -- "$@"
}
case "$action" in
  export)
    [[ $# = 3 && ! -t 1 && $3 =~ ^age1[a-z0-9]+$ ]] || die "$usage"
    valid "$root/snapshot" || die 'Take a local snapshot first.'
    (cd "$root/snapshot"
     printf 'zelavis-docker-v1 %s\n' "$key"
     as_project tar --one-file-system -cf - .) | age -r "$3"
    ;;
  import)
    [[ $# = 4 && ! -t 0 && $4 =~ ^[0-9a-f]{64}$ && -f $3 ]] || die "$usage"
    if [[ -e $root/snapshot || -L $root/snapshot ]]; then valid "$root/snapshot" || die 'Invalid local snapshot.'; fi
    stage=$(mktemp -d "$root/import.XXXXXXXX")
    trap 'rm -rf --one-file-system -- "$stage"' EXIT
    cat > "$stage/archive.age"
    [[ $(sha256sum "$stage/archive.age" | cut -c1-64) = "$4" ]] || die 'Archive checksum mismatch.'
    install -d -o 65532 -g 65532 -m 0700 "$stage/snapshot"
    age -d -i "$3" "$stage/archive.age" | (
      IFS= read -r header
      [[ $header = "zelavis-docker-v1 $key" ]] || die 'Archive belongs to a different Project.'
      cd "$stage/snapshot"
      as_project tar --no-same-owner --no-same-permissions --ignore-zeros -xf -
    )
    valid "$stage/snapshot" || die 'Invalid restored snapshot.'
    sync -f "$stage"
    if [[ -d $root/snapshot ]]; then mv --exchange -T "$stage/snapshot" "$root/snapshot"
    else mv -T "$stage/snapshot" "$root/snapshot"; fi
    sync -f "$root"
    echo 'Staged snapshot. The normal confirmed restore is still required.' >&2
    ;;
  *) die "$usage" ;;
esac

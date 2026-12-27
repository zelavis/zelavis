#!/usr/bin/env bash
# Release gate: native Zelavis Projects made by published releases, taken onto the packed candidate and back. Each source
# release is installed from npm in its own disposable Debian/systemd container, makes its own Projects and data, and is
# updated by its own updater (or, before the persistent host existed, by the installer). One source per published record,
# lock or data shape; ZELAVIS_NATIVE_SOURCES="2.0.0-alpha.30 2.0.0-alpha.47" qualifies others.
set -euo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
IMAGE="${ZELAVIS_PROVISIONING_IMAGE:-zelavis-systemd-test}"
# alpha.8:  no engine lock, no persistent host; the first release whose own installer completes on a clean server.
# alpha.15: the last of those.
# alpha.17: an engine lock in the Project's files only.          alpha.18: also in its record.
# alpha.42: the last with data format 2.   alpha.44: format 4.   alpha.47: the current format, still with a recipe.
SOURCES="${ZELAVIS_NATIVE_SOURCES:-2.0.0-alpha.47 2.0.0-alpha.17 2.0.0-alpha.42 2.0.0-alpha.15 2.0.0-alpha.44 2.0.0-alpha.18 2.0.0-alpha.8}"
# A published release keeps its own limits (alpha.17 gives a Project 15 seconds to start), so its guest needs room: one at
# once for each 4 GiB Docker has, three at most.
memory=$(docker info --format '{{.MemTotal}}')
JOBS=$((memory / 4294967296)); JOBS=$((JOBS < 1 ? 1 : JOBS > 3 ? 3 : JOBS)); JOBS="${ZELAVIS_NATIVE_JOBS:-$JOBS}"
STAGE=$(mktemp -d "${TMPDIR:-/tmp}/zelavis-native-upgrade.XXXXXX")
RUN="zelavis-native-upgrade-$(basename "$STAGE" | tr '[:upper:].' '[:lower:]-')"
cleanup() {
  local containers
  containers=$(docker ps -aq --filter "label=zelavis.qualification=$RUN")
  if [[ -n "$containers" ]]; then
    if [[ -n "${ZELAVIS_HARNESS_KEEP:-}" ]]; then printf 'Kept the containers labelled %s\n' "$RUN" >&2
    else printf '%s\n' "$containers" | xargs docker rm -fv >/dev/null; fi
  fi
  rm -rf "$STAGE"
}
trap cleanup EXIT
docker build -q -t "$IMAGE" -f "$REPO_ROOT/distribution/scripts/Dockerfile.systemd" "$REPO_ROOT/distribution/scripts" >/dev/null
(cd "$REPO_ROOT" && pnpm --filter zelavis pack --pack-destination "$STAGE" >/dev/null)
mv "$STAGE"/zelavis-*.tgz "$STAGE/zelavis.tgz"

qualify() {
  local source="$1" container="$RUN-${1##*.}" log="$STAGE/$1.log" code=0
  {
    # The data is a volume, as on a server: a rename inside an image layer is not one a real disk refuses.
    docker run -d --name "$container" --label "zelavis.qualification=$RUN" --memory 4g --memory-swap 4g --privileged --cgroupns=private --tmpfs /run --tmpfs /run/lock \
      -v /var/lib/zelavis \
      --mount "type=bind,source=$REPO_ROOT,target=/workspace,readonly" --mount "type=bind,source=$STAGE,target=/input,readonly" \
      -e ZELAVIS_PROVISIONING_DISPOSABLE=1 -e "ZELAVIS_NATIVE_FROM=$source" \
      -e "ZELAVIS_QUALIFY_CANDIDATE_VERSION=${ZELAVIS_QUALIFY_CANDIDATE_VERSION:-}" "$IMAGE" /sbin/init >/dev/null
    for _ in $(seq 1 60); do
      state=$(docker exec "$container" systemctl is-system-running 2>/dev/null || true)
      [[ "$state" == running || "$state" == degraded ]] && break
      sleep 1
    done
    docker exec "$container" sh /workspace/distribution/scripts/qualify-native-upgrade-host.sh || {
      code=$?
      docker exec "$container" sh -c 'journalctl -u zelavis.service -u zelavis-agent.service -n 200 --no-pager | grep -v "bootstrap token" | tail -60' || true
    }
  } > "$log" 2>&1 || code=1
  [[ -n "${ZELAVIS_HARNESS_KEEP:-}" ]] || docker rm -fv "$container" >/dev/null 2>&1 || true
  sed "s/^/[$source] /" "$log"
  return "$code"
}

# At most JOBS sources at once; every one runs to its end, so one failure does not hide another.
failed=()
running=()
collect() {
  local entry="${running[0]}"
  running=("${running[@]:1}")
  wait "${entry%% *}" || failed+=("${entry#* }")
}
for source in $SOURCES; do
  [[ ${#running[@]} -lt $JOBS ]] || collect
  qualify "$source" &
  running+=("$! $source")
done
while [[ ${#running[@]} -gt 0 ]]; do collect; done
if [[ ${#failed[@]} -gt 0 ]]; then printf 'FAIL: native Projects from %s\n' "${failed[*]}" >&2; exit 1; fi
printf 'PASS: native Projects from %s keep their data and engine through the update, its interruption and rollback, and their own upgrade.\n' "$SOURCES"

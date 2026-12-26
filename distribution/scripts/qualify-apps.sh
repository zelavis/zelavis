#!/usr/bin/env bash
# Installs the packed Platform on a disposable server and qualifies apps on it: `qualify-apps.sh joomla drupal`, or
# every app when none is named. Each app's check is its own (zelavis-services/<app>/scripts/check-<app>-provisioning.mjs);
# with WordPress, the Platform handover and rollback run too. Builds must already have passed. All host mutations
# happen inside disposable Debian/systemd.
set -euo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
if (($#)); then ZELAVIS_QUALIFY_APPS="$*"; fi
if [[ "${ZELAVIS_QUALIFY_NATIVE:-}" == 1 ]]; then
  for override in ZELAVIS_PROVISIONING_FROM_NPM ZELAVIS_QUALIFY_UPDATE ZELAVIS_QUALIFY_APPS ZELAVIS_QUALIFY_CANDIDATE_VERSION ZELAVIS_QUALIFY_AGENT_NEXT_VERSION; do
    if [[ -n "${!override:-}" ]]; then
      printf 'FAIL: release:qualify:native forbids override %s.\n' "$override" >&2
      exit 1
    fi
  done
fi
every_app=$(cd "$REPO_ROOT/zelavis-services" && for check in */scripts/check-*-provisioning.mjs; do printf '%s ' "${check%%/*}"; done)
APPS="${ZELAVIS_QUALIFY_APPS:-$every_app}"
for app in $APPS; do
  if [[ " $every_app " != *" $app "* ]]; then printf 'FAIL: no check for the app %s. Known: %s\n' "$app" "$every_app" >&2; exit 1; fi
done
# A published release predates apps this checkout adds; the update gate watches WordPress.
if [[ -n "${ZELAVIS_QUALIFY_UPDATE:-}" && "$APPS" != wordpress ]]; then printf 'FAIL: the update gate runs with wordpress only.\n' >&2; exit 1; fi
IMAGE="${ZELAVIS_PROVISIONING_IMAGE:-zelavis-systemd-test}"
STAGE=$(mktemp -d "${TMPDIR:-/tmp}/zelavis-apps-qualification.XXXXXX")
CONTAINER="zelavis-apps-qualification-$(basename "$STAGE")"
# ZELAVIS_HARNESS_KEEP=1 leaves a failed run's container behind for inspection (docker exec into it, then docker rm -f it).
failed=no
cleanup() {
  if [[ "$failed" == yes && -n "${ZELAVIS_HARNESS_KEEP:-}" ]]; then printf 'Kept the failed container: %s\n' "$CONTAINER" >&2; else docker rm -f "$CONTAINER" >/dev/null 2>&1 || true; fi
  rm -rf "$STAGE"
}
trap cleanup EXIT
if [[ -z "${ZELAVIS_PROVISIONING_IMAGE:-}" ]]; then
  docker build ${ZELAVIS_HARNESS_DOCKER_PLATFORM:+--platform "$ZELAVIS_HARNESS_DOCKER_PLATFORM"} -t "$IMAGE" -f "$REPO_ROOT/distribution/scripts/Dockerfile.systemd" "$REPO_ROOT/distribution/scripts"
fi
if [[ -z "${ZELAVIS_PROVISIONING_FROM_NPM:-}" || "${ZELAVIS_QUALIFY_UPDATE:-}" == local ]]; then
  (cd "$REPO_ROOT" && pnpm --filter zelavis pack --pack-destination "$STAGE")
  mv "$STAGE"/zelavis-*.tgz "$STAGE/zelavis.tgz"
fi
if [[ "${ZELAVIS_QUALIFY_UPDATE:-}" == local ]]; then
  node "$REPO_ROOT/distribution/scripts/lib/candidate-registry.mjs" "$REPO_ROOT" "$STAGE/candidate-registry"
fi
# Qualify cold starts on a small server instead of borrowing every Mac core.
docker run -d ${ZELAVIS_HARNESS_DOCKER_PLATFORM:+--platform "$ZELAVIS_HARNESS_DOCKER_PLATFORM"} --name "$CONTAINER" --cpus 2 --memory 4g --memory-swap 4g --privileged --cgroupns=private --tmpfs /run --tmpfs /run/lock \
  --mount "type=bind,source=$REPO_ROOT,target=/workspace,readonly" \
  --mount "type=bind,source=$STAGE,target=/input,readonly" \
  -e ZELAVIS_PROVISIONING_DISPOSABLE=1 -e "ZELAVIS_QUALIFY_NATIVE=${ZELAVIS_QUALIFY_NATIVE:-}" -e "ZELAVIS_PROVISIONING_FROM_NPM=${ZELAVIS_PROVISIONING_FROM_NPM:-}" \
  -e "ZELAVIS_QUALIFY_UPDATE=${ZELAVIS_QUALIFY_UPDATE:-}" -e "ZELAVIS_QUALIFY_APPS=${ZELAVIS_QUALIFY_APPS:-}" \
  -e "ZELAVIS_QUALIFY_CANDIDATE_VERSION=${ZELAVIS_QUALIFY_CANDIDATE_VERSION:-}" \
  -e "ZELAVIS_QUALIFY_AGENT_NEXT_VERSION=${ZELAVIS_QUALIFY_AGENT_NEXT_VERSION:-}" \
  "$IMAGE" /sbin/init >/dev/null
# Init needs a moment to establish its cgroup hierarchy. Bounded readiness, no host service changes.
for attempt in $(seq 1 60); do
  state=$(docker exec "$CONTAINER" systemctl is-system-running 2>/dev/null || true)
  [[ "$state" == running || "$state" == degraded ]] && break
  sleep 1
done
if ! docker exec "$CONTAINER" sh /workspace/distribution/scripts/qualify-apps-host.sh; then
  docker exec "$CONTAINER" sh -c 'journalctl -u zelavis.service -u zelavis-agent.service -u zelavis-host-agent.service -n 400 --no-pager | grep -v php_invoke | tail -80' || true
  failed=yes
  exit 1
fi
if [[ -n "${ZELAVIS_UPDATE_PROOF:-}" ]]; then
  docker cp "$CONTAINER:/tmp/zelavis-update-proof.json" "$ZELAVIS_UPDATE_PROOF"
fi

#!/bin/sh
# Fail-closed startup guard for Pacemaker-managed Zelavis Platform HA nodes.
# Refuses startup BEFORE Zelavis can open or bootstrap an empty SQLite store.
set -eu

DATA_DIR="${ZELAVIS_HA_DATA_DIR:-}"
EXPECTED_ID="${ZELAVIS_HA_INSTALLATION_ID:-}"
MASTER_KEY_FILE="${ZELAVIS_HA_MASTER_KEY_FILE:-}"
EXPECTED_FP="${ZELAVIS_HA_MASTER_FINGERPRINT:-}"

if [ -z "$DATA_DIR" ] || [ -z "$EXPECTED_ID" ] || [ -z "$MASTER_KEY_FILE" ] || [ -z "$EXPECTED_FP" ]; then
  echo "zelavis-ha-preflight: missing required ZELAVIS_HA_* environment variables" >&2
  exit 1
fi

if [ -L "$DATA_DIR" ] || [ ! -d "$DATA_DIR" ]; then
  echo "zelavis-ha-preflight: data directory must be a regular directory: $DATA_DIR" >&2
  exit 1
fi

if ! mountpoint -q "$DATA_DIR"; then
  echo "zelavis-ha-preflight: data directory is not a mounted volume: $DATA_DIR" >&2
  exit 1
fi

if [ -L "$DATA_DIR/.zelavis-ha-installation-id" ] || [ ! -f "$DATA_DIR/.zelavis-ha-installation-id" ]; then
  echo "zelavis-ha-preflight: missing installation ID marker; refusing empty storage bootstrap" >&2
  exit 1
fi

ACTUAL_ID=$(tr -d '\r\n' < "$DATA_DIR/.zelavis-ha-installation-id")
if [ "$ACTUAL_ID" != "$EXPECTED_ID" ]; then
  echo "zelavis-ha-preflight: installation ID mismatch" >&2
  exit 1
fi

if [ -L "$DATA_DIR/system/zelavis.sqlite" ] || [ ! -f "$DATA_DIR/system/zelavis.sqlite" ]; then
  echo "zelavis-ha-preflight: missing existing System Store; refusing fresh store creation" >&2
  exit 1
fi

if [ -L "$MASTER_KEY_FILE" ] || [ ! -f "$MASTER_KEY_FILE" ] || [ ! -r "$MASTER_KEY_FILE" ] || [ ! -s "$MASTER_KEY_FILE" ]; then
  echo "zelavis-ha-preflight: master secret missing, symlinked, or unreadable" >&2
  exit 1
fi

KEY_MODE=$(ls -ld "$MASTER_KEY_FILE" | awk '{print substr($1, 1, 10)}')
case "$KEY_MODE" in
  -r--------|-rw-------) ;;
  *)
    echo "zelavis-ha-preflight: master secret must have owner-only permissions (0600 or 0400)" >&2
    exit 1
    ;;
esac

SECRET=$(tr -d '\r\n' < "$MASTER_KEY_FILE")
if [ "${#SECRET}" -lt 16 ]; then
  echo "zelavis-ha-preflight: master secret is empty or malformed" >&2
  exit 1
fi

if command -v sha256sum >/dev/null 2>&1; then
  ACTUAL_FP=$(printf 'zelavis.master-secret.fingerprint.v1\000%s' "$SECRET" | sha256sum | awk '{print $1}')
elif command -v shasum >/dev/null 2>&1; then
  ACTUAL_FP=$(printf 'zelavis.master-secret.fingerprint.v1\000%s' "$SECRET" | shasum -a 256 | awk '{print $1}')
else
  echo "zelavis-ha-preflight: neither sha256sum nor shasum is available to verify master secret fingerprint" >&2
  exit 1
fi

if [ "$ACTUAL_FP" != "$EXPECTED_FP" ]; then
  echo "zelavis-ha-preflight: master secret fingerprint mismatch" >&2
  exit 1
fi

exit 0

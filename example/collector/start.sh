#!/bin/sh
# Starts the collector. New spans are refused only while less than
# ARCHIVE_RESERVE_PERCENT of the archive's volume is free (5 unless .env says
# otherwise), and nothing is deleted. The key the collector hashes ids with is
# made anew at each start unless .env sets ID_HASH_KEY; it is never written to
# the archive. Without ARCHIVE_TOKEN in .env, the archive's route takes a
# token made at each start, which nobody holds: it serves no one.
set -eu
cd "$(dirname "$0")"
set -a
[ -f .env ] && . ./.env
set +a
archive="${ARCHIVE_DIR:-./archive}"
reserve="${ARCHIVE_RESERVE_PERCENT:-5}"
case "$reserve" in
  ''|*[!0-9]*) echo "start.sh: ARCHIVE_RESERVE_PERCENT must be a whole number of percent" >&2; exit 1 ;;
esac
[ "$reserve" -ge 1 ] && [ "$reserve" -le 50 ] || { echo "start.sh: ARCHIVE_RESERVE_PERCENT must be from 1 to 50" >&2; exit 1; }
export ARCHIVE_RESERVE_PERCENT="$reserve"
if [ -z "${ID_HASH_KEY:-}" ]; then
  ID_HASH_KEY=$(od -An -tx1 -N32 /dev/urandom | tr -d ' \n')
  export ID_HASH_KEY
fi
case "$ID_HASH_KEY" in
  *[!0-9a-f]*) echo "start.sh: ID_HASH_KEY must be lowercase hex" >&2; exit 1 ;;
esac
[ "${#ID_HASH_KEY}" -ge 32 ] || { echo "start.sh: ID_HASH_KEY must be 32 hex digits or more" >&2; exit 1; }
if [ -z "${ARCHIVE_TOKEN:-}" ]; then
  ARCHIVE_TOKEN=$(od -An -tx1 -N32 /dev/urandom | tr -d ' \n')
  export ARCHIVE_TOKEN
  route="served to no one (no ARCHIVE_TOKEN in .env)"
else
  route="served to ARCHIVE_TOKEN's holder"
fi
case "$ARCHIVE_TOKEN" in
  *[!A-Za-z0-9._~-]*) echo "start.sh: ARCHIVE_TOKEN may hold letters, digits and . _ ~ - only" >&2; exit 1 ;;
esac
[ "${#ARCHIVE_TOKEN}" -ge 32 ] || { echo "start.sh: ARCHIVE_TOKEN must be 32 characters or more" >&2; exit 1; }
[ "$ARCHIVE_TOKEN" != "${COLLECTOR_TOKEN:-}" ] || { echo "start.sh: ARCHIVE_TOKEN must not be COLLECTOR_TOKEN, which participants hold" >&2; exit 1; }
echo "Archive in $archive: new spans refused while under $reserve% of its volume is free; $route"
exec docker compose up -d "$@"

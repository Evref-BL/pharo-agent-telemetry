#!/bin/sh
# Watches the archive's volume. While less than ARCHIVE_RESERVE_PERCENT of it
# is free, the file /guard/full makes Caddy refuse new spans, so the volume
# never fills: nothing taken is lost, and nothing is deleted. It also writes
# /guard/volume.json, the volume's size and what is used and free, in bytes,
# which the archive's route serves so that the import warns long before.
set -eu
reserve="${ARCHIVE_RESERVE_PERCENT:-5}"
while :; do
  # Size, used and available, in 1024-byte blocks.
  set -- $(df -Pk /archive | awk 'NR == 2 { print $2, $3, $4 }')
  if [ $(($3 * 100)) -lt $(($1 * reserve)) ]; then
    touch /guard/full
  else
    rm -f /guard/full
  fi
  printf '{"size":%s,"used":%s,"free":%s,"reservePercent":%s}\n' $(($1 * 1024)) $(($2 * 1024)) $(($3 * 1024)) "$reserve" > /guard/volume.json.new
  mv /guard/volume.json.new /guard/volume.json
  sleep "${GUARD_INTERVAL:-30}"
done

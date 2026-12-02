#!/bin/sh
# TASK-1184 E-13 r9 (OD-W7-65; F-E13-12 / F-E6-7), lab only: runs in the valkey container BEFORE valkey-server.
# A hard power-off can leave the newest AOF incr file with a bad tail (zero-filled block, partial command). Valkey then
# refuses to start ("Bad file format reading the append only file ...") and the pod crash-loops, leaving its shard without a
# replica. Here: if the multi-part AOF does not check clean, keep a copy of what will be cut (on the same volume, under
# /data/aof-repair/), let valkey-check-aof --fix truncate the LAST incr file to its last valid command, and log the bytes cut.
# Only the last incr file is ever touched: a fault anywhere else stops the pod (exit 1) instead of losing data silently.
# usage: aof-repair.sh [dir=/data/appendonlydir]
set -eu
D=${1:-/data/appendonlydir}
M=$(ls "$D"/*.manifest 2>/dev/null | head -n 1 || true)
[ -n "$M" ] || { echo "aof-repair: no AOF manifest in $D (fresh volume): nothing to check"; exit 0; }
if out=$(valkey-check-aof "$M" 2>&1); then
  echo "aof-repair: AOF clean ($(echo "$out" | tail -n 1))"; exit 0
fi
echo "aof-repair: valkey-check-aof reported a problem:"; echo "$out" | tail -n 5
last=$(awk '$0 ~ /type i/ { for (i = 1; i < NF; i++) if ($i == "file") f = $(i + 1) } END { print f }' "$M")
[ -n "$last" ] && [ -f "$D/$last" ] || { echo "aof-repair: ERROR no incr file in the manifest: not repairing"; exit 1; }
case "$out" in *"$last"*) ;; *) echo "aof-repair: ERROR the fault is not in the last incr file $last: not repairing"; exit 1;; esac
R=/data/aof-repair; mkdir -p "$R"; ts=$(date -u +%Y%m%dT%H%M%SZ)
before=$(wc -c < "$D/$last"); cp "$D/$last" "$R/$ts-$last.orig"
fix=$(printf 'y\n' | valkey-check-aof --fix "$M" 2>&1) || true
echo "$fix" | tail -n 4
after=$(wc -c < "$D/$last")
if [ "$after" -lt "$before" ]; then
  tail -c +"$((after + 1))" "$R/$ts-$last.orig" > "$R/$ts-$last.cut-tail"
fi
rm -f "$R/$ts-$last.orig"
valkey-check-aof "$M" >/dev/null 2>&1 || { echo "aof-repair: ERROR AOF still not clean after --fix"; exit 1; }
echo "AOF-REPAIR file=$last bytes_before=$before bytes_after=$after bytes_cut=$((before - after)) kept=$R/$ts-$last.cut-tail"

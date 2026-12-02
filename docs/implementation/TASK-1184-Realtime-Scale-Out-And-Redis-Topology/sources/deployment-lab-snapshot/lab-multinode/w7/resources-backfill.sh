#!/bin/bash
# TASK-1184 W7 (OD-W7-17): back-fill resource exports for past windows. usage: resources-backfill.sh <windows-file> <out-root>
# windows-file lines: "<experiment> <run> <start-epoch> <end-epoch>". Missing data is written as NOT CAPTURED by the exporter.
set -uo pipefail
while read -r exp run a b; do
  [ -n "$b" ] || continue
  d="$2/$exp/$run"; [ -f "$d/table.md" ] && continue
  echo "$(date -u +%T) $exp $run $a-$b"; /root/resources-export.sh "$d" "$a" "$b" 2>&1 | tail -1
done < "$1"
echo BACKFILL-DONE

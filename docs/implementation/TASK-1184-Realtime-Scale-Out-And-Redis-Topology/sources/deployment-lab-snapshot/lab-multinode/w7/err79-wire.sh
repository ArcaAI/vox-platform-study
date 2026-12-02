#!/bin/bash
# TASK-1184 caveat #79: capture Valkey's error REPLY text on the wire (orchestrator 2026-11-22). Read-only, no Valkey
# config change. Runs on the node hosting hope-redis-0 (lab-cpu-2), during a load run. Server -> client direction only
# (`tcp src port 6379`), so client commands (AUTH and its password) are never captured; nothing is written to disk but
# the matched -ERR lines (cut to 200 bytes) and their client address. usage: err79-wire.sh [seconds=60] > out
set -euo pipefail
SECS=${1:-60}
CID=$(k3s crictl ps --name '^redis$' -q | head -1); PID=$(k3s crictl inspect --output go-template --template '{{.info.pid}}' "$CID")
echo "# hope-redis-0 container ${CID:0:12} pid $PID, capture ${SECS}s from $(date -u +%T)"
nsenter -t "$PID" -n timeout "$SECS" tcpdump -i any -nn -l -s 0 -A 'tcp src port 6379 and tcp[tcpflags] & tcp-push != 0' 2>/dev/null |
  awk '/ IP[6]? [0-9.]+\.6379 > /{h=$0; next} /-ERR|-NOSCRIPT|-WRONGTYPE|-NOPERM|-BUSYGROUP|-NOGROUP/{split(h,a," > "); dst=a[2]; sub(/:.*/,"",dst); i=index($0,"-"); while (match(substr($0,i),/-(ERR|NOSCRIPT|WRONGTYPE|NOPERM|BUSYGROUP|NOGROUP)[^.]{0,200}/)) {print dst"\t"substr($0,i+RSTART-1,RLENGTH); i=i+RSTART+RLENGTH-1}}' |
  sed -E 's/\t(.{0,200}).*/\t\1/' | tee /tmp/err79-wire.lines | wc -l | sed 's/^/# -ERR-type replies matched: /' || true
echo "# by client and text (client ip:port collapsed to ip)"
sed -E 's/^([0-9.]+)\.[0-9]+\t/\1\t/' /tmp/err79-wire.lines | sort | uniq -c | sort -rn | head -20
rm -f /tmp/err79-wire.lines

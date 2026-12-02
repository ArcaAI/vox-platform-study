#!/bin/bash
# TASK-1184 lab: delete lab-run recordings/audio from lab SILO (hope-silo-0) through MinIO's own API, inside the pod with
# its own credentials (OD-W7-35, owner 2026-11-22: the four prefixes; standing rule: after each experiment, once its
# evidence is committed, delete that run's lab-run prefixes and report the size freed).
# ALLOW-LIST ONLY: hope-recordings-arcaai/ or hope-audio/ + YYYY/MM/DD/streams/[<session>/]. Anything else is refused:
# never hope-models, hope-backups, hope-loki-logs; never anything on pve-node1's /mnt/medish (SILO's /data is VM 621's
# medisk image, written only through MinIO here). Prints mc du + df before and after. Runs on pve-node1.
# usage: silo-clean.sh <prefix> [...]
set -euo pipefail
K='export KUBECONFIG=/etc/rancher/k3s/k3s.yaml'
for p in "$@"; do
  [[ "$p" =~ ^(hope-recordings-arcaai|hope-audio)/20[0-9]{2}/[01][0-9]/[0-3][0-9]/streams/([0-9a-f-]{36}/)?$ ]] || { echo "REFUSED (not an allowed lab-run prefix): $p"; exit 2; }
done
mcx() { echo "$K; kubectl -n hope-v2 exec hope-silo-0 -- sh -c 'mc alias set l https://127.0.0.1:9000 \"\$MINIO_ROOT_USER\" \"\$MINIO_ROOT_PASSWORD\" --insecure >/dev/null && $1'" | /root/gx.sh 610 1800 | grep -v '^\[exit'; }
echo "$(date -u +%T) before: $(mcx 'df -h /data | tail -1')"
for p in "$@"; do
  echo "$(date -u +%T) $p: $(mcx "mc du --insecure l/$p | tail -1")"
  mcx "mc rm --recursive --force --insecure l/$p | wc -l" | sed "s/^/  removed objects: /"
  echo "$(date -u +%T) $p after: $(mcx "mc ls --recursive --insecure l/$p | wc -l") objects left"
done
echo "$(date -u +%T) after: $(mcx 'df -h /data | tail -1')"

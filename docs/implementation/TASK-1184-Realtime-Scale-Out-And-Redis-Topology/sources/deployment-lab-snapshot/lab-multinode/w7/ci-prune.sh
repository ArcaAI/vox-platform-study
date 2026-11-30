#!/bin/bash
# TASK-1184 OD-W7-36 (owner 2026-11-22, "Prune CI runner + fstrim (Recommended)", confirmed in session): ONE-TIME, after
# pipeline 1759 and lab-image-sync have finished. In CI runner VM 411: docker builder prune + image prune of objects
# older than 24 h (no volumes, no runner config); then fstrim -av in VMs 410, 411, 402. Nothing deleted in VM 200/402;
# /mnt/medish untouched. Refuses while any CI job container runs. Reports local-lvm % and docker system df before/after.
# Runs on pve-node1. usage: ci-prune.sh
set -euo pipefail
L=/root/ci-prune.log; log() { echo "$(date -u +%T) $*" | tee -a $L; }
lvm() { pvesm status | awk '$1=="local-lvm"{print $7}'; }
jobs=$(echo "docker ps --format '{{.Names}}' | grep -c '^runner-' || true" | /root/gx.sh 411 60 | grep -v '^\[exit' | tail -1)
[ "${jobs:-1}" = 0 ] || { log "REFUSED: $jobs CI job container(s) running in VM 411"; exit 2; }
log "before: local-lvm $(lvm)"
echo "docker system df" | /root/gx.sh 411 120 | grep -v '^\[exit' | sed 's/^/before 411: /' | tee -a $L
echo "docker builder prune -af --filter until=24h 2>&1 | tail -2" | /root/gx.sh 411 1800 | grep -v '^\[exit' | sed 's/^/builder prune: /' | tee -a $L
echo "docker image prune -af --filter until=24h 2>&1 | tail -2" | /root/gx.sh 411 1800 | grep -v '^\[exit' | sed 's/^/image prune: /' | tee -a $L
echo "docker system df" | /root/gx.sh 411 120 | grep -v '^\[exit' | sed 's/^/after 411: /' | tee -a $L
for v in 410 411 402; do echo "fstrim -av 2>&1 | tail -4" | /root/gx.sh $v 1800 | grep -v '^\[exit' | sed "s/^/fstrim $v: /" | tee -a $L; done
log "after: local-lvm $(lvm)"

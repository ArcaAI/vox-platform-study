#!/bin/bash
# TASK-1184 W7: wait until the shared host is quiet enough for a timed run (OD-W7-6; caveats #3, #51, #59).
# Quiet = VM 411 (CI runner) under CPU_MAX % CPU AND under DISK_MAX_MBPS MB/s of disk writes, three checks in a row.
# CPU alone is not enough: a CI image export/push writes 200-300 MB/s at under 100 % CPU and pushes etcd fsync p99 past 150 ms.
# usage (on pve-node1): quiet.sh [cpu-max=150] [disk-max-MBps=20]   — prints one line per failed check, returns when quiet
# HARD STOP first (caveat #13, runbook §10): local-lvm at or above LVM_STOP % (default 88) exits 3, so `set -e` run scripts
# abort before any load. Every run script calls this gate, so this is the one place the stop rule is enforced (caveat #64).
CPU_MAX=${1:-150}; DISK_MAX=${2:-20}; LVM_STOP=${LVM_STOP:-88}; ok=0
lvm=$(pvesm status 2>/dev/null | awk '$1=="local-lvm"{sub("%","",$7); print $7}')
if [ -z "$lvm" ] || awk -v u="$lvm" -v s=$LVM_STOP 'BEGIN{exit !(u>=s)}'; then echo "$(date -u +%T) STOP: local-lvm ${lvm:-unreadable}% >= $LVM_STOP% (runbook stop rule); fstrim the lab VMs or stop"; exit 3; fi
echo "$(date -u +%T) local-lvm ${lvm}% < $LVM_STOP%"; [ "${LVM_ONLY:-0}" = 1 ] && exit 0
dw() { qm status 411 --verbose 2>/dev/null | awk '/^diskwrite:/{print $2}'; }
while [ $ok -lt 3 ]; do
  p=$(pgrep -f 'kvm -id 411 ' | head -1)
  a=$(dw); c=$(top -bn2 -d10 -p $p | awk '/^ *'$p' /{v=$9} END{print int(v)}'); b=$(dw)
  mbps=$(( (${b:-0} - ${a:-0}) / 10 / 1000000 ))
  if [ "${c:-0}" -lt $CPU_MAX ] && [ $mbps -lt $DISK_MAX ]; then ok=$((ok+1)); else ok=0; echo "$(date -u +%T) waiting: vm411 cpu=$c% write=${mbps}MB/s"; fi
  sleep 10
done

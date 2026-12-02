#!/bin/bash
# TASK-1184: one-time cleanup of the CI runner VM 411 (owner request 2026-11-22: "check and cleanup runner vms,
# do not destroy recent base images and built images"). Runs on pve-node1. Waits until no runner-* job container runs.
# Removes ONLY: BuildKit cache records unused for 7 days (buildctl prune --keep-duration 168h; in-use and recent
# records stay), journald beyond 500M. Then fstrim / so the freed blocks return to local-lvm.
# Keeps: every docker image (base and built), volumes, runner config, buildkitd.toml.
LOG=/root/runner-clean.log; exec >>"$LOG" 2>&1
B=buildx_buildkit_cibuilder-r20
lvm(){ pvesm status | awk '$1=="local-lvm"{print "local-lvm",$7}'; lvs --noheadings -o lv_name,data_percent pve/vm-411-disk-1; }
g(){ bash /root/gx.sh 411 "${2:-120}" <<<"$1"; }
echo "=== $(date -u +%FT%TZ) runner-clean start"
for i in $(seq 1 120); do
  n=$(g "docker ps --format '{{.Names}}' | grep -c '^runner-'" 30 2>/dev/null | tail -1)
  [ "$n" = 0 ] && break; echo "$(date -u +%T) waiting: $n runner job container(s)"; sleep 30
done
[ "$n" = 0 ] || { echo "ABORT: job still running after 60 min"; exit 2; }
echo "--- before"; lvm
g "df -h / | tail -1; docker system df; docker exec $B buildctl du | tail -2"
echo "--- prune builder records unused >= 7 d"
g "docker exec $B buildctl prune --keep-duration 168h | tail -3" 600
echo "--- journal"; g "journalctl --vacuum-size=500M 2>&1 | tail -1"
echo "--- fstrim"; g "fstrim -v /" 900
sleep 20
echo "--- after"; lvm
g "df -h / | tail -1; docker system df; docker exec $B buildctl du | tail -2"
echo "=== $(date -u +%FT%TZ) runner-clean done"

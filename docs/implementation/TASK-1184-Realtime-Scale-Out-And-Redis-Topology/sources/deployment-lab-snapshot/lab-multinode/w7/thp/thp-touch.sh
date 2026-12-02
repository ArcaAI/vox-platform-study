#!/bin/bash
# TASK-1184 lab-cpu-4 THP check (owner "Yes, apply and verify", 2026-11-25). pve-node1. usage: thp-touch.sh <tag>
# Cold-start VM 623 (qm shutdown + qm start: a NEW QEMU process, so guest RAM must be faulted in again), wait for the guest,
# then touch 7 GiB of guest RAM in RAM only (3 GiB anon held by python + 4 GiB in /dev/shm at the same time, no disk writes), twice. Records:
# host vmstat deltas (compact_*, allocstall, thp_fault_*, pswp*), guest soft lockups, touch throughput, QEMU RSS/THP.
# lab-cpu-4 stays cordoned; nothing of HOPE is scheduled there during the test.
set -uo pipefail; T=$1; O=/root/thp/$T; mkdir -p $O; log() { echo "$(date -u +%T) $*" | tee -a $O/run.log; }
vm() { grep -E '^(compact_stall|compact_fail|compact_success|allocstall_normal|allocstall_movable|thp_fault_alloc|thp_fault_fallback|pswpin|pswpout|pgmajfault) ' /proc/vmstat; }
log "tag=$T defrag=$(cat /sys/kernel/mm/transparent_hugepage/defrag) enabled=$(cat /sys/kernel/mm/transparent_hugepage/enabled)"
log "free: $(free -m | awk '/Mem:/{print "used="$3" free="$4" avail="$7}') swap: $(free -m | awk '/Swap:/{print $3"/"$2}')"; cat /proc/buddyinfo > $O/buddy-before.txt
qm shutdown 623 --timeout 180 || qm stop 623; log "623 stopped"; sleep 5
vm > $O/vm0.txt; qm start 623; log "623 started"
for i in $(seq 1 60); do echo hostname | /root/gx.sh 623 10 2>/dev/null | grep -q lab-cpu-4 && break; sleep 5; done; log "guest up after $((i*5)) s"
sleep 60; vm > $O/vm1.txt; log "boot settled"
cat > /tmp/touch.sh <<'G'
B=$(date +%s.%N); journalctl -k --no-pager -b 0 | grep -c "soft lockup" > /tmp/sl0
for r in 1 2; do   # round 1 = cold (fresh guest-physical pages), round 2 = warm reference
  t0=$(date +%s.%N); python3 -c 'import time,sys
b=bytearray(3<<30)
for i in range(0,len(b),4096): b[i]=1
open("/tmp/anon-ready","w").close(); time.sleep(600)' & PY=$!
  while [ ! -f /tmp/anon-ready ]; do sleep 0.2; done; t1=$(date +%s.%N)
  dd if=/dev/zero of=/dev/shm/thp-touch bs=16M count=256 status=none; t2=$(date +%s.%N)
  rm -f /dev/shm/thp-touch /tmp/anon-ready; kill $PY; wait $PY 2>/dev/null
  echo "round $r anon3GiB_s=$(echo "$t1-$t0" | bc) shm4GiB_s=$(echo "$t2-$t1" | bc) (held together: 7 GiB touched)"
done
echo "soft_lockups_new=$(( $(journalctl -k --no-pager -b 0 | grep -c 'soft lockup') - $(cat /tmp/sl0) )) total_boot=$(journalctl -k --no-pager -b 0 | grep -c 'soft lockup')"
journalctl -k --no-pager -b 0 -o short-iso | grep "soft lockup" | tail -5
G
/root/push.sh 623 /root/thp-touch-guest.sh < /tmp/touch.sh >/dev/null 2>&1
P=$(cat /var/run/qemu-server/623.pid); log "touch start (qemu rss $(awk '/^Rss/{print int($2/1024)}' /proc/$P/smaps_rollup) MiB)"
# detached in the guest (the agent can stall during lockups); poll up to 20 min; then count lockups since boot
for i in $(seq 1 30); do echo "rm -f /root/thp-touch.out; setsid nohup bash /root/thp-touch-guest.sh > /root/thp-touch.out 2>&1 < /dev/null & echo launched" | /root/gx.sh 623 30 2>/dev/null | grep -q launched && break; sleep 10; done; log "guest touch launched"
TS=$(date +%s)
while [ $(( $(date +%s) - TS )) -lt 1200 ]; do sleep 20
  o=$(echo "cat /root/thp-touch.out 2>/dev/null; echo LOCKUPS=\$(journalctl -k -b 0 --no-pager | grep -c 'soft lockup')" | /root/gx.sh 623 30 2>/dev/null)
  echo "$o" | grep -q soft_lockups_new && break; done
log "touch wall $(( $(date +%s) - TS )) s"; echo "$o" | tee -a $O/run.log
echo "journalctl -k -b 0 --no-pager -o short-iso | grep 'soft lockup' | cut -c1-110" | /root/gx.sh 623 60 2>/dev/null | tee $O/guest-lockups.txt | tail -3
vm > $O/vm2.txt; log "touch done (qemu rss $(awk '/^Rss/{print int($2/1024)}' /proc/$P/smaps_rollup) MiB, AnonHugePages $(awk '/^AnonHugePages/{print int($2/1024)}' /proc/$P/smaps_rollup) MiB)"
cat /proc/buddyinfo > $O/buddy-after.txt
paste $O/vm0.txt $O/vm1.txt $O/vm2.txt | awk '{printf "%-20s boot %8d  touch %8d\n", $1, $4-$2, $6-$4}' | tee -a $O/run.log
log "THP-TOUCH-DONE"

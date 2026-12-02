#!/bin/bash
# E-16 F2 (pve-node1): Valkey memory filling fast, no live sessions. Writes e16:filler:<n> (1 MiB random values) at ~1 MiB/s
# until used_memory >= TARGET_MIB (default 390 = 76 % of 512), holds HOLD_S (default 780) s, then UNLINKs e16:filler:1..N only.
# Hard stop: if used_memory >= 80 % of maxmemory at any point, stop writing and UNLINK at once.
set -uo pipefail; D=/root/e4/e16; mkdir -p $D; K='export KUBECONFIG=/etc/rancher/k3s/k3s.yaml'; TARGET_MIB=${TARGET_MIB:-390}; HOLD_S=${HOLD_S:-780}
log() { echo "$(date -u +%T) $*" | tee -a $D/f2.log /root/e16-changes.log; }
rx() { echo "$K; kubectl -n hope-v2 exec hope-redis-0 -c redis -- sh -c '$1'" | /root/gx.sh 610 ${2:-60} | grep -v '^\[exit' || true; }
R='redis-cli -a "$REDIS_PASSWORD" --no-auth-warning'
used() { rx "$R info memory | grep ^used_memory: | cut -d: -f2" | tr -d '\r\n '; }
LVM_ONLY=1 /root/quiet.sh || { log "STOP local-lvm >= 88"; exit 1; }
log "F2 start: used=$(( $(used)/1048576 )) MiB target=$TARGET_MIB hold=$HOLD_S"
rx "head -c 1048576 /dev/urandom > /tmp/e16v; ls -l /tmp/e16v | cut -c1-60"
log "F2 INJECT fill at ~1 MiB/s"; n=0
while :; do
  rx "for i in \$(seq $((n+1)) $((n+20))); do $R -x SET e16:filler:\$i < /tmp/e16v >/dev/null; sleep 0.85; done" 120 >/dev/null; n=$((n+20))
  u=$(( $(used)/1048576 )); echo "$(date -u +%T) n=$n used=${u}MiB" >> $D/f2-fill.txt
  [ $u -ge 409 ] && { log "HARD STOP: used ${u} MiB >= 80 %"; break; }
  [ $u -ge $TARGET_MIB ] && break
done
log "F2 fill done: n=$n used=$(( $(used)/1048576 )) MiB; holding $HOLD_S s"
end=$(( $(date +%s) + HOLD_S )); while [ $(date +%s) -lt $end ]; do echo "$(date -u +%T) hold used=$(( $(used)/1048576 ))MiB" >> $D/f2-fill.txt; sleep 60; done
log "F2 RESTORE UNLINK e16:filler:1..$n"; rx "for i in \$(seq 1 $n); do echo e16:filler:\$i; done | xargs -n 50 $R UNLINK | paste -sd+ | bc 2>/dev/null; rm -f /tmp/e16v; $R --scan --pattern \"e16:*\" | wc -l" 180 | tee -a $D/f2.log
log "F2 after UNLINK: used=$(( $(used)/1048576 )) MiB"
sleep 900; log "F2 END (+15 min): used=$(( $(used)/1048576 )) MiB"; log "E16-F2-DONE local-lvm $(pvesm status | awk '$1=="local-lvm"{print $7}')"

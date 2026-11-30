#!/bin/bash
# TASK-1184 E-14 (OD-20) data-tier HA on Profile M, sha-e8ca4e26, pve-node1 as root. Orchestrator brief 2026-11-26; user (L-LAB
# session): "Yes, create and drop" (probe role/db/Secret/pod) and "Yes, delete test data" (per-case Valkey test sessions, SILO
# recordings/probe objects/batch uploads). Cases: pg, vault, silo x podkill, vmstop (e14-case.sh). Topology as deployed (api 1,
# STT 2, Valkey cpu 1); temporary: entitlement 600, stt.batch.engine temporal (hope-stt-worker is 0, so dramatiq jobs would not run).
# Before each case: trim / and /data on 620-623, gate local-lvm < 86.5 %. After: that case's closed synthetic sessions UNLINKed,
# SILO test data deleted. EXIT trap restores: probe down (pod, Secret, db, role), engine dramatiq, entitlement cleared, SILO e14
# data, trim, cluster check.
set -uo pipefail
CASES=${*:-pg:podkill pg:vmstop vault:podkill vault:vmstop silo:podkill silo:vmstop}
L=/root/e14/e14-chain.log; mkdir -p /root/e14; log() { echo "$(date -u +%T) $*" | tee -a $L; }
K='export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; N=hope-v2'
kc() { echo "$K; $1" | /root/gx.sh 610 ${2:-120} | grep -v '^\[exit' || true; }
trim() { for v in 620 621 622 623; do echo "fstrim -v /; fstrim -v /data" | /root/gx.sh $v 300 | grep -v '^\[exit' | tr '\n' ' ' | sed "s/^/trim $v: /"; echo; done | tee -a $L; log "local-lvm after trim $(lvs --noheadings -o data_percent pve/data | tr -d ' ')%"; }
RESTORED=0
restore() { [ $RESTORED = 1 ] && return; RESTORED=1; log "restore start"
  for v in 620 621 622 623; do qm status $v | grep -q running || { log "restore: VM $v not running -> qm start"; qm start $v; }; done
  echo "pkill -f 'e4-probe-e9.mjs.*e14-' && echo probe-killed" | /root/gx.sh 630 30 | grep -v '^\[exit' | tee -a $L
  kc "for u in \$(systemctl list-units --no-legend 'e14*' | awk '{print \$1}'); do systemctl stop \$u; done; echo units-stopped
    bash /root/e14/e14-pg-setup.sh down; python3 /root/e10-setting.py stt.batch.engine '\"dramatiq\"' 2>&1 | tail -1
    bash /root/lab-entitlement.sh clear 2>&1 | tail -1; bash /root/e14/e14-silo-clean.sh" 600 | tee -a $L
  trim; for i in $(seq 1 60); do c=$(kc "bash /root/e14/e14-check.sh" 180 | tail -1); echo "$c" | grep -q 'pods_notready=0 nodes_notready=0' && break; sleep 10; done
  log "restore check: $c"; log "restore done"; }
trap restore EXIT
log "E-14 start; cases: $CASES; local-lvm $(pvesm status | awk '$1=="local-lvm"{print $7}')"
trim; LVM_ONLY=1 LVM_STOP=86.5 /root/quiet.sh >/dev/null || { log "STOP local-lvm >= 86.5 % (start gate)"; exit 1; }
kc "bash /root/lab-entitlement.sh set 600 2>&1 | tail -1 | cut -c1-120; python3 /root/e10-setting.py stt.batch.engine '\"temporal\"' 2>&1 | tail -1; bash /root/e14/e14-pg-setup.sh up" 400 | sed 's/^/prep: /' | tee -a $L
grep -q 'e14-pgprobe up' $L || { log "ERROR probe not up: restoring"; exit 1; }
sleep 20
for c in $CASES; do SVC=${c%%:*}; MODE=${c##*:}; R=e14-$SVC-$MODE
  trim; LVM_ONLY=1 LVM_STOP=86.5 /root/quiet.sh >/dev/null || { log "HOLD local-lvm >= 86.5 % before $R: ending"; exit 1; }
  log "run $R"; bash /root/e14/e14-case.sh $R $SVC $MODE >> $L 2>&1 || log "run $R exit $?"
  t0=$(cut -d' ' -f1 /root/e14/$R/t0 2>/dev/null); t1=$(cat /root/e14/$R/t1 2>/dev/null || date +%s)
  [ -n "$t0" ] && kc "bash /root/e2d/e2d-keyclean.sh $((t0-300))-$((t1+60)) --delete" 900 | sed "s/^/valkey keys $R: /" | tee -a $L
  kc "bash /root/e14/e14-silo-clean.sh $R" 300 | sed "s/^/silo $R: /" | tee -a $L
  for v in 620 621 622 623; do qm status $v | grep -q running || { log "ERROR VM $v not running after $R: ending"; exit 1; }; done
done
log "E14-CASES-DONE"

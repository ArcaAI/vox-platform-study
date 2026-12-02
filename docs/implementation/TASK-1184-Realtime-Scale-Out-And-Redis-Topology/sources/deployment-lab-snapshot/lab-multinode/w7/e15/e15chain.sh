#!/bin/bash
# TASK-1184 E-15 chain (pve-node1). User's own word in the L-LAB session 2026-11-28: "Yes, run E-15 (Recommended)" — covers qm stop/start
# of VMs 620/622/623, the lab-only Longhorn node tag + e15-* StorageClasses + namespace e15, and the disk-gate prune + fstrim on 620-623.
# Plan: hope-v2 docs/.../results/E-15-longhorn-overhead-reattach.md §1. CASES picks cases (default all, in order).
# EXIT trap: any of 620/622/623 not running is started, writers/watchers stopped, e15 objects + tags removed, check + SILO count logged.
set -uo pipefail
CASES=${CASES:-"c1 c2 c3a c3b c4a c4b"}
B=/root/e15; L=$B/e15-chain.log; mkdir -p $B; rm -f $B/STOP88 $B/DONE
log() { echo "$(date -u +%T) $*" | tee -a $L; }
kc() { echo "export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; $1" | /root/gx.sh 610 ${2:-120} 2>&1 | grep -v '^\[exit' || true; }
g620() { echo "$1" | /root/gx.sh 620 ${2:-120} 2>&1 | grep -v '^\[exit' || true; }
lvm() { pvesm status | awk '$1=="local-lvm"{print $7}'; }
ep() { date +%s.%N | cut -c1-14; }
trim() { for v in 620 621 622 623; do echo "k3s crictl rmi --prune >/dev/null 2>&1; fstrim / ; fstrim /data" | /root/gx.sh $v 300 >/dev/null 2>&1; done; log "local-lvm after prune + trim $(lvm)"; }
trimdata() { for v in 620 621 622 623; do echo "fstrim /data" | /root/gx.sh $v 300 >/dev/null 2>&1; done; log "local-lvm after fstrim /data $(lvm)"; }
lvmgate() { local i; for i in 1 2 3; do LVM_ONLY=1 LVM_STOP=86.5 /root/quiet.sh >/dev/null && { log "gate $1: local-lvm $(lvm) < 86.5 %"; return 0; }
  log "gate $1: local-lvm $(lvm) >= 86.5 % (try $i): prune + trim, wait 90 s"; trim; sleep 90; done
  LVM_ONLY=1 LVM_STOP=86.5 /root/quiet.sh >/dev/null && { log "gate $1: local-lvm $(lvm) < 86.5 %"; return 0; }; return 1; }
chk88() { [ -e $B/STOP88 ] && { log "STOP: local-lvm reached 88 %"; exit 1; }; true; }
hgate() { local i s; for i in $(seq 1 120); do s=$(kc "nr=\$(kubectl get nodes --no-headers | awk '\$2!=\"Ready\"' | wc -l); a=\$(kubectl -n hope-v2 get pod -l app=hope-api -o jsonpath='{range .items[*]}{.status.containerStatuses[0].ready}{\" \"}{end}' | grep -o true | wc -l); h=\$(kubectl -n longhorn-system get nodes.longhorn.io --no-headers | awk '\$2!=\"True\"' | wc -l); echo nodes_notready=\$nr api_ready=\$a lh_notready=\$h" 60 | tail -1)
  echo "$s" | grep -q 'nodes_notready=0 api_ready=[1-9].* lh_notready=0' && { log "health $1: $s (try $i)"; kc "bash /root/e14/e14-check.sh 2>&1 | tail -1" 300 | sed "s/^/check $1: /" | tee -a $L; return 0; }; sleep 10; done
  log "health $1 NOT green after 20 min: $s"; return 1; }
silo() { kc "SHOW=1 bash /root/e13/e13-silo-clean.sh" 120 | sed "s/^/silo $1: /" | tee -a $L; }
vmstop() { local a b; a=$(ep); qm stop $1; local rc=$?; b=$(ep); log "qm stop $1 rc=$rc t_cmd=$a t_ret=$b"; }
vmstart() { local a b; a=$(ep); qm start $1; local rc=$?; b=$(ep); log "qm start $1 rc=$rc t_cmd=$a t_ret=$b"; }
restore() { log "restore start"; for v in 620 622 623; do st=$(qm status $v | awk '{print $2}'); [ "$st" != running ] && { log "restore: VM $v is $st"; vmstart $v; }; done
  kc "touch /root/e15/c*/STOP 2>/dev/null; sleep 3; systemctl list-units --plain --no-legend 'e15*' | awk '{print \$1}' | xargs -r systemctl stop; pkill -f 'kubectl -n e15 logs -f'; bash /root/e15/e15-setup.sh down" 1200 | sed 's/^/teardown: /' | tee -a $L
  trimdata; hgate "after restore" || true; silo "after"; touch $B/DONE; log "restore done; local-lvm $(lvm)"; }
trap restore EXIT
( while [ ! -e $B/DONE ]; do u=$(lvm); echo "$(date -u +%T) $u" >> $B/lvm-watch.log; awk -v u="${u%\%}" 'BEGIN{exit !(u>=88)}' && { [ -e $B/STOP88 ] || echo "$(date -u +%T) WATCH local-lvm $u >= 88 %: STOP flag" >> $L; touch $B/STOP88; }; sleep 60; done ) &
volwait() { local i s; for i in $(seq 1 ${3:-120}); do s=$(kc "kubectl -n longhorn-system get volumes.longhorn.io $1 -o jsonpath='{.status.state}/{.status.robustness}/{.status.currentNodeID}'; echo -n ' '; kubectl -n longhorn-system get replicas.longhorn.io -l longhornvolume=$1 -o jsonpath='{range .items[*]}{.spec.nodeID}:{.status.currentState} {end}'" 60 | tr '\n' ' '); echo "$s" | grep -q "$2" && { echo "$s"; return 0; }; sleep 5; done; echo "TIMEOUT $s"; return 1; }
finish() { local id=$1 R=/root/e15/$1; log "$id file read at $(ep)"
  kc "echo read_epoch=\$(date +%s.%N) > $R/read.txt; bash /root/e15/e15-w.sh file > $R/w.log; wc -l < $R/w.log" 120 | sed "s/^/$id file lines: /" | tee -a $L
  kc "touch $R/STOP; sleep 3; systemctl stop e15watch-$id e15follow-$id 2>/dev/null; pkill -f 'kubectl -n e15 logs -f'; bash /root/e15/e15-w.sh down; ls $R/logs; grep -c ' ack ' $R/logs/*.log; grep -h -c ioerr $R/logs/*.log" 900 | sed "s/^/$id down: /" | tee -a $L
  trimdata; log "$id done; local-lvm $(lvm)"; }
startwatch() { kc "rm -rf /root/e15/$1; mkdir -p /root/e15/$1; systemd-run --collect --quiet --unit=e15watch-$1 bash /root/e15/e15-watch.sh /root/e15/$1 $2 $3; systemd-run --collect --quiet --unit=e15follow-$1 bash /root/e15/e15-follow.sh /root/e15/$1; echo started" 60 | sed "s/^/$1 watch: /" | tee -a $L; }
c1() { kc "bash /root/e15/e15-c12.sh up" 900 | sed 's/^/c1 up: /' | tee -a $L; kc "bash /root/e15/e15-c12.sh place" 60 | sed 's/^/c1 place: /' | tee -a $L
  declare -gA P; for k in local r2 r1; do P[$k]=$(kc "bash /root/e15/e15-c12.sh path $k" 60 | tail -1)/fio; log "c1 path $k ${P[$k]}"; done
  g620 "mkdir -p /root/e15/c1; for d in ${P[local]} ${P[r2]} ${P[r1]}; do mkdir -p \$d; findmnt -T \$d -n -o SOURCE,FSTYPE,TARGET; done" 60 | sed 's/^/c1 mounts: /' | tee -a $L
  for r in 1 2 3; do chk88; case $r in 1) ord="local r2 r1";; 2) ord="r2 r1 local";; 3) ord="r1 local r2";; esac
    timeout 1800 /root/quiet.sh | tail -1 | sed "s/^/c1 quiet r$r: /" | tee -a $L
    for k in $ord; do log "c1 r$r $k start"; g620 "bash /root/e15/e15-fio.sh ${P[$k]} r$r-$k /root/e15/c1" 400 | sed 's/^/c1 fio: /' | tee -a $L; done; done
  g620 "du -sh ${P[local]} ${P[r2]} ${P[r1]}" 60 | sed 's/^/c1 du: /' | tee -a $L; }
c2() { kc "bash /root/e15/e15-c2.sh > /root/e15/c2.csv 2>&1; cat /root/e15/c2.csv" 3600 | sed 's/^/c2: /' | tee -a $L
  kc "bash /root/e15/e15-c12.sh down" 900 | sed 's/^/c12 down: /' | tee -a $L; trimdata; }
c3() { local id=$1 v=$2 vn=$3 s PV; kc "bash /root/e15/e15-setup.sh tags lab-cpu-1 $vn" 60 | sed "s/^/$id tags: /" | tee -a $L
  kc "bash /root/e15/e15-w.sh up deploy" 900 | sed "s/^/$id up: /" | tee -a $L; PV=$(kc "bash /root/e15/e15-w.sh pv" 60 | tail -1)
  s=$(volwait $PV "attached/healthy/lab-cpu-1 .*$vn:running"); log "$id volume $PV before: $s"
  echo "$s" | grep -q TIMEOUT && { log "$id ERROR: volume not healthy with a replica on $vn"; finish $id; return 1; }
  startwatch $id $vn $PV; sleep 60; chk88; vmstop $v; sleep 240; vmstart $v
  s=$(volwait $PV "attached/healthy/" 240); log "$id volume after qm start: $s at $(ep)"; sleep 30; finish $id; hgate "after $id" || true; }
c4() { local id=$1 kind=$2 s PV n i; kc "bash /root/e15/e15-setup.sh tags lab-cpu-1 lab-cpu-3" 60 | sed "s/^/$id tags: /" | tee -a $L
  kc "bash /root/e15/e15-w.sh up $kind" 900 | sed "s/^/$id up: /" | tee -a $L; PV=$(kc "bash /root/e15/e15-w.sh pv" 60 | tail -1)
  s=$(volwait $PV "attached/healthy/lab-cpu-1 .*lab-cpu-3:running"); log "$id volume $PV before: $s"
  echo "$s" | grep -q TIMEOUT && { log "$id ERROR: volume not healthy on lab-cpu-1 + lab-cpu-3"; finish $id; return 1; }
  startwatch $id lab-cpu-1 $PV; sleep 60; chk88; vmstop 620
  for i in $(seq 1 240); do n=$(kc "grep -l ' ack ' /root/e15/$id/logs/*.log 2>/dev/null | wc -l" 30 | tail -1); [ "${n:-0}" -ge 2 ] && break; sleep 5; done
  log "$id pod logs with acks: ${n:-0} at $(ep) (poll every ~5 s; exact time from the logs)"; vmstart 620
  s=$(volwait $PV "attached/healthy/" 240); log "$id volume after qm start: $s at $(ep)"; sleep 30; finish $id; hgate "after $id" || true; }
log "E-15 start; cases: $CASES; local-lvm $(lvm)"
hgate "start" || exit 1; silo "before"
kc "bash /root/e15/e15-setup.sh up" 120 | sed 's/^/setup: /' | tee -a $L; kc "bash /root/e15/e15-setup.sh tags lab-cpu-1 lab-cpu-3 lab-cpu-4" 60 | sed 's/^/setup tags: /' | tee -a $L
for c in $CASES; do chk88; lvmgate "before $c" || { log "HOLD local-lvm >= 86.5 % before $c: ending"; exit 1; }; log "== case $c"
  case $c in c1) c1;; c2) c2;; c3a) c3 c3a 622 lab-cpu-3;; c3b) c3 c3b 623 lab-cpu-4;; c4a) c4 c4a deploy;; c4b) c4 c4b sts;; esac; silo "after $c"; done
log "E15-DONE"

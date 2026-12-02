#!/bin/bash
# TASK-1184 E-15 r3 chain (pve-node1), = e15chain-r2.sh with the boot-gate check. r3: user's own word in the L-LAB session 2026-11-29:
# "Yes, add the drop-ins (Recommended)", "Yes, run both (Recommended)" (C4t b + C5), "Mount it and continue" (missing data disk:
# record that k3s holds, e2fsck -p + mount on that node only, start k3s-agent, continue). Plan: E-15 §12. Default CASES="c4tb c5".
# --- r2 header follows ---
# TASK-1184 E-15 r2 chain (pve-node1). User's own word in the L-LAB session 2026-11-29: "Yes, run both (Recommended)" (qm stop/start of
# VM 620 x2 and VMs 622+623 together x1; the lab-only Longhorn tags, e15-* StorageClasses, namespace e15; the 30 s toleration on the TEST
# pod only; prune + fstrim on 620-623 for the disk gate) and "Mount it and continue" (if /data-medisk is missing after a boot, mount it on
# that node only, log it, continue). Plan: E-15 §10. Cases:
#   c4ta / c4tb : C4 (power off the attached node lab-cpu-1) with TOL=30, Deployment / StatefulSet; replicas lab-cpu-1 + lab-cpu-3.
#   c5          : both replica nodes (lab-cpu-3 + lab-cpu-4) powered off together under write load; pod pinned to lab-cpu-1 (no local replica).
# EXIT trap: any of 620/622/623 not running is started, writers/watchers stopped, e15 objects + tags removed, check + SILO count logged.
set -uo pipefail
CASES=${CASES:-"c4tb c5"}
B=/root/e15; L=$B/e15r3-chain.log; mkdir -p $B; rm -f $B/STOP88 $B/DONE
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

vmnode() { echo lab-cpu-$(( $1 - 619 )); }
medisk() {  # $1 VM, $2 stop epoch. r3 boot-gate check: wait for the rebooted VM, then record both mounts, k3s-agent state + ordering
  # (ActiveEnter timestamps of data.mount, data-medisk.mount, k3s-agent) and pods on the node. A missing mount: record that k3s holds,
  # e2fsck -p + mount that disk (user: "Mount it and continue"), start k3s-agent, record again.
  local v=$1 t=$2 n i u st; n=$(vmnode $v); for i in $(seq 1 80); do sleep 15
    u=$(echo 'printf "%s %s " "$(cut -d. -f1 /proc/uptime)" "$(systemctl is-system-running 2>/dev/null)"' | /root/gx.sh $v 20 2>/dev/null | grep -v '^\[exit' | tr '\n' ' ')
    set -- $u; [ -n "${1:-}" ] || continue; [ "$1" -lt $(( $(date +%s) - ${t%.*} )) ] || continue; case "${2:-}" in running|degraded) ;; *) continue;; esac; break; done
  sleep 20; G='for m in /data /data-medisk; do findmnt -n -o TARGET,SOURCE --mountpoint $m || echo "$m NOT-mounted"; done; echo "k3s-agent=$(systemctl is-active k3s-agent)"; for x in $(systemd-escape -p --suffix=mount /data /data-medisk) k3s-agent.service; do echo "$x $(systemctl show -p ActiveState,Result,ActiveEnterTimestampMonotonic,ActiveEnterTimestamp $x | tr "\n" " ")"; done; systemctl show -p RequiresMountsFor,After k3s-agent | tr " " "\n" | grep -E "RequiresMountsFor|data" | tr "\n" " "; echo; journalctl -b --no-pager -o short-iso-precise | grep -E "Mounting /data|Mounted /data|Dependency failed|Starting k3s-agent|Started k3s-agent|Failed to start k3s-agent|systemd-fsck@.*(Finished|Failed|killed)|local-fs.target" | head -24 | cut -c1-220'
  echo "$G" | /root/gx.sh $v 60 | grep -v '^\[exit' | sed "s/^/bootgate $v ($n): /" | tee -a $L
  local pods=$(kc "kubectl get pod -A --no-headers --field-selector spec.nodeName=$n 2>/dev/null | wc -l; kubectl get node $n -o jsonpath='{.status.conditions[?(@.type==\"Ready\")].status}'" 60 | tr '\n' ' '); log "bootgate $v ($n): pods bound to the node / node Ready: $pods"
  local miss=$(echo 'for m in /data /data-medisk; do findmnt -n --mountpoint $m >/dev/null || echo $m; done' | /root/gx.sh $v 30 | grep -v '^\[exit' | tr '\n' ' ')
  if [ -n "$(echo $miss)" ]; then log "bootgate $v ($n): MISSING $miss; k3s-agent $(echo 'systemctl is-active k3s-agent' | /root/gx.sh $v 20 | grep -v '^\[exit' | tail -1) -> e2fsck -p + mount, start k3s-agent (user: \"Mount it and continue\")"
    for m in $miss; do echo "d=\$(findmnt -s -n -o SOURCE --target $m); d=\$(blkid -t \"\$d\" -o device 2>/dev/null || findfs \"\$d\"); echo dev=\$d; e2fsck -p \$d; echo e2fsck-rc=\$?; mount $m; echo mount-rc=\$?" | /root/gx.sh $v 300 | grep -v '^\[exit' | sed "s/^/bootgate $v $m: /" | tee -a $L; done
    echo 'systemctl start k3s-agent; sleep 5; echo "k3s-agent=$(systemctl is-active k3s-agent)"' | /root/gx.sh $v 120 | grep -v '^\[exit' | sed "s/^/bootgate $v: /" | tee -a $L; fi
  for i in $(seq 1 40); do st=$(kc "kubectl -n hope-v2 get pod -o jsonpath='{range .items[?(@.spec.nodeName==\"$n\")]}{.metadata.name} {.status.containerStatuses[0].ready}{\"\\n\"}{end}' | grep '^hope-silo-ha'" 30 | tail -1); echo "$st" | grep -q ' true' && break; sleep 10; done
  log "bootgate: SILO pod on $n: ${st:-none}"; }
klogs() {  # $1 case id, $2 from epoch, $3 to epoch, $4 PV: attach-detach / taint-eviction lines from every k3s server, Longhorn manager lines
  local v; for v in 610 611 612; do echo "journalctl -u k3s --no-pager -o short-iso-precise --since @${2%.*} --until @${3%.*} | grep -E 'taint_eviction|Multi-Attach|AttachVolume|DetachVolume|VolumesAreAttached|attach_detach|e15w|$4' | grep -E 'e15|$4' | cut -c1-600" | /root/gx.sh $v 120 2>/dev/null | grep -v '^\[exit' > $B/r3-$1-kcm-$v.log; done
  kc "kubectl -n longhorn-system logs -l app=longhorn-manager --since-time=\$(date -u -d @${2%.*} +%Y-%m-%dT%H:%M:%SZ) --prefix --timestamps --tail=-1 2>/dev/null | grep '$4' | cut -c1-600" 300 > $B/r3-$1-lhmgr.log
  log "$1 logs: kcm $(cat $B/r3-$1-kcm-61?.log | wc -l) lines, longhorn-manager $(wc -l < $B/r3-$1-lhmgr.log) lines"; }
c4t() { local id=$1 kind=$2 s PV n i ts; kc "bash /root/e15/e15-setup.sh tags lab-cpu-1 lab-cpu-3" 60 | sed "s/^/$id tags: /" | tee -a $L
  kc "TOL=30 bash /root/e15/e15-w.sh up $kind" 900 | sed "s/^/$id up: /" | tee -a $L; PV=$(kc "bash /root/e15/e15-w.sh pv" 60 | tail -1)
  kc "kubectl -n e15 get pod -l app=e15w -o jsonpath='{.items[0].spec.nodeName} {.items[0].spec.tolerations}'" 60 | sed "s/^/$id pod: /" | tee -a $L
  s=$(volwait $PV "attached/healthy/lab-cpu-1 .*lab-cpu-3:running"); log "$id volume $PV before: $s"
  echo "$s" | grep -q TIMEOUT && { log "$id ERROR: volume not healthy on lab-cpu-1 + lab-cpu-3"; finish $id; return 1; }
  startwatch $id lab-cpu-1 $PV; sleep 60; chk88; ts=$(ep); vmstop 620
  for i in $(seq 1 240); do n=$(kc "grep -l ' ack ' /root/e15/$id/logs/*.log 2>/dev/null | wc -l" 30 | tail -1); [ "${n:-0}" -ge 2 ] && break; sleep 5; done
  log "$id pod logs with acks: ${n:-0} at $(ep) (poll every ~5 s; exact time from the logs)"; vmstart 620; medisk 620 $ts
  s=$(volwait $PV "attached/healthy/" 240); log "$id volume after qm start: $s at $(ep)"; sleep 30; klogs $id $((${ts%.*}-60)) $(date +%s) $PV; finish $id; hgate "after $id" || true; }
c5() { local id=c5 s PV n i ts t1; kc "bash /root/e15/e15-setup.sh tags lab-cpu-3 lab-cpu-4" 60 | sed "s/^/$id tags: /" | tee -a $L
  kc "NODES=lab-cpu-1 bash /root/e15/e15-w.sh up deploy" 900 | sed "s/^/$id up: /" | tee -a $L; PV=$(kc "bash /root/e15/e15-w.sh pv" 60 | tail -1)
  s=$(volwait $PV "attached/healthy/lab-cpu-1 .*lab-cpu-[34]:running .*lab-cpu-[34]:running"); log "$id volume $PV before: $s"
  echo "$s" | grep -q TIMEOUT && { log "$id ERROR: volume not attached on lab-cpu-1 with replicas on lab-cpu-3 + lab-cpu-4"; finish $id; return 1; }
  startwatch $id lab-cpu-1,lab-cpu-3,lab-cpu-4 $PV; sleep 60; chk88; ts=$(ep)
  ( vmstop 622 ) & ( vmstop 623 ) & wait; log "$id both replica nodes stopped"; sleep 240; ( vmstart 622 ) & ( vmstart 623 ) & wait
  medisk 622 $ts; medisk 623 $ts
  s=$(volwait $PV "attached/healthy/" 240); log "$id volume after qm start: $s at $(ep)"; t1=$(ep)
  for i in $(seq 1 120); do n=$(kc "awk -v t=${t1%.*} '\$2==\"ack\" && \$4>t' /root/e15/$id/logs/*.log 2>/dev/null | wc -l" 30 | tail -1); [ "${n:-0}" -ge 20 ] && break; sleep 5; done
  log "$id acks after the volume check: ${n:-0} at $(ep)"; sleep 30; klogs $id $((${ts%.*}-60)) $(date +%s) $PV; finish $id; hgate "after $id" || true; }
# ---- E-15 r3 END (2026-11-29): the chain hung in c5's `( vmstop 622 ) & ( vmstop 623 ) & wait` (wait also waits for the disk watcher
# subshell), so 622/623 stayed off 03:48:56-05:07Z (~78 min, not 240 s). L-LAB started both by hand at 05:07Z (run approval) and killed
# the chain without its trap. This finishes c5 only, then the EXIT trap tears down e15 and restores the lab.
log "E-15 r3 END script: finishing c5 (622/623 off ~78 min)"
PV=pvc-dd64e115-4d25-4aa7-88db-93d2b9d3314c; TS=1795924135; T1=1795928826
medisk 622 $TS; medisk 623 $TS
s=$(volwait $PV "attached/healthy/" 240); log "c5 volume after qm start: $s at $(ep)"; t1=$(ep)
for i in $(seq 1 120); do n=$(kc "awk -v t=${t1%.*} '\$2==\"ack\" && \$4>t' /root/e15/c5/logs/*.log 2>/dev/null | wc -l" 30 | tail -1); [ "${n:-0}" -ge 20 ] && break; sleep 5; done
log "c5 acks after the volume check: ${n:-0} at $(ep)"; sleep 30; klogs c5 $((TS-60)) $(date +%s) $PV; finish c5; hgate "after c5" || true; silo "after c5"
log "E15R3-END-DONE"

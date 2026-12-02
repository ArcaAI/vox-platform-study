#!/bin/bash
# TASK-1184 E-13 r6b chain (pve-node1) = r6 continued after the 05:31Z freeze: same Cluster and api process, no setup; the VM-stop
# victim excludes nodes holding the PG primary, the Vault leader or a CNPG operator pod (user: "Use lab-cpu-4 instead (Recommended)").
# --- r6 header ---
# TASK-1184 E-13 r6 chain (pve-node1): real Valkey Cluster failover. User's own word in the L-LAB session 2026-11-29: "Yes, run E-13 r6
# (Recommended)" (Cluster up + client switch, VM stop x1 of the VM holding a primary, NetworkChaos partition x1 of a primary pod, restore
# Sentinel, delete the Cluster / PVCs / test data / recordings, lab-disk prune + fstrim) and "Yes, if needed (Recommended)" (VM 411
# fstrim / if the gate still fails after the lab-disk trims). Plan: E-13 §16. api sha-6b534db1 (no build), probe e4-probe-r13.mjs.
# Cases on ONE api process (the one started by the switch): e13r6-1-vmstop (n100 x 200 s, stop at +90 s, VM off 240 s, hold 400 s),
# e13r6-2-partition (n100 x 200 s, partition at +90 s for 60 s, hold 200 s). EXIT trap: chaos removed, VMs running, Sentinel restored.
set -uo pipefail
L=/root/e13/e13r6-chain.log  # r6b appends to the same log; log() { echo "$(date -u +%T) $*" | tee -a $L; }
K='export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; N=hope-v2'
kc() { echo "$K; $1" | /root/gx.sh 610 ${2:-120} | grep -v '^\[exit' || true; }
lvm() { pvesm status | awk '$1=="local-lvm"{print $7}'; }
trim() { for v in 620 621 622 623; do echo "k3s crictl rmi --prune >/dev/null 2>&1; fstrim / ; fstrim /data" | /root/gx.sh $v 300 >/dev/null 2>&1; done; log "local-lvm after prune + trim $(lvm)"; }
T411=0
lvmgate() { local i; for i in 1 2 3; do trim; LVM_ONLY=1 LVM_STOP=86.5 /root/quiet.sh >/dev/null && return 0; log "local-lvm >= 86.5 % ($1, try $i): wait 90 s"; sleep 90; done
  if [ $T411 = 0 ]; then T411=1; n=$(echo "docker ps --format '{{.Names}}' | grep -c runner-" | /root/gx.sh 411 30 | grep -v '^\[exit' | tail -1)
    if [ "${n:-1}" = 0 ]; then log "VM 411 trim #10 (user: \"Yes, if needed\"): before local-lvm $(lvm), vm-411-disk-1 $(lvs --noheadings -o data_percent pve/vm-411-disk-1 | tr -d ' ')"
      echo "fstrim -v /" | /root/gx.sh 411 300 | grep -v '^\[exit' | sed 's/^/vm411: /' | tee -a $L; log "VM 411 trim #10 after: local-lvm $(lvm), vm-411-disk-1 $(lvs --noheadings -o data_percent pve/vm-411-disk-1 | tr -d ' ')"
      LVM_ONLY=1 LVM_STOP=86.5 /root/quiet.sh >/dev/null && return 0; else log "VM 411 has $n CI job containers: no trim"; fi; fi
  return 1; }
gate() { local c i; for i in $(seq 1 ${2:-30}); do c=$(kc "nr=\$(kubectl -n \$N get pod --no-headers | grep -v -E 'Completed|gpu-process-exporter' | awk '{split(\$2,a,\"/\"); if (a[1]!=a[2] || \$3!=\"Running\") print \$1}' | wc -l)
    st=\$(kubectl -n \$N exec hope-valkey-cluster-0 -c valkey -- sh -c 'valkey-cli --no-auth-warning cluster info' </dev/null 2>/dev/null | grep -o 'cluster_state:[a-z]*')
    m=\$(kubectl -n \$N exec hope-valkey-cluster-0 -c valkey -- sh -c 'valkey-cli --no-auth-warning cluster nodes' </dev/null 2>/dev/null | awk '\$3 ~ /master/ && \$3 !~ /fail/ && \$9 != \"\"' | wc -l)
    s=\$(kubectl -n \$N exec hope-valkey-cluster-0 -c valkey -- sh -c 'valkey-cli --no-auth-warning cluster nodes' </dev/null 2>/dev/null | awk '\$3 ~ /slave/ && \$3 !~ /fail/ && \$8==\"connected\"' | wc -l)
    echo \"notready=\$nr \$st masters=\$m replicas=\$s\"" 120 | tail -1)
  echo "$c" | grep -q 'notready=0 cluster_state:ok masters=3 replicas=3' && { log "gate $1: $c (try $i)"; return 0; }; sleep 10; done
  log "gate $1 FAILED: $c"; return 1; }
SWITCHED=0; RESTORED=0
restore() { [ $RESTORED = 1 ] && return; RESTORED=1; log "restore start"
  for v in 620 621 622 623; do st=$(qm status $v | awk '{print $2}'); [ "$st" != running ] && { log "restore: VM $v is $st -> qm start"; qm start $v; }; done
  echo "pkill -f 'e4-probe-r13.mjs.*e13r6' && echo probe-killed" | /root/gx.sh 630 30 | grep -v '^\[exit' | tee -a $L
  kc "for c in \$(kubectl -n \$N get networkchaos -o name 2>/dev/null | grep '/e13-'); do kubectl -n \$N annotate \$c chaos-mesh.org/cleanFinalizer=forced --overwrite >/dev/null; kubectl -n \$N delete \$c --wait=false; done; sleep 10; for c in \$(kubectl -n \$N get networkchaos -o name 2>/dev/null | grep '/e13-'); do kubectl -n \$N patch \$c --type=merge -p '{\"metadata\":{\"finalizers\":[]}}'; done; echo networkchaos-left=\$(kubectl get networkchaos -A --no-headers 2>/dev/null | wc -l)" 120 | sed 's/^/restore: /' | tee -a $L
  kc "systemctl list-units --plain --no-legend 'e13watch-*' | awk '{print \$1}' | xargs -r systemctl stop; echo watch-stopped" 30 | tee -a $L
  if [ $SWITCHED = 1 ]; then kc "bash /root/e13/e13-updown.sh down" 2400 | sed 's/^/down: /' | tee -a $L; fi
  apifollow "after restore down"
  kc "python3 /root/e10-setting.py stt.batch.engine '\"dramatiq\"'; bash /root/lab-settings.sh set stt.streaming.audioTrimIntervalS 30 2>&1 | tail -1; python3 /root/e10-setting.py stt.batch.engine; python3 /root/e10-setting.py stt.streaming.audioTrimIntervalS" 120 | sed 's/^/settings: /' | tee -a $L
  kc "DAY=\$(date -u +%Y/%m/%d) bash /root/e13/e13-silo-clean.sh 2>&1 | tail -3" 300 | sed 's/^/recordings after restore: /' | tee -a $L
  kc "bash /root/e14/e14-check.sh 2>&1 | tail -3" 300 | sed 's/^/check: /' | tee -a $L
  trim; log "restore done; local-lvm $(lvm)"; }
trap restore EXIT
clean() { local t0 t1; t0=$(awk '/probe-started/{print int($1)}' /root/e13/$1/events.log | tail -1); t1=$(awk '/ done$/{print int($1)}' /root/e13/$1/events.log | tail -1)
  kc "bash /root/e13/e13-keyclean.sh $((t0-300))-$((t1+60)) --delete" 900 | sed "s/^/valkey keys $1: /" | tee -a $L
  kc "DAY=\$(date -u +%Y/%m/%d) bash /root/e13/e13-silo-clean.sh 2>&1 | tail -3" 300 | sed "s/^/recordings $1: /" | tee -a $L; }
apiscan() { kc "for p in \$(kubectl -n \$N get pod -l app=hope-api -o name); do echo \"\${p#pod/} node=\$(kubectl -n \$N get \$p -o jsonpath='{.spec.nodeName}') start=\$(kubectl -n \$N get \$p -o jsonpath='{.status.startTime}') restarts=\$(kubectl -n \$N get \$p -o jsonpath='{.status.containerStatuses[0].restartCount}') binding_unavailable=\$(kubectl -n \$N logs \$p -c api | grep -c 'binding store unavailable') store_503=\$(kubectl -n \$N logs \$p -c api | grep -c 'Stream session store is unavailable') timed_out=\$(kubectl -n \$N logs \$p -c api | grep -c 'Command timed out') redis_error=\$(kubectl -n \$N logs \$p -c api | grep -ci 'redis error') durability_failed=\$(kubectl -n \$N logs \$p -c api | grep -c 'Audio durability wait failed')\"; done" 120 | sed "s/^/api $1: /" | tee -a $L; }
apifollow() { kc "mkdir -p /root/e13/apilogs; for p in \$(kubectl -n \$N get pod -l app=hope-api -o name); do n=\${p#pod/}; systemctl is-active -q e13apilog-\$n || systemd-run --collect --quiet --unit=e13apilog-\$n sh -c \"export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; for i in \\\$(seq 1 120); do if kubectl -n hope-v2 logs --tail=1 \$p -c api >/dev/null 2>&1; then break; fi; sleep 1; done; kubectl -n hope-v2 logs -f --timestamps \$p -c api > /root/e13/apilogs/\$n.log 2>&1\"; echo \"follow \$n start=\$(kubectl -n \$N get \$p -o jsonpath='{.status.startTime}')\"; done" 60 | sed "s/^/apilog $1: /" | tee -a $L; }
pick() {  # $1 = vmstop|partition: a master pod not on the api pod's node; for vmstop also alone on its node (no other Cluster pod)
  kc "an=\$(kubectl -n \$N get pod -l app=hope-api -o jsonpath='{.items[0].spec.nodeName}'); pp=\$(kubectl -n \$N get cluster.postgresql.cnpg.io hope-pg -o jsonpath='{.status.currentPrimary}'); un=\$(kubectl -n \$N get pod \$pp -o jsonpath='{.spec.nodeName}'); for v in 0 1 2; do kubectl -n \$N exec hope-vault-\$v -c vault -- vault status -format=json 2>/dev/null | jq -e '.is_self==true' >/dev/null && un=\"\$un \$(kubectl -n \$N get pod hope-vault-\$v -o jsonpath='{.spec.nodeName}')\"; done; un=\"\$un \$(kubectl get pod -A -l app.kubernetes.io/name=cloudnative-pg -o jsonpath='{.items[*].spec.nodeName}')\"; echo \"unsafe (pg primary, vault leader, cnpg operator): \$un\"; kubectl -n \$N get pod -l app=hope-valkey-cluster -o jsonpath='{range .items[*]}{.metadata.name} {.spec.nodeName}{\"\\n\"}{end}' > /tmp/e13pods; m=\$(kubectl -n \$N exec hope-valkey-cluster-0 -c valkey -- sh -c 'valkey-cli --no-auth-warning cluster nodes' </dev/null | awk '\$3 ~ /master/ && \$3 !~ /fail/ && \$9 != \"\" {split(\$2,a,\",\"); h=a[2]; sub(/\\..*/,\"\",h); print h}' | sort)
    for p in \$m; do n=\$(awk -v p=\$p '\$1==p{print \$2}' /tmp/e13pods); [ \"\$n\" = \"\$an\" ] && continue; [ \"$1\" = vmstop ] && echo \" \$un \" | grep -q \" \$n \" && { echo \"skip \$p \$n (unsafe node)\"; continue; }; c=\$(awk -v n=\$n '\$2==n' /tmp/e13pods | wc -l); echo \"cand \$p \$n others=\$((c-1)) api_node=\$an\"; done" 60 | tee -a $L > /tmp/e13r6-pick
  if [ "$1" = vmstop ]; then v=$(awk '$1=="cand" && $4=="others=0"{print $2; exit}' /tmp/e13r6-pick); [ -n "$v" ] || v=$(awk '$1=="cand"{print $2; exit}' /tmp/e13r6-pick); echo "$v"; else awk '$1=="cand"{print $2; exit}' /tmp/e13r6-pick; fi; }
log "E-13 r6b start (continues r6 on the SAME Cluster and api process; user: \"Use lab-cpu-4 instead (Recommended)\"); local-lvm $(lvm)"
SWITCHED=1; apifollow "r6b start"; gate "r6b start" || { log "STOP: gate failed at r6b start"; exit 1; }; apiscan "r6b start"
R=e13r6-1-vmstop; log "aborted $R (frozen 05:31:06Z before the stop, chain killed): stop its probe and watcher, delete its test data"
echo "systemctl stop e13probe-$R 2>/dev/null; pkill -f 'e4-probe-r13.mjs.*e13-$R'; echo probe-stopped" | /root/gx.sh 630 30 | grep -v '^\[exit' | tee -a $L
kc "systemctl stop e13watch-$R 2>/dev/null; echo watch-stopped" 30 | tee -a $L
echo "$(date -u +%s.%N | cut -c1-14) done (aborted before the stop)" >> /root/e13/$R/events.log; sleep 20; clean $R
lvmgate "before vmstop" || { log "HOLD local-lvm >= 86.5 % before vmstop: ending"; exit 1; }
V=$(pick vmstop); log "vmstop victim: ${V:-NONE}"; [ -n "$V" ] || { log "STOP: no primary alone on a node other than the api's"; exit 1; }
R=e13r6-1b-vmstop; log "run $R"; VICTIM_POD=$V PROBE=e4-probe-r13.mjs DOWN_S=240 bash /root/e13/e13-case-r6.sh $R vmstop 100 200 90 400 >> $L 2>&1 || log "run $R exit $?"
apiscan "after $R"; clean $R
grep -q 'BOOTGATE: a data disk is NOT mounted' /root/e13/$R/events.log && log "NOTE: data disk not mounted after the VM restart (see events.log)"
gate "after $R" 60 || { log "STOP: gate failed after $R"; exit 1; }
lvmgate "before partition" || { log "HOLD local-lvm >= 86.5 % before partition: ending"; exit 1; }
V=$(pick partition); log "partition victim: ${V:-NONE}"; [ -n "$V" ] || { log "STOP: no primary off the api node"; exit 1; }
R=e13r6-2-partition; log "run $R"; VICTIM_POD=$V PROBE=e4-probe-r13.mjs PART_S=60 bash /root/e13/e13-case-r6.sh $R partition 100 200 90 200 >> $L 2>&1 || log "run $R exit $?"
apiscan "after $R"; clean $R
gate "after $R" 60 || log "gate after $R failed"
log "E13R6-DONE"

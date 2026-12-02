#!/bin/bash
# TASK-1184 E-13 r8 chain (pve-node1): r7's VM-stop case with the layout arranged on purpose, api sha-be0f4f6b (F-E13-11 fix).
# User's own word in the L-LAB session 2026-11-29: "Yes, run r8 (Recommended)" (trims, Cluster up, role changes only, VM stop x1 on
# a VM holding neither the api, the PG primary, the Vault leader nor a CNPG operator, full cleanup and restore), "Yes, one retry
# (Recommended)" (one extra Cluster down/up if no eligible VM holds two Cluster pods) and "Yes, if needed (Recommended)" (VM 411
# fstrim /). Plan: E-13 §21. e13-arrange.py (lab-srv-1) makes one eligible node hold a primary P + the ONLY replica R of another
# shard (CLUSTER FAILOVER / CLUSTER REPLICATE, no pod moves); then e13r8-vmstop (n100 x 200 s, qm stop at +90 s, off 240 s, hold
# 400 s, EARLY_S=40, verifier with the D-13 view fix). API12 (env) must match the api digest.
# --- r6 header ---
# TASK-1184 E-13 r6 chain (pve-node1): real Valkey Cluster failover. User's own word in the L-LAB session 2026-11-29: "Yes, run E-13 r6
# (Recommended)" (Cluster up + client switch, VM stop x1 of the VM holding a primary, NetworkChaos partition x1 of a primary pod, restore
# Sentinel, delete the Cluster / PVCs / test data / recordings, lab-disk prune + fstrim) and "Yes, if needed (Recommended)" (VM 411
# fstrim / if the gate still fails after the lab-disk trims). Plan: E-13 §16. api sha-6b534db1 (no build), probe e4-probe-r13.mjs.
# Cases on ONE api process (the one started by the switch): e13r6-1-vmstop (n100 x 200 s, stop at +90 s, VM off 240 s, hold 400 s),
# e13r6-2-partition (n100 x 200 s, partition at +90 s for 60 s, hold 200 s). EXIT trap: chaos removed, VMs running, Sentinel restored.
set -uo pipefail
L=/root/e13/e13r8-chain.log
log() { echo "$(date -u +%T) $*" | tee -a $L; }
type log >/dev/null 2>&1 || { echo 'log() missing' >&2; exit 2; }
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
  kc "systemctl stop e13xlen 2>/dev/null; echo xlen-stopped" 30 | tee -a $L
  for v in 620 621 622 623; do st=$(qm status $v | awk '{print $2}'); [ "$st" != running ] && { log "restore: VM $v is $st -> qm start"; qm start $v; }; done
  echo "pkill -f 'e4-probe-r13.mjs.*e13r8' && echo probe-killed" | /root/gx.sh 630 30 | grep -v '^\[exit' | tee -a $L
  kc "for c in \$(kubectl -n \$N get networkchaos -o name 2>/dev/null | grep '/e13-'); do kubectl -n \$N annotate \$c chaos-mesh.org/cleanFinalizer=forced --overwrite >/dev/null; kubectl -n \$N delete \$c --wait=false; done; sleep 10; for c in \$(kubectl -n \$N get networkchaos -o name 2>/dev/null | grep '/e13-'); do kubectl -n \$N patch \$c --type=merge -p '{\"metadata\":{\"finalizers\":[]}}'; done; echo networkchaos-left=\$(kubectl get networkchaos -A --no-headers 2>/dev/null | wc -l)" 120 | sed 's/^/restore: /' | tee -a $L
  kc "systemctl list-units --plain --no-legend 'e13watch-*' | awk '{print \$1}' | xargs -r systemctl stop; echo watch-stopped" 30 | tee -a $L
  if [ $SWITCHED = 1 ]; then kc "bash /root/e13/e13-updown.sh down" 2400 | sed 's/^/down: /' | tee -a $L; fi
  apifollow "after restore down"
  kc "python3 /root/e10-setting.py stt.batch.engine '\"dramatiq\"'; bash /root/lab-settings.sh set stt.streaming.audioTrimIntervalS 30 2>&1 | tail -1; python3 /root/e10-setting.py stt.batch.engine; python3 /root/e10-setting.py stt.streaming.audioTrimIntervalS" 120 | sed 's/^/settings: /' | tee -a $L
  kc "DAY=\$(date -u +%Y/%m/%d) bash /root/e13/e13-silo-clean.sh 2>&1 | tail -3" 300 | sed 's/^/recordings after restore: /' | tee -a $L
  kc "bash /root/e14/e14-check.sh 2>&1 | tail -3" 300 | sed 's/^/check: /' | tee -a $L
  trim; log "restore done; local-lvm $(lvm)"; }
trap restore EXIT
clean() { local t0 t1; t0=$(awk '/probe-started/{print int($1)}' /root/e13/$1/events.log | tail -1); t1=$(tail -1 /root/e13/$1/events.log | awk '{print int($1)}')
  kc "bash /root/e13/e13-keyclean.sh $((t0-300))-$((t1+60)) --delete" 900 | sed "s/^/valkey keys $1: /" | tee -a $L
  kc "DAY=\$(date -u +%Y/%m/%d) bash /root/e13/e13-silo-clean.sh 2>&1 | tail -3" 300 | sed "s/^/recordings $1: /" | tee -a $L; }
apiscan() { kc "for p in \$(kubectl -n \$N get pod -l app=hope-api -o name); do echo \"\${p#pod/} node=\$(kubectl -n \$N get \$p -o jsonpath='{.spec.nodeName}') start=\$(kubectl -n \$N get \$p -o jsonpath='{.status.startTime}') restarts=\$(kubectl -n \$N get \$p -o jsonpath='{.status.containerStatuses[0].restartCount}') binding_unavailable=\$(kubectl -n \$N logs \$p -c api | grep -c 'binding store unavailable') store_503=\$(kubectl -n \$N logs \$p -c api | grep -c 'Stream session store is unavailable') timed_out=\$(kubectl -n \$N logs \$p -c api | grep -c 'Command timed out') redis_error=\$(kubectl -n \$N logs \$p -c api | grep -ci 'redis error') durability_failed=\$(kubectl -n \$N logs \$p -c api | grep -c 'Audio durability wait failed')\"; done" 120 | sed "s/^/api $1: /" | tee -a $L; }
apifollow() { kc "mkdir -p /root/e13/apilogs; for p in \$(kubectl -n \$N get pod -l app=hope-api -o name); do n=\${p#pod/}; systemctl is-active -q e13apilog-\$n || systemd-run --collect --quiet --unit=e13apilog-\$n sh -c \"export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; for i in \\\$(seq 1 120); do if kubectl -n hope-v2 logs --tail=1 \$p -c api >/dev/null 2>&1; then break; fi; sleep 1; done; kubectl -n hope-v2 logs -f --timestamps \$p -c api > /root/e13/apilogs/\$n.log 2>&1\"; echo \"follow \$n start=\$(kubectl -n \$N get \$p -o jsonpath='{.status.startTime}')\"; done" 60 | sed "s/^/apilog $1: /" | tee -a $L; }
pick() {  # $1 = vmstop|partition: a master pod not on the api pod's node; for vmstop also alone on its node (no other Cluster pod)
  kc "an=\$(kubectl -n \$N get pod -l app=hope-api -o jsonpath='{.items[0].spec.nodeName}'); kubectl -n \$N get pod -l app=hope-valkey-cluster -o jsonpath='{range .items[*]}{.metadata.name} {.spec.nodeName}{\"\\n\"}{end}' > /tmp/e13pods; m=\$(kubectl -n \$N exec hope-valkey-cluster-0 -c valkey -- sh -c 'valkey-cli --no-auth-warning cluster nodes' </dev/null | awk '\$3 ~ /master/ && \$3 !~ /fail/ && \$9 != \"\" {split(\$2,a,\",\"); h=a[2]; sub(/\\..*/,\"\",h); print h}' | sort)
    for p in \$m; do n=\$(awk -v p=\$p '\$1==p{print \$2}' /tmp/e13pods); [ \"\$n\" = \"\$an\" ] && continue; c=\$(awk -v n=\$n '\$2==n' /tmp/e13pods | wc -l); echo \"cand \$p \$n others=\$((c-1)) api_node=\$an\"; done" 60 | tee -a $L > /tmp/e13r6-pick
  if [ "$1" = vmstop ]; then awk '$4=="others=0"{print $2; exit}' /tmp/e13r6-pick; else awk '{print $2; exit}' /tmp/e13r6-pick; fi; }
pick7() {  # vmstop victim: primary off the api node and the unsafe nodes, whose node also holds another shard's replica
  kc "an=\$(kubectl -n \$N get pod -l app=hope-api -o jsonpath='{.items[0].spec.nodeName}'); pp=\$(kubectl -n \$N get cluster.postgresql.cnpg.io hope-pg -o jsonpath='{.status.currentPrimary}'); un=\$(kubectl -n \$N get pod \$pp -o jsonpath='{.spec.nodeName}'); for v in 0 1 2; do kubectl -n \$N exec hope-vault-\$v -c vault -- vault status -format=json 2>/dev/null | jq -e '.is_self==true' >/dev/null && un=\"\$un \$(kubectl -n \$N get pod hope-vault-\$v -o jsonpath='{.spec.nodeName}')\"; done; un=\"\$un \$(kubectl get pod -A -l app.kubernetes.io/name=cloudnative-pg -o jsonpath='{.items[*].spec.nodeName}')\"; echo \"api \$an\"; echo \"unsafe \$un\"; kubectl -n \$N get pod -l app=hope-valkey-cluster -o jsonpath='{range .items[*]}{\"pod \"}{.metadata.name} {.spec.nodeName}{\"\\n\"}{end}'; kubectl -n \$N exec hope-valkey-cluster-0 -c valkey -- sh -c 'valkey-cli --no-auth-warning cluster nodes' </dev/null | awk '\$3 !~ /fail/ {split(\$2,a,\",\"); h=a[2]; sub(/\\..*/,\"\",h); print \"cn\", \$1, h, \$3, \$4}'" 60 > /tmp/e13r7-pick7
  awk '$1=="api"{an=$2} $1=="unsafe"{for(i=2;i<=NF;i++) un[$i]=1} $1=="pod"{node[$2]=$3} $1=="cn"{id[$3]=$2; fl[$3]=$4; ms[$3]=$5; host[$2]=$3}
    END { for (p in fl) if (fl[p] ~ /master/) { n=node[p]; if (n==an || (n in un)) { print "skip", p, n, (n==an?"api-node":"unsafe-node") > "/dev/stderr"; continue }
            own=0; for (s in fl) if (fl[s] ~ /slave/ && ms[s]==id[p] && node[s]==n) own=1; if (own) { print "skip", p, n, "own-replica-on-node" > "/dev/stderr"; continue }
            for (s in fl) if (fl[s] ~ /slave/ && node[s]==n && ms[s]!=id[p]) { print p, n, s, host[ms[s]]; exit } } }' /tmp/e13r7-pick7 2>>$L | head -1; }
log "E-13 r8 start (arranged layout + VM stop, api sha-be0f4f6b); local-lvm $(lvm)"
ad=$(kc "for d in hope-api hope-checkpoint-worker hope-model-publisher; do kubectl -n \$N get deploy \$d -o jsonpath='{.spec.template.spec.containers[0].image}' | grep -o 'sha256:[0-9a-f]\{12\}'; done | sort -u | tr '\n' ' '" 60 | tail -1)
log "api digest(s): $ad"; [ "$(echo $ad)" = "sha256:${API12:?API12 = first 12 hex of the sha-be0f4f6b api digest}" ] || { log "STOP: api is not the r8 build ($API12)"; exit 1; }
lvmgate "start" || { log "STOP local-lvm >= 86.5 % (start gate)"; exit 1; }
kc "SHOW=1 bash /root/e13/e13-silo-clean.sh" 120 | sed "s/^/silo before r6: /" | tee -a $L
kc "python3 /root/e10-setting.py stt.batch.engine '\"temporal\"'; bash /root/lab-settings.sh set stt.streaming.audioTrimIntervalS 0 2>&1 | tail -1" 120 | sed 's/^/settings: /' | tee -a $L
SWITCHED=1; log "cluster up + client switch (the api started by this switch serves both cases)"
kc "bash /root/e13/e13-updown.sh up" 2400 | sed "s/^/up: /" | tee -a $L
apifollow "after switch"
grep -q "^up: .*ERROR cluster not ok" $L && { log "STOP: cluster not ok"; exit 1; }
gate "after switch" || { log "STOP: gate failed after the switch"; exit 1; }
apiscan "after switch"
XL=/root/e13/e13r8-xlen.txt; rm -f $XL
kc "systemctl stop e13xlen 2>/dev/null; systemctl reset-failed e13xlen 2>/dev/null; systemd-run --quiet --collect --unit=e13xlen bash /root/e13/e13-xlen.sh $XL 3600; echo xlen-sampler-started" 30 | tee -a $L
arrange() { kc "python3 /root/e13/e13-arrange.py 2>&1; echo arrange-rc=\$?" 900 | sed "s/^/arrange $1: /" | tee -a $L > /tmp/e13r8-arrange; }
arrange try1
if grep -q 'arrange-rc=3' /tmp/e13r8-arrange; then
  log "no eligible node holds two Cluster pods: one Cluster down/up for a new placement (user: \"Yes, one retry (Recommended)\")"
  kc "systemctl stop e13xlen 2>/dev/null; echo xlen-paused" 30 | tee -a $L
  kc "bash /root/e13/e13-updown.sh down" 2400 | sed 's/^/re-down: /' | tee -a $L
  lvmgate "before the re-placement" || { log "HOLD local-lvm >= 86.5 % before the re-placement: ending"; exit 1; }
  kc "bash /root/e13/e13-updown.sh up" 2400 | sed 's/^/re-up: /' | tee -a $L
  grep -q "^re-up: .*ERROR cluster not ok" $L && { log "STOP: cluster not ok after the re-placement"; exit 1; }
  apifollow "after re-placement"; gate "after re-placement" || { log "STOP: gate failed after the re-placement"; exit 1; }; apiscan "after re-placement"
  kc "systemctl reset-failed e13xlen 2>/dev/null; systemd-run --quiet --collect --unit=e13xlen bash /root/e13/e13-xlen.sh ${XL}2 3600; echo xlen-sampler-restarted" 30 | tee -a $L
  arrange try2
fi
T=$(grep -o 'TARGET .*' /tmp/e13r8-arrange | tail -1 | sed 's/^TARGET //')
if [ -z "$T" ]; then log "SKIP vmstop: the layout could not be arranged (see the arrange lines)"; log "E13R8-DONE"; exit 0; fi
log "arranged: $T (node P R R's-primary)"
gate "after arrangement" || { log "STOP: gate failed after the arrangement"; exit 1; }
kc "kubectl -n \$N exec hope-valkey-cluster-0 -c valkey -- sh -c 'valkey-cli --no-auth-warning cluster info' | grep -E 'cluster_state|cluster_known_nodes|cluster_size'" 30 | sed 's/^/before probe: /' | tee -a $L
P7=$(pick7); log "cross-check pick7: ${P7:-NONE}"
set -- $T; X=$1; V=$2
lvmgate "before vmstop" || { log "HOLD local-lvm >= 86.5 % before vmstop: ending"; exit 1; }
R=e13r8-vmstop; log "run $R (victim $V on $X, which also holds $3 = the only replica of $4)"; VICTIM_POD=$V PROBE=e4-probe-r13.mjs DOWN_S=240 EARLY_S=40 bash /root/e13/e13-case-r7.sh $R vmstop 100 200 90 400 >> $L 2>&1 || log "run $R exit $?"
apiscan "after $R"
kc "for p in 0 1 2 3 4 5; do echo hope-valkey-cluster-\$p \$(kubectl -n \$N get pod hope-valkey-cluster-\$p -o jsonpath='{.status.containerStatuses[0].restartCount} {.status.containerStatuses[0].ready} {.spec.nodeName}'); done" 60 | sed 's/^/valkey pods after: /' | tee -a $L
clean $R
grep -q 'BOOTGATE: a data disk is NOT mounted' /root/e13/$R/events.log && log "NOTE: data disk not mounted after the VM restart (see events.log)"
gate "after $R" 30 || log "gate after $R failed (expected if F-E13-12 recurred)"
kc "systemctl stop e13xlen 2>/dev/null; cat /root/e13/e13r8-xlen.txt2 >> $XL 2>/dev/null; echo xlen-sampler-stopped lines=\$(wc -l < $XL)" 30 | tee -a $L
log "E13R8-DONE"

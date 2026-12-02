#!/bin/bash
# TASK-1184 E-6 r11 = r10 re-run on the F-E6-9 fix (OD-W7-62, WAITAOF 1 N; api sha-01d393aa = dev-2.3 378794a53, digest 851e7d9e86d5).
# Plan: E-6 §20. User (L-LAB session, 2026-11-28): "Yes, deploy and run r11 (Recommended)": deploy api only, NetworkChaos delay 300 ms
# primary -> hope-valkey-2 per run (finalizers cleared), 4 hard power-offs of VM 620, replica-priority 0 (placement) and 10 on hope-valkey-2
# in case B, the r4 prep, AOF move-aside, mount, prune + fstrim on 620-623, deletion of each run's keys and recordings (also after the restore).
# Runs: a1 = case A; b1..b3 = case B (LAG_PRIO=10). Otherwise identical to e6chain-r10.sh. Probe e4-probe-r9.mjs.
# ---- from e6chain.sh ----
# Valkey at the E-2d recommendation (limits.cpu 2, io-threads 1) + memory 3Gi, maxmemory 2048mb (ConfigMap, so a replacement pod
# keeps it). STT x3 synthetic at 6Gi, audio trim OFF (0: the verifier needs every entry), entitlement 600, hope-api 3/3 with
# REQUIRED anti-affinity, durability replica as deployed. Cases (e6-case.sh): podkill, vmstop, partition; 300 x 100 s, kill +45 s.
# Before each case: trim / and /data on 620-623, gate local-lvm < 86.5 %. After: that run's closed synthetic sessions UNLINKed,
# recordings deleted. STOP: local-lvm >= 88 % (quiet.sh), primary used_memory >= 80 % of maxmemory (kills the probe).
# EXIT trap restores everything (ConfigMap 512mb + limits cpu 1 / memory 1Gi in one rollout, only once used_memory < 400 MB).
set -uo pipefail
RUNS=${*:-a1 b1 b2 b3}; NSESS=${NSESS:-300}
L=/root/e6/e6r11-chain.log; mkdir -p /root/e6; log() { echo "$(date -u +%T) $*" | tee -a $L; }
K='export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; N=hope-v2'
kc() { echo "$K; $1" | /root/gx.sh 610 ${2:-120} | grep -v '^\[exit' || true; }
trim() { for v in 620 621 622 623; do echo "fstrim -v /; fstrim -v /data" | /root/gx.sh $v 300 | grep -v '^\[exit' | tr '\n' ' ' | sed "s/^/trim $v: /"; echo; done | tee -a $L; log "local-lvm after trim $(lvs --noheadings -o data_percent pve/data | tr -d ' ')%"; }
vmem() { kc "p=\$(bash /root/e6/e6-prim.sh | cut -d' ' -f1); kubectl -n \$N exec \$p -c valkey -- sh -c 'REDISCLI_AUTH=\$(cat /valkey-users-secret/default) valkey-cli --no-auth-warning info memory' </dev/null | tr -d '\r' | awk -F: '/^used_memory:/{u=\$2} /^maxmemory:/{m=\$2} END{printf \"%d %d %d\", u/1e6, m/1e6, (m>0?u*100/m:0)}'" 60 | tail -1; }
CMP() { kc "kubectl -n \$N get cm hope-valkey-config -o json | jq -c --arg m \"$1\" '.data[\"valkey.conf\"] |= sub(\"maxmemory [0-9a-z]+\"; \"maxmemory \"+\$m)' | kubectl apply -f - >/dev/null && kubectl -n \$N get cm hope-valkey-config -o jsonpath='{.data.valkey\\.conf}' | grep '^maxmemory '" 60; }
UP='[{"op":"replace","path":"/spec/template/spec/containers/0/resources/limits/cpu","value":"2"},{"op":"replace","path":"/spec/template/spec/containers/0/resources/limits/memory","value":"4Gi"}]'
DOWN='[{"op":"replace","path":"/spec/template/spec/containers/0/resources/limits/cpu","value":"1"},{"op":"replace","path":"/spec/template/spec/containers/0/resources/limits/memory","value":"1Gi"}]'
VC='REDISCLI_AUTH=$(cat /valkey-users-secret/default) valkey-cli --no-auth-warning'
gate() { local c i; for i in $(seq 1 ${GATE_TRIES:-30}); do c=$(kc "nr=\$(kubectl -n \$N get pod --no-headers | grep -v -E 'Completed|gpu-process-exporter' | awk '{split(\$2,a,\"/\"); if (a[1]!=a[2] || \$3!=\"Running\") print \$1}' | wc -l)
    p=\$(bash /root/e6/e6-prim.sh | cut -d' ' -f1); rs=\$(kubectl -n \$N exec \$p -c valkey -- sh -c 'REDISCLI_AUTH=\$(cat /valkey-users-secret/default) valkey-cli --no-auth-warning info replication' </dev/null | grep -c 'state=online')
    ag=\$(for s in 0 1 2; do timeout 10 kubectl -n \$N exec hope-valkey-sentinel-\$s -c sentinel -- sh -c 'REDISCLI_AUTH=\"\$(cat /valkey-users-secret/sentinel)\" valkey-cli --user sentinel -p 26379 SENTINEL get-master-addr-by-name hope' </dev/null 2>/dev/null | head -1; done | sort -u | wc -l)
    echo \"notready=\$nr primary=\$p online_replicas=\$rs sentinel_views=\$ag\"" 120 | tail -1)
  echo "$c" | grep -q 'notready=0 .*online_replicas=2 sentinel_views=1' && { log "gate $1: $c (try $i)"; return 0; }; sleep 10; done
  log "gate $1 FAILED after $i tries: $c"; return 1; }
aofcompact() { kc "for p in 0 1 2; do kubectl -n \$N exec hope-valkey-\$p -c valkey -- sh -c '$VC bgrewriteaof' </dev/null; done; sleep 20
    for p in 0 1 2; do for i in \$(seq 1 30); do x=\$(kubectl -n \$N exec hope-valkey-\$p -c valkey -- sh -c '$VC info persistence' </dev/null | tr -d '\\r' | grep -E '^aof_rewrite_in_progress:|^aof_base_size:' | tr '\\n' ' '); echo \"\$x\" | grep -q 'in_progress:0' && break; sleep 5; done; echo \"hope-valkey-\$p \$x\"; done" 600 | sed 's/^/aof: /' | tee -a $L; }
aofheal() {  # $1 = run dir. Only the Valkey pod on the VM the case stopped, only on the AOF format error (user: "Yes, auto move-aside")
  local vn p vm d ts; vn=$(awk '/kill vmstop/{print $6}' $1/events.log | tr -d '()'); [ -n "$vn" ] || return 0
  for i in $(seq 1 30); do p=$(kc "for q in 0 1 2; do [ \"\$(kubectl -n \$N get pod hope-valkey-\$q -o jsonpath='{.spec.nodeName}')\" = $vn ] && kubectl -n \$N logs hope-valkey-\$q -c valkey --previous --tail=5 2>/dev/null | grep -q 'Bad file format reading the append only file' && echo hope-valkey-\$q; done" 120 | grep '^hope-valkey' | head -1)
    [ -n "$p" ] && break; kc "kubectl -n \$N get pod -l app.kubernetes.io/name=valkey --no-headers 2>/dev/null | grep -v sentinel | grep -c ' 2/2 '" 30 | grep -q '^3$' && { log "aofheal: all Valkey pods Ready, nothing to do"; return 0; }; sleep 20; done
  [ -n "$p" ] || { log "aofheal: no AOF format error found on $vn"; return 0; }
  vm=$((619 + ${vn##lab-cpu-})); ts=$(date -u +%Y%m%dT%H%MZ)
  d=$(kc "kubectl get pv \$(kubectl -n \$N get pvc valkey-data-$p -o jsonpath='{.spec.volumeName}') -o jsonpath='{.spec.hostPath.path}{.spec.local.path}'" 30 | tail -1)
  log "aofheal: $p on $vn (VM $vm) crash-loops on the AOF format error; dir $d"
  printf '%s\n' "D=$d" 'F=$(ls $D/appendonlydir/*.incr.aof | tail -1); ls -l $D/appendonlydir; cat $D/appendonlydir/*.manifest' \
    'python3 - "$F" <<PY' 'import sys' 'd=open(sys.argv[1],"rb").read(); nz=len(d.rstrip(b"\0")); print("file",sys.argv[1],"size",len(d),"last_nonzero",nz,"zero_tail",len(d)-nz); print("tail",repr(d[max(0,nz-160):nz]))' 'PY' \
    "mv \$D/appendonlydir \$D/appendonlydir.bad-$ts && echo moved appendonlydir.bad-$ts" | /root/gx.sh $vm 120 | grep -v '^\[exit' | sed 's/^/aofheal: /' | tee -a $L | tee $1/aofheal.txt
  kc "kubectl -n \$N delete pod $p --wait=false; sleep 10; kubectl -n \$N wait pod/$p --for=condition=Ready --timeout=300s" 360 | sed 's/^/aofheal: /' | tee -a $L; }
RESTORED=0
restore() { [ $RESTORED = 1 ] && return; RESTORED=1; log "restore start"
  kc "for c in \$(kubectl -n \$N get networkchaos -o name 2>/dev/null); do kubectl -n \$N annotate \$c chaos-mesh.org/cleanFinalizer=forced --overwrite >/dev/null; kubectl -n \$N delete \$c --wait=false; done; echo networkchaos-left=\$(kubectl get networkchaos -A --no-headers 2>/dev/null | wc -l)" 120 | sed "s/^/restore: /" | tee -a $L
  kc "for q in 0 1 2; do kubectl -n \$N exec hope-valkey-\$q -c valkey -- sh -c '$VC config set replica-priority 100' </dev/null >/dev/null; done; echo prio-100-all; for u in \$(systemctl list-units --plain --no-legend 'e6off-*' | awk '{print \$1}'); do systemctl stop \$u; done; echo offsets-stopped" 120 | sed 's/^/restore: /' | tee -a $L
  [ -n "${WDPID:-}" ] && kill $WDPID 2>/dev/null
  echo "pkill -f 'e4-probe-r9.mjs.*e6r11-' && echo probe-killed" | /root/gx.sh 630 30 | grep -v '^\[exit' | tee -a $L
  kc "kubectl -n \$N get networkchaos -o name 2>/dev/null | grep '/e6-' | xargs -r kubectl -n \$N delete | grep -c deleted; systemctl stop e6watch 2>/dev/null; echo chaos+watch-cleared" 60 | tee -a $L
  for i in $(seq 1 30); do m=$(vmem); set -- $m; [ -n "${1:-}" ] && [ "$1" -lt 400 ] && break; log "restore waits: primary used_memory ${1:-?} MB >= 400 (would not fit 512mb)"; sleep 20; done
  log "restore: used_memory ${1:-?} MB"; aofcompact; CMP 512mb | sed 's/^/cm: /' | tee -a $L
  kc "bash /root/e2d/e2d-failwatch.sh restore-e6 '$DOWN'" 1500 | tee -a $L
  kc "for p in 0 1 2; do echo \"hope-valkey-\$p \$(kubectl -n \$N exec hope-valkey-\$p -c valkey -- sh -c 'REDISCLI_AUTH=\$(cat /valkey-users-secret/default) valkey-cli --no-auth-warning config get maxmemory' </dev/null | tail -1) \$(kubectl -n \$N get pod hope-valkey-\$p -o jsonpath='{.spec.containers[0].resources.limits}')\"; done" 120 | tee -a $L
  kc "bash /root/lab-entitlement.sh clear 2>&1 | tail -1; bash /root/lab-settings.sh set stt.streaming.audioTrimIntervalS 30 2>&1 | tail -1
    kubectl -n \$N patch deploy hope-stt --type json -p '[{\"op\":\"replace\",\"path\":\"/spec/template/spec/containers/0/resources/limits/memory\",\"value\":\"4Gi\"}]' >/dev/null && echo stt-mem-4Gi
    kubectl apply -f /root/e6r11-hpa-stt.saved.json 2>&1 | tail -1; kubectl apply -f /root/e6r11-hpa-api.saved.json 2>&1 | tail -1
    kubectl -n \$N scale deploy/hope-stt --replicas=2; kubectl -n \$N rollout restart deploy/hope-api >/dev/null
    kubectl -n \$N rollout status deploy/hope-stt --timeout=900s | tail -1; kubectl -n \$N rollout status deploy/hope-api --timeout=600s | tail -1
    kubectl -n \$N patch deploy hope-api --type json -p \"[{\\\"op\\\":\\\"replace\\\",\\\"path\\\":\\\"/spec/template/spec/affinity\\\",\\\"value\\\":\$(cat /root/e6r11-api-affinity.saved.json)}]\" >/dev/null && echo api-affinity-restored; kubectl -n \$N get hpa hope-stt hope-api --no-headers; kubectl -n \$N get deploy hope-stt -o jsonpath='{.spec.template.spec.containers[0].resources.limits}'" 1500 | tee -a $L
  v=$(kc "for p in 0 1 2; do echo \"\$(kubectl -n \$N get pod hope-valkey-\$p -o jsonpath='{.spec.containers[0].resources.limits.cpu}/{.spec.containers[0].resources.limits.memory}') \$(kubectl -n \$N exec hope-valkey-\$p -c valkey -- sh -c '$VC config get maxmemory' </dev/null | tail -1)\"; done" 120)
  log "restore check valkey: $(echo $v)"; [ "$(echo "$v" | grep -c '^1/1Gi 536870912')" = 3 ] || log "RESTORE INCOMPLETE: Valkey not at cpu 1 / 1Gi / 512mb on all three"
  gate restore || log "RESTORE INCOMPLETE: cluster gate failed"
  kc "DAY=\$(date -u +%Y/%m/%d) bash /root/e13/e13-silo-clean.sh" 300 | sed "s/^/recordings after restore: /" | tee -a $L
  trim; log "restore done"; }
trap restore EXIT
log "E-6 r11 start; runs: $RUNS; local-lvm $(pvesm status | awk '$1=="local-lvm"{print $7}')"
trim; LVM_ONLY=1 LVM_STOP=86.5 /root/quiet.sh >/dev/null || { log "STOP local-lvm >= 86.5 % (start gate)"; exit 1; }
gate start || { log "STOP: cluster gate failed before prep"; exit 1; }
ad=$(kc "for d in hope-api hope-checkpoint-worker hope-model-publisher; do kubectl -n \$N get deploy \$d -o jsonpath='{.spec.template.spec.containers[0].image}' | grep -o 'sha256:[0-9a-f]\{12\}'; done | sort -u | tr '\n' ' '" 60 | tail -1)
log "api digest(s): $ad"; [ "$(echo $ad)" = "sha256:851e7d9e86d5" ] || { log "STOP: api is not sha-01d393aa (851e7d9e86d5)"; exit 1; }
kc "kubectl -n \$N get hpa hope-stt -o json | jq 'del(.metadata.resourceVersion,.metadata.uid,.metadata.creationTimestamp,.metadata.managedFields,.metadata.generation,.status)' > /root/e6r11-hpa-stt.saved.json
    kubectl -n \$N get hpa hope-api -o json | jq 'del(.metadata.resourceVersion,.metadata.uid,.metadata.creationTimestamp,.metadata.managedFields,.metadata.generation,.status)' > /root/e6r11-hpa-api.saved.json
    jq -c '.spec|[.minReplicas,.maxReplicas]' /root/e6r11-hpa-stt.saved.json /root/e6r11-hpa-api.saved.json | tr '\n' ' '
    kubectl -n \$N get deploy hope-api -o json | jq -c .spec.template.spec.affinity > /root/e6r11-api-affinity.saved.json; echo; cat /root/e6r11-api-affinity.saved.json
    kubectl -n \$N patch deploy hope-api --type json -p '[{\"op\":\"replace\",\"path\":\"/spec/template/spec/affinity\",\"value\":{\"podAntiAffinity\":{\"requiredDuringSchedulingIgnoredDuringExecution\":[{\"labelSelector\":{\"matchLabels\":{\"app\":\"hope-api\"}},\"topologyKey\":\"kubernetes.io/hostname\"}]}}}]' >/dev/null && echo api-anti-affinity-required
    kubectl -n \$N patch hpa hope-api --type merge -p '{\"spec\":{\"minReplicas\":3,\"maxReplicas\":3}}' >/dev/null && echo hpa-api-3" 60 | sed 's/^/saved: /' | tee -a $L
log "flush test keys (all closed synthetic sessions, no consultation, created before now)"
kc "bash /root/e2d/e2d-keyclean.sh 0-$(date +%s) --delete" 900 | sed 's/^/flush: /' | tee -a $L
log "Valkey: ConfigMap maxmemory 2048mb, limits cpu 2 / memory 4Gi (one rollout)"
CMP 2048mb | sed 's/^/cm: /' | tee -a $L
kc "bash /root/e2d/e2d-failwatch.sh e6-up '$UP'" 1500 | tee -a $L
kc "for p in 0 1 2; do echo \"hope-valkey-\$p \$(kubectl -n \$N exec hope-valkey-\$p -c valkey -- sh -c 'REDISCLI_AUTH=\$(cat /valkey-users-secret/default) valkey-cli --no-auth-warning config get maxmemory; REDISCLI_AUTH=\$(cat /valkey-users-secret/default) valkey-cli --no-auth-warning config get io-threads' </dev/null | tr '\n' ' ') \$(kubectl -n \$N get pod hope-valkey-\$p -o jsonpath='{.spec.containers[0].resources.limits}')\"; done" 120 | tee -a $L | grep -c 2147483648 | grep -q 3 || { log "ERROR maxmemory not 2048mb on all three: restoring"; exit 1; }
log "prep: entitlement 600, trim 0, STT x3 synthetic at limits.memory 6Gi, hope-api 3"
kc "bash /root/lab-entitlement.sh set 600 2>&1 | tail -1; bash /root/lab-settings.sh set stt.streaming.audioTrimIntervalS 0 2>&1 | tail -1
    kubectl -n \$N patch hpa hope-stt --type merge -p '{\"spec\":{\"minReplicas\":3,\"maxReplicas\":3}}' >/dev/null && echo hpa-stt-3
    kubectl -n \$N patch deploy hope-stt --type json -p '[{\"op\":\"replace\",\"path\":\"/spec/template/spec/containers/0/resources/limits/memory\",\"value\":\"6Gi\"}]' >/dev/null && echo stt-mem-6Gi
    sleep 45; kubectl -n \$N scale deploy/hope-stt --replicas=3 >/dev/null; kubectl -n \$N rollout restart deploy/hope-api >/dev/null
    kubectl -n \$N rollout status deploy/hope-stt --timeout=900s | tail -1; kubectl -n \$N rollout status deploy/hope-api --timeout=600s | tail -1" 1600 | tee -a $L
R0=$(date +%s); OK=0
while [ $(( $(date +%s) - R0 )) -le 300 ]; do
  c=$(kc "e=\$(kubectl -n \$N get deploy hope-stt -o json | jq -r '[.spec.template.spec.containers[0].env[].name|select(.==\"STT_SYNTHETIC_ASR\")]|length')
    pods=\$(kubectl -n \$N get pod -l app=hope-stt -o go-template='{{range .items}}{{if not .metadata.deletionTimestamp}}{{.metadata.name}}:{{.spec.nodeName}} {{end}}{{end}}')
    ap=0; for pn in \$pods; do p=\${pn%%:*}; kubectl -n \$N logs \$p -c stt 2>/dev/null | grep stt.control_plane.applied | grep audioTrimIntervalS | tail -1 | grep -q '\"source\":\"db\"' && ap=\$((ap+1)); done
    ent=\$(bash /root/lab-entitlement.sh show 2>&1 | grep -o '\"maxConcurrentSessions\": [0-9]*' | grep -o '[0-9]*\$')
    api=\$(kubectl -n \$N get deploy hope-api -o jsonpath='{.status.readyReplicas}')
    echo \"synthetic=\$e pods=\$pods trim0=\$ap ent=\$ent api=\$api\"" 120)
  echo "$c" | grep -q 'synthetic=1 ' && echo "$c" | grep -q 'trim0=3 ' && echo "$c" | grep -q 'ent=600' && echo "$c" | grep -q 'api=3' && { OK=1; break; }
  sleep 15; done
log "prep check after $(( $(date +%s) - R0 )) s: $c"
[ $OK = 1 ] || { log "ERROR prep not in place: restoring"; exit 1; }
( while true; do m=$(vmem); set -- $m; if [ -n "${3:-}" ] && [ "$3" -ge 80 ]; then log "STOP Valkey $3 % >= 80: killing the probe"; echo "pkill -f 'e4-probe-r9.mjs.*e6r11-'" | /root/gx.sh 630 30 >/dev/null; touch /root/e6/stop; fi; sleep 10; done ) & WDPID=$!
lvmgate() { local i; for i in 1 2 3; do trim; LVM_ONLY=1 LVM_STOP=86.5 /root/quiet.sh >/dev/null && return 0
    log "local-lvm >= 86.5 % ($1, try $i): crictl rmi --prune on 620-623, wait 90 s"; for v in 620 621 622 623; do echo "k3s crictl rmi --prune >/dev/null 2>&1; echo pruned" | /root/gx.sh $v 300 >/dev/null 2>&1; done; sleep 90; done; return 1; }
placeprim() { local t p; for t in 1 2 3 4; do p=$(kc "bash /root/e6/e6-prim.sh" 60 | tail -1); set -- $p
    [ "${2:-}" = lab-cpu-1 ] && { log "place: primary $p (try $t)"; return 0; }
    kc "for q in 0 1 2; do [ hope-valkey-\$q = ${1:-x} ] && continue; n=\$(kubectl -n \$N get pod hope-valkey-\$q -o jsonpath='{.spec.nodeName}'); [ \$n != lab-cpu-1 ] && kubectl -n \$N exec hope-valkey-\$q -c valkey -- sh -c '$VC config set replica-priority 0' </dev/null >/dev/null && echo prio0 hope-valkey-\$q; done; sleep 15
      kubectl -n \$N exec hope-valkey-sentinel-1 -c sentinel -- sh -c 'REDISCLI_AUTH=\"\$(cat /valkey-users-secret/sentinel)\" valkey-cli --user sentinel -p 26379 SENTINEL FAILOVER hope' </dev/null; sleep 30
      for q in 0 1 2; do kubectl -n \$N exec hope-valkey-\$q -c valkey -- sh -c '$VC config set replica-priority 100' </dev/null >/dev/null; done; echo prio-100-all" 180 | sed "s/^/place try $t: /" | tee -a $L
  done; p=$(kc "bash /root/e6/e6-prim.sh" 60 | tail -1); log "place: primary $p after 4 tries"; set -- $p; [ "${2:-}" = lab-cpu-1 ]; }
prioverify() { local i v; for i in $(seq 1 12); do v=$(kc "for q in 0 1 2; do echo \"hope-valkey-\$q \$(kubectl -n \$N exec hope-valkey-\$q -c valkey -- sh -c '$VC config get replica-priority' </dev/null | tail -1)\"; done; kubectl -n \$N exec hope-valkey-sentinel-1 -c sentinel -- sh -c 'REDISCLI_AUTH=\"\$(cat /valkey-users-secret/sentinel)\" valkey-cli --user sentinel -p 26379 SENTINEL replicas hope' </dev/null | grep -A1 -E '^(name|slave-priority)$' | grep -v -E '^(name|slave-priority|--)$' | paste - - | tr '\n' ' '" 60 | tr '\n' ' ')
    echo "$v" | grep -q 'hope-valkey-0 100 hope-valkey-1 100 hope-valkey-2 100' && [ "$(echo "$v" | grep -o -E ':6379[[:space:]]+100' | wc -l)" = 2 ] && { log "priority check: $v"; return 0; }; sleep 10; done
  log "priority check FAILED: $v"; return 1; }
mountwatch() {  # $1 VM, $2 node, $3 case start epoch: once the VM has rebooted and systemd is up, check /data-medisk; mount it if missing
  local i u st m; for i in $(seq 1 120); do sleep 15
    u=$(echo 'printf "%s %s\n" "$(cut -d. -f1 /proc/uptime)" "$(systemctl is-system-running 2>/dev/null)"; findmnt -n /data-medisk >/dev/null && echo mounted || echo NOT-mounted' | /root/gx.sh $1 20 2>/dev/null | grep -v '^\[exit' | tr '\n' ' ')
    set -- $1 $2 $3 $u; [ -n "${4:-}" ] || continue; [ "$4" -lt $(( $(date +%s) - $3 )) ] || continue; case "${5:-}" in running|degraded) ;; *) continue;; esac
    log "mountwatch VM $1: uptime $4 s, systemd $5, /data-medisk $6"; [ "$6" = NOT-mounted ] || return 0
    echo 'journalctl -b --no-pager -u "systemd-fsck@dev-disk-by\x2duuid-*" | tail -6; mount /data-medisk; echo mount-rc=$?; findmnt -n -o SOURCE,FSTYPE,OPTIONS /data-medisk' | /root/gx.sh $1 60 | grep -v '^\[exit' | sed "s/^/mountwatch: /" | tee -a $L
    for i in $(seq 1 30); do st=$(kc "kubectl -n \$N get pod -o wide --no-headers | awk '/^hope-silo-ha/ && \$7==\"$2\" {print \$1,\$2,\$3}'" 30 | tail -1); echo "$st" | grep -q '1/1 Running' && break; sleep 10; done
    log "mountwatch: SILO pod on $2: $st"; return 0; done; log "mountwatch VM $1: no rebooted state seen in 30 min"; }
for r in $RUNS; do R=e6r11-$r
  lvmgate "before $R" || { log "HOLD local-lvm >= 86.5 % before $R: ending"; exit 1; }
  gate "before $R" || { log "STOP: cluster gate failed before $R"; exit 1; }
  placeprim || log "place: primary NOT on lab-cpu-1; the case stops the VM that holds it"
  prioverify || { log "STOP: replica-priority not 100 everywhere before $R"; exit 1; }
  gate "before $R (placed)" || { log "STOP: cluster gate failed after placing the primary"; exit 1; }
  P=$(kc "bash /root/e6/e6-prim.sh" 60 | tail -1); set -- $P; VMV=$((619 + ${2##lab-cpu-})); log "valkey before $R: $(vmem) (used MB, max MB, %); primary $P (VM $VMV)"
  kc "rm -rf /root/e6/$R-off; systemctl reset-failed e6off-$R >/dev/null 2>&1; systemd-run --quiet --collect --unit=e6off-$R bash /root/e6/e6-offsets.sh /root/e6/$R-off; echo offsets-started" 30 | tee -a $L
  log "run $R"; TC=$(date +%s); ( mountwatch $VMV $2 $TC ) & MWPID=$!
  case $r in b*) LP=10;; *) LP=;; esac; log "lag case $r: LAG_POD=hope-valkey-2 LAG_MS=${LAG_MS:-300} LAG_PRIO=${LP:-none}"
  LAG_POD=hope-valkey-2 LAG_MS=${LAG_MS:-300} LAG_AT=85 LAG_PRIO=$LP STAGGER=450 PROBE=e4-probe-r9.mjs PROBE_ARGS= bash /root/e6/e6-case.sh $R vmstop-lag $NSESS 110 115 300 >> $L 2>&1 || log "run $R exit $?"
  kc "kubectl -n \$N delete networkchaos e6-$R --ignore-not-found --wait=false >/dev/null 2>&1; echo networkchaos-left=\$(kubectl get networkchaos -A --no-headers 2>/dev/null | wc -l)" 60 | tee -a $L
  wait $MWPID 2>/dev/null
  kc "touch /root/e6/$R-off/STOP; sleep 4; systemctl stop e6off-$R 2>/dev/null; cd /root/e6 && wc -l $R-off/*.log | tr '\n' ' '; tar czf /root/e6/$R-off.tgz $R-off" 120 | sed "s/^/offsets $R: /" | tee -a $L
  echo "base64 -w0 /root/e6/$R-off.tgz" | /root/gx.sh 610 300 2>/dev/null | grep -v '^\[exit' | tr -d '\n' | base64 -d > /root/e6/$R/offsets.tgz; log "offsets $R pulled: $(wc -c < /root/e6/$R/offsets.tgz) bytes"
  t0=$(awk '/probe-started/{print int($1)}' /root/e6/$R/events.log | tail -1); t1=$(awk '/ done$/{print int($1)}' /root/e6/$R/events.log | tail -1)
  kc "bash /root/e2d/e2d-keyclean.sh $((t0-300))-$((t1+60)) --delete" 900 | sed "s/^/valkey keys $R: /" | tee -a $L
  kc "DAY=\$(date -u +%Y/%m/%d) bash /root/e13/e13-silo-clean.sh" 300 | sed "s/^/recordings $R: /" | tee -a $L
  aofcompact
  [ -f /root/e6/stop ] && { log "STOP rule hit in $R: ending"; rm -f /root/e6/stop; break; }
  grep -q 'cluster-check notready=0 .*online_replicas=2 sentinel_views=1' /root/e6/$R/events.log || { log "cluster check after $R failed: $(grep cluster-check /root/e6/$R/events.log | tail -1)"; aofheal /root/e6/$R; gate "after $R (healed)" || { log "STOP: cluster gate failed after $R"; break; }; }
done
log "E6-CASES-DONE"

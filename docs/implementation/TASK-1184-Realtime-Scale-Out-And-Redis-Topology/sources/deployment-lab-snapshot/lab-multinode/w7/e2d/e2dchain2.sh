#!/bin/bash
# TASK-1184 E-2d part 2 (owner "Flush test keys, rerun B-400 + C"), sha-e8ca4e26. pve-node1 as root. Copy of e2dchain.sh with
# runs B-g3-400 (cpu 2), C-g3-300 and C-g3-400 (cpu 2 + io-threads 4), and after EACH run e2d-keyclean.sh --delete for that run's
# own window (closed synthetic sessions only) plus the recordings, so no run inherits memory from another.
# From e2chain5.sh (E-2c). Gateways 3 (HPA 3/3, REQUIRED anti-affinity), mode single, hope-stt x3 synthetic at limits.memory 6Gi
# (from 4Gi: E-2c's STT OOM at 400), entitlement 600, trim 10, STAGGER 450 ms, 360 s. Durability replica as deployed (no change).
# Steps: A M baseline (Valkey limits.cpu 1, io-threads 1): g3-300, g3-400 | B limits.cpu 2 (StatefulSet rollout = a Sentinel
# failover, recorded by e2d-failwatch.sh): g3-300, g3-400 | C cpu 2 + io-threads 4 (CONFIG SET on all three, no restart): same.
# STOP: local-lvm >= 88 %, primary used_memory >= 80 % of maxmemory (kills the driver). After each run: recordings deleted.
# EXIT trap restores: io-threads 1, limits.cpu 1 (rollout, recorded), STT 4Gi + HPA 2/2, hope-api HPA + affinity, entitlement, trim 30.
set -uo pipefail
L=/root/e2/e2d2-chain.log; mkdir -p /root/e2; log() { echo "$(date -u +%T) $*" | tee -a $L; }
K='export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; N=hope-v2'
kc() { echo "$K; $1" | /root/gx.sh 610 ${2:-120} | grep -v '^\[exit' || true; }
quiet() { local ok=0; while [ $ok -lt 3 ]; do p=$(pgrep -f 'kvm -id 411 ' | head -1); c=$(top -bn2 -d5 -p $p | awk '/^ *'$p' /{v=$9} END{print int(v)}'); if [ "${c:-0}" -lt 150 ]; then ok=$((ok+1)); else ok=0; log "waiting: vm411 cpu=$c"; fi; sleep 20; done; }
VX='for p in hope-valkey-0 hope-valkey-1 hope-valkey-2; do kubectl -n $N exec $p -c valkey -- sh -c "REDISCLI_AUTH=\$(cat /valkey-users-secret/default) valkey-cli --no-auth-warning config set io-threads IOT" | tr "\n" " "; done'
CPU1='[{"op":"replace","path":"/spec/template/spec/containers/0/resources/limits/cpu","value":"1"}]'
CPU2='[{"op":"replace","path":"/spec/template/spec/containers/0/resources/limits/cpu","value":"2"}]'
RESTORED=0
restore() { [ $RESTORED = 1 ] && return; RESTORED=1; log "restore start"
  [ -n "${WDPID:-}" ] && kill $WDPID 2>/dev/null
  kc "${VX//IOT/1}; echo io-threads-1" 60 | tee -a $L
  c=$(kc "kubectl -n \$N get sts hope-valkey -o jsonpath='{.spec.template.spec.containers[0].resources.limits.cpu}'" 30 | tr -d ' \n')
  [ "$c" = 1 ] || kc "bash /root/e2d/e2d-failwatch.sh restore-cpu1 '$CPU1'" 1200 | tee -a $L
  kc "bash /root/lab-entitlement.sh clear 2>&1 | tail -1; bash /root/lab-settings.sh set stt.streaming.audioTrimIntervalS 30 2>&1 | tail -1
    kubectl -n \$N patch deploy hope-stt --type json -p '[{\"op\":\"replace\",\"path\":\"/spec/template/spec/containers/0/resources/limits/memory\",\"value\":\"4Gi\"}]' >/dev/null && echo stt-mem-4Gi
    kubectl apply -f /root/e2d2-hpa-stt.saved.json 2>&1 | tail -1; kubectl apply -f /root/e2d2-hpa-api.saved.json 2>&1 | tail -1
    kubectl -n \$N scale deploy/hope-stt --replicas=2; kubectl -n \$N rollout restart deploy/hope-api >/dev/null
    kubectl -n \$N rollout status deploy/hope-stt --timeout=900s | tail -1; kubectl -n \$N rollout status deploy/hope-api --timeout=600s | tail -1
    kubectl -n \$N patch deploy hope-api --type json -p \"[{\\\"op\\\":\\\"replace\\\",\\\"path\\\":\\\"/spec/template/spec/affinity\\\",\\\"value\\\":\$(cat /root/e2d2-api-affinity.saved.json)}]\" >/dev/null && echo api-affinity-restored; kubectl -n \$N get hpa hope-stt hope-api --no-headers; kubectl -n \$N get deploy hope-stt -o jsonpath='{.spec.template.spec.containers[0].resources.limits}'" 1500 | tee -a $L
  log "restore done"; }
trap restore EXIT
log "E-2d start; local-lvm $(pvesm status | awk '$1=="local-lvm"{print $7}')"
LVM_ONLY=1 LVM_STOP=86.5 /root/quiet.sh || { log "STOP local-lvm >= 86.5 % (start gate)"; exit 1; }
kc "kubectl -n \$N get hpa hope-stt -o json | jq 'del(.metadata.resourceVersion,.metadata.uid,.metadata.creationTimestamp,.metadata.managedFields,.metadata.generation,.status)' > /root/e2d2-hpa-stt.saved.json
    kubectl -n \$N get hpa hope-api -o json | jq 'del(.metadata.resourceVersion,.metadata.uid,.metadata.creationTimestamp,.metadata.managedFields,.metadata.generation,.status)' > /root/e2d2-hpa-api.saved.json
    jq -c '.spec|[.minReplicas,.maxReplicas]' /root/e2d2-hpa-stt.saved.json /root/e2d2-hpa-api.saved.json | tr '\n' ' '
    kubectl -n \$N get deploy hope-api -o json | jq -c .spec.template.spec.affinity > /root/e2d2-api-affinity.saved.json; echo; cat /root/e2d2-api-affinity.saved.json
    kubectl -n \$N patch deploy hope-api --type json -p '[{\"op\":\"replace\",\"path\":\"/spec/template/spec/affinity\",\"value\":{\"podAntiAffinity\":{\"requiredDuringSchedulingIgnoredDuringExecution\":[{\"labelSelector\":{\"matchLabels\":{\"app\":\"hope-api\"}},\"topologyKey\":\"kubernetes.io/hostname\"}]}}}]' >/dev/null && echo api-anti-affinity-required" 60 | sed 's/^/saved: /' | tee -a $L
log "prep: entitlement 600, trim 10, STT x3 synthetic at limits.memory 6Gi"
kc "bash /root/lab-entitlement.sh set 600 2>&1 | tail -1; bash /root/lab-settings.sh set stt.streaming.audioTrimIntervalS 10 2>&1 | tail -1
    kubectl -n \$N patch hpa hope-stt --type merge -p '{\"spec\":{\"minReplicas\":3,\"maxReplicas\":3}}' >/dev/null && echo hpa-stt-3
    kubectl -n \$N patch deploy hope-stt --type json -p '[{\"op\":\"replace\",\"path\":\"/spec/template/spec/containers/0/resources/limits/memory\",\"value\":\"6Gi\"}]' >/dev/null && echo stt-mem-6Gi
    sleep 45; kubectl -n \$N scale deploy/hope-stt --replicas=3 >/dev/null; kubectl -n \$N rollout status deploy/hope-stt --timeout=900s | tail -1" 1000 | tee -a $L
R0=$(date +%s); OK=0
while [ $(( $(date +%s) - R0 )) -le 240 ]; do
  c=$(kc "e=\$(kubectl -n \$N get deploy hope-stt -o json | jq -r '[.spec.template.spec.containers[0].env[].name|select(.==\"STT_SYNTHETIC_ASR\")]|length')
    mem=\$(kubectl -n \$N get deploy hope-stt -o jsonpath='{.spec.template.spec.containers[0].resources.limits.memory}')
    pods=\$(kubectl -n \$N get pod -l app=hope-stt -o go-template='{{range .items}}{{if not .metadata.deletionTimestamp}}{{.metadata.name}}:{{.spec.nodeName}} {{end}}{{end}}')
    ap=0; for pn in \$pods; do p=\${pn%%:*}; [ \$(kubectl -n \$N logs \$p -c stt 2>/dev/null | grep stt.control_plane.applied | grep -c audioTrimIntervalS) -ge 1 ] && ap=\$((ap+1)); done
    ent=\$(bash /root/lab-entitlement.sh show 2>&1 | grep -o '\"maxConcurrentSessions\": [0-9]*' | grep -o '[0-9]*\$')
    echo \"synthetic=\$e mem=\$mem pods=\$pods applied=\$ap ent=\$ent\"" 120)
  echo "$c" | grep -q 'synthetic=1 ' && echo "$c" | grep -q 'mem=6Gi ' && echo "$c" | grep -q 'applied=3 ' && echo "$c" | grep -q 'ent=600' && { OK=1; break; }
  sleep 15; done
log "prep check after $(( $(date +%s) - R0 )) s: $c"
[ $OK = 1 ] || { log "ERROR prep not in place: restoring"; exit 1; }
( while true; do u=$(kc "VP=\$(kubectl -n \$N exec hope-valkey-sentinel-0 -c sentinel -- sh -c 'REDISCLI_AUTH=\"\$(cat /valkey-users-secret/sentinel)\" valkey-cli --user sentinel -p 26379 SENTINEL get-master-addr-by-name hope' | head -1 | cut -d. -f1); kubectl -n \$N exec \$VP -c valkey -- sh -c 'REDISCLI_AUTH=\$(cat /valkey-users-secret/default) valkey-cli --no-auth-warning info memory' | tr -d '\r' | awk -F: '/^used_memory:/{u=\$2} /^maxmemory:/{m=\$2} END{print int(u*100/m)}'" 30 | tr -d '\n ')
    if [ -n "$u" ] && [ "$u" -ge 80 ] 2>/dev/null; then log "STOP Valkey ${u}% >= 80: killing the load driver"; echo "pkill -f stt-concurrency.mjs" | /root/gx.sh 630 30 >/dev/null; echo $u > /root/e2/e2d2-valkey-stop; fi
    sleep 10; done ) & WDPID=$!
# trim (owner "Yes, trim and re-run", 2026-11-26): only / and /data on lab-cpu-1..4 (local-lvm); NEVER fstrim -a (it reaches
# /data-medisk, the guests' disks on the external medisk storage, which is off-limits).
trim(){ for v in 620 621 622 623; do echo "fstrim -v /; fstrim -v /data" | /root/gx.sh $v 300 | grep -v '^\[exit' | tr '\n' ' ' | sed "s/^/trim $v: /"; echo; done | tee -a $L; log "local-lvm after trim $(lvs --noheadings -o data_percent pve/data | tr -d ' ')%"; }
rm -f /root/e2/e2d2-valkey-stop
for spec in B:400 C:300 C:400; do step=${spec%%:*}; n=${spec##*:}; R=e2d-$step-g3-$n-r2
  if [ "$spec" = B:400 ]; then log "step B: limits.cpu 2"; kc "bash /root/e2d/e2d-failwatch.sh step-B-cpu2-r2 '$CPU2'" 1200 | tee -a $L; fi
  if [ "$spec" = C:300 ]; then log "step C: io-threads 4 (CONFIG SET, no restart)"; kc "${VX//IOT/4}; echo io-threads-4" 60 | tee -a $L; fi
  trim
  LVM_ONLY=1 LVM_STOP=86.5 /root/quiet.sh >/dev/null || { log "HOLD local-lvm >= 86.5 % before $R: ending the matrix"; exit 1; }
  quiet; log "run $R"; GW=3 STAGGER=450 /root/e2d/e2d-run.sh $R $n 360 >> $L 2>&1 || log "run $R exit $?"
  log "$R placement: $(cat /root/e2/$R/gateways.txt 2>/dev/null | grep -v '^\[exit' | awk '{print $1"@"$3}' | tr '\n' ' ')"
  /root/e2-tail.sh $R >> $L 2>&1
  t0=$(awk '/load-start/{print $1}' /root/e2/$R/events.log | tail -1); t1=$(awk '/load-end/{print $1}' /root/e2/$R/events.log | tail -1)
  kc "bash /root/e2d/e2d-keyclean.sh $((t0-300))-$((t1+60)) --delete" 600 | sed "s/^/valkey keys $R: /" | tee -a $L
  kc "bash /root/e2d/e2d-silo-clean.sh" 300 | sed "s/^/recordings $R: /" | tee -a $L
  [ -f /root/e2/e2d2-valkey-stop ] && { log "STOP rule hit in $R: ending the matrix"; rm -f /root/e2/e2d2-valkey-stop; break; }
done
log "E2D-MATRIX-DONE"

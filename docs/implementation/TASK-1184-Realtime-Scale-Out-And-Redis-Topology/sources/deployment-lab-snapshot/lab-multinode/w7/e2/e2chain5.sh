#!/bin/bash
# TASK-1184 E-2c Valkey ceiling (orchestrator 2026-11-25), sha-6dee185f. pve-node1 as root. Derived from e2chain4.sh (E-2b).
# Gateways pinned 2 then 3 (HPA GW/GW, REQUIRED pod anti-affinity per hostname for the run so no node carries two), mode single,
# everysec, hope-stt x3 synthetic, entitlement 600, trim 10, STAGGER 450 ms, 360 s. Runs: g2-300, g3-300, g3-400, and g3-500 only if
# Valkey's main thread stayed under 0.8 core (max over 20 s windows) in g3-400. Valkey main-thread CPU sampled every ~7 s (e2-run.sh).
# STOP rules as E-2b: local-lvm >= 88 %, Valkey used_memory >= 80 % of maxmemory (kills the driver). EXIT trap restores everything.
set -uo pipefail
L=/root/e2/e2c-chain.log; mkdir -p /root/e2; log() { echo "$(date -u +%T) $*" | tee -a $L; }
K='export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; N=hope-v2'
kc() { echo "$K; $1" | /root/gx.sh 610 ${2:-120} | grep -v '^\[exit' || true; }
quiet() { local ok=0; while [ $ok -lt 3 ]; do p=$(pgrep -f 'kvm -id 411 ' | head -1); c=$(top -bn2 -d5 -p $p | awk '/^ *'$p' /{v=$9} END{print int(v)}'); if [ "${c:-0}" -lt 150 ]; then ok=$((ok+1)); else ok=0; log "waiting: vm411 cpu=$c"; fi; sleep 20; done; }
RESTORED=0
restore() { [ $RESTORED = 1 ] && return; RESTORED=1; log "restore start"
  [ -n "${WDPID:-}" ] && kill $WDPID 2>/dev/null
  kc "bash /root/lab-entitlement.sh clear 2>&1 | tail -1; bash /root/lab-settings.sh set stt.streaming.audioTrimIntervalS 30 2>&1 | tail -1; bash /root/lab-settings.sh set sttStreaming.audioWriter.mode '\"single\"' 2>&1 | tail -1
    kubectl -n \$N exec hope-redis-0 -- sh -c 'redis-cli -a \"\$REDIS_PASSWORD\" --no-auth-warning config set appendfsync everysec'
    kubectl apply -f /root/e2c-hpa-stt.saved.json 2>&1 | tail -1; kubectl apply -f /root/e2c-hpa-api.saved.json 2>&1 | tail -1
    kubectl -n \$N scale deploy/hope-stt --replicas=2; kubectl -n \$N rollout restart deploy/hope-stt deploy/hope-api >/dev/null
    kubectl -n \$N rollout status deploy/hope-stt --timeout=900s | tail -1; kubectl -n \$N rollout status deploy/hope-api --timeout=600s | tail -1
    kubectl -n \$N patch deploy hope-api --type json -p \"[{\\\"op\\\":\\\"replace\\\",\\\"path\\\":\\\"/spec/template/spec/affinity\\\",\\\"value\\\":\$(cat /root/e2c-api-affinity.saved.json)}]\" >/dev/null && echo api-affinity-restored; kubectl -n \$N get hpa hope-stt hope-api --no-headers; kubectl -n \$N get deploy hope-api -o json | jq -c .spec.template.spec.affinity" 1500 | tee -a $L
  log "restore done"; }
trap restore EXIT
log "E-2c start; local-lvm $(pvesm status | awk '$1=="local-lvm"{print $7}')"
LVM_ONLY=1 /root/quiet.sh || { log "STOP local-lvm >= 88 %"; exit 1; }
kc "kubectl -n \$N get hpa hope-stt -o json | jq 'del(.metadata.resourceVersion,.metadata.uid,.metadata.creationTimestamp,.metadata.managedFields,.metadata.generation,.status)' > /root/e2c-hpa-stt.saved.json
    kubectl -n \$N get hpa hope-api -o json | jq 'del(.metadata.resourceVersion,.metadata.uid,.metadata.creationTimestamp,.metadata.managedFields,.metadata.generation,.status)' > /root/e2c-hpa-api.saved.json
    jq -c '.spec|[.minReplicas,.maxReplicas]' /root/e2c-hpa-stt.saved.json /root/e2c-hpa-api.saved.json | tr '\n' ' '" 60 | sed 's/^/saved hpa stt,api: /' | tee -a $L
kc "kubectl -n \$N get deploy hope-api -o json | jq -c .spec.template.spec.affinity > /root/e2c-api-affinity.saved.json; cat /root/e2c-api-affinity.saved.json
    kubectl -n \$N patch deploy hope-api --type json -p '[{\"op\":\"replace\",\"path\":\"/spec/template/spec/affinity\",\"value\":{\"podAntiAffinity\":{\"requiredDuringSchedulingIgnoredDuringExecution\":[{\"labelSelector\":{\"matchLabels\":{\"app\":\"hope-api\"}},\"topologyKey\":\"kubernetes.io/hostname\"}]}}}]' >/dev/null && echo api-anti-affinity-required" 60 | tee -a $L
log "prep: entitlement 600, trim 10, STT x3 (synthetic engine by design), hope-api required anti-affinity"
kc "bash /root/lab-entitlement.sh set 600 2>&1 | tail -1; bash /root/lab-settings.sh set stt.streaming.audioTrimIntervalS 10 2>&1 | tail -1
    kubectl -n \$N patch hpa hope-stt --type merge -p '{\"spec\":{\"minReplicas\":3,\"maxReplicas\":3}}' >/dev/null && echo hpa-stt-3
    sleep 45; kubectl -n \$N scale deploy/hope-stt --replicas=3 >/dev/null; kubectl -n \$N rollout restart deploy/hope-stt >/dev/null; kubectl -n \$N rollout status deploy/hope-stt --timeout=900s | tail -1" 1000 | tee -a $L
# checks: engine synthetic (as designed), STT 3 pods off lab-cpu-4, trim 10 applied on each, entitlement 400
R0=$(date +%s); OK=0
while [ $(( $(date +%s) - R0 )) -le 180 ]; do
  c=$(kc "e=\$(kubectl -n \$N get deploy hope-stt -o json | jq -r '[.spec.template.spec.containers[0].env[].name|select(.==\"STT_SYNTHETIC_ASR\")]|length')
    pods=\$(kubectl -n \$N get pod -l app=hope-stt -o go-template='{{range .items}}{{if not .metadata.deletionTimestamp}}{{.metadata.name}}:{{.spec.nodeName}} {{end}}{{end}}')
    ap=0; for pn in \$pods; do p=\${pn%%:*}; [ \$(kubectl -n \$N logs \$p -c stt 2>/dev/null | grep stt.control_plane.applied | grep -c audioTrimIntervalS) -ge 1 ] && ap=\$((ap+1)); done
    ent=\$(bash /root/lab-entitlement.sh show 2>&1 | grep -o '\"maxConcurrentSessions\": [0-9]*' | grep -o '[0-9]*\$')
    echo \"synthetic=\$e pods=\$pods applied=\$ap ent=\$ent\"" 120)
  echo "$c" | grep -q 'synthetic=1 ' && echo "$c" | grep -q 'applied=3 ' && echo "$c" | grep -q 'ent=600' && { OK=1; break; }
  sleep 15; done
log "prep check after $(( $(date +%s) - R0 )) s: $c"
[ $OK = 1 ] || { log "ERROR prep not in place: restoring"; exit 1; }
# Valkey watchdog (stop rule)
( while true; do u=$(kc "kubectl -n \$N exec hope-redis-0 -- sh -c 'redis-cli -a \"\$REDIS_PASSWORD\" --no-auth-warning info memory' | tr -d '\r' | awk -F: '/^used_memory:/{u=\$2} /^maxmemory:/{m=\$2} END{print int(u*100/m)}'" 30 | tr -d '\n ')
    if [ -n "$u" ] && [ "$u" -ge 80 ] 2>/dev/null; then log "STOP Valkey ${u}% >= 80: killing the load driver"; echo "pkill -f stt-concurrency.mjs" | /root/gx.sh 630 30 >/dev/null; echo $u > /root/e2/e2c-valkey-stop; fi
    sleep 10; done ) & WDPID=$!
vk() { python3 - /root/e2/$1/valkey-main.txt <<'P'
import sys
r=[l.split() for l in open(sys.argv[1]) if len(l.split())==3]
r=[(float(t),float(c)) for t,c,_ in r]; best=0
for i in range(len(r)):
  for j in range(i+1,len(r)):
    if r[j][0]-r[i][0]>=20: best=max(best,(r[j][1]-r[i][1])/(r[j][0]-r[i][0])); break
print("%.3f"%best)
P
}
for spec in 2:300 3:300 3:400 3:500; do g=${spec%%:*}; n=${spec##*:}; R=e2c-g$g-$n
  if [ $spec = 3:500 ]; then m4=$(vk e2c-g3-400); log "g3-400 Valkey main-thread max ${m4} core"; awk -v m=$m4 'BEGIN{exit !(m<0.8)}' || { log "skip g3-500 (Valkey main thread >= 0.8 core at 400)"; break; }; fi
  quiet; log "run $R"; GW=$g STAGGER=450 /root/e2-run.sh $R single - everysec $n 360 >> $L 2>&1 || log "run $R exit $?"
  pl=$(kc "kubectl -n \$N get pod -l app=hope-api -o wide --no-headers | awk '{print \$1,\$7}'; kubectl -n \$N get pod -l app=hope-stt -o wide --no-headers | awk '{print \$1,\$7}'" 30 | tr '\n' ' ')
  log "placement $R: $pl"; log "$R Valkey main-thread max $(vk $R) core"
  [ -f /root/e2/e2c-valkey-stop ] && { log "STOP rule hit: ending the matrix"; break; }
  LVM_ONLY=1 /root/quiet.sh >/dev/null || { log "STOP local-lvm >= 88 %"; break; }
done
/root/e2-tail.sh $(ls -d /root/e2/e2c-g* | xargs -n1 basename) >> $L 2>&1
/root/gx.sh 610 300 < /root/e4clean.sh >> $L 2>&1
log "E2C-MATRIX-DONE"

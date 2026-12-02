#!/bin/bash
# E-11 Valkey window (redis-ha README "S -> M migration" steps 2-5) on the lab. Quiet every Redis client, copy every key
# hope-redis -> Sentinel primary with MIGRATE COPY REPLACE (batches of 200), gate: source and target fingerprints equal.
# Then switch clients to Sentinel mode (new platform ConfigMap + exporter + egress 26379; each client Deployment gets only
# its ConfigMap reference patched, so lab images stay), readmit, verify, scale hope-redis to 0 (PVC kept).
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; N=hope-v2; L=/root/e11/valkey.log; OLD=hope-platform-config-2bffg4tfb2; NEW=hope-platform-config-d5h5gck2g5
log() { echo "$(date -u +%T.%3N) $*" | tee -a $L; }
live() { kubectl -n $N get pod -l app=$1 --no-headers --field-selector=status.phase!=Succeeded,status.phase!=Failed 2>/dev/null | wc -l; }
W=$(kubectl -n $N get deploy -o json | python3 -c "
import json,sys
for d in json.load(sys.stdin)['items']:
    n=d['metadata']['name']
    if '$OLD' in json.dumps(d['spec']['template']) and not n.startswith('hope-vllm'): print(n)")
[ -s /root/e11/valkey-replicas.before ] || for d in $W; do echo "$d $(kubectl -n $N get deploy $d -o jsonpath='{.spec.replicas}')"; done > /root/e11/valkey-replicas.before
# restore: same fail-fast budget as readmit (READY_S, default 90 s); a laggard is reported, never waited on (window 2: 300 s waits = 6 of 9 min)
ready() { notready=""; while read d r; do [ "$r" = 0 ] && continue; a=$(kubectl -n $N get deploy $d -o jsonpath='{.status.updatedReplicas}/{.status.availableReplicas}/{.status.unavailableReplicas}'); u=${a%%/*}; rest=${a#*/}; av=${rest%%/*}; un=${rest#*/}
    { [ "${u:-0}" -ge "$r" ] && [ "${av:-0}" -ge "$r" ] && [ -z "$un" -o "$un" = 0 ]; } || notready="$notready $d"; done < /root/e11/valkey-replicas.before; }
restore() { while read d r; do kubectl -n $N scale deploy/$d --replicas=$r >/dev/null; done < /root/e11/valkey-replicas.before; t1=$(date +%s); while ready; [ -n "$notready" ] && [ $(( $(date +%s)-t1 )) -lt ${READY_S:-90} ]; do sleep 5; done; [ -n "$notready" ] && log "  not Ready after ${READY_S:-90} s (still starting, not waited on):$notready"; log "clients readmitted"; }
log "WINDOW START. clients: $(tr '\n' ' ' < /root/e11/valkey-replicas.before)"
for d in $W; do kubectl -n $N scale deploy/$d --replicas=0 >/dev/null; done
for i in $(seq 1 100); do n=0; for d in $W; do n=$((n+$(live $d))); done; [ $n = 0 ] && break; sleep 3; done
log "clients stopped (live pods left: $n)"
log "connections on hope-redis (not counting this one): $(kubectl -n $N exec hope-redis-0 -- sh -c 'REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli --no-auth-warning client list' | grep -vc 'cmd=client|')"
M=$(kubectl -n $N exec hope-valkey-sentinel-0 -- sh -c 'export REDISCLI_AUTH="$(cat /valkey-users-secret/sentinel)"; valkey-cli --user sentinel -p 26379 SENTINEL get-master-addr-by-name hope' | head -1); MH=${M%%.*}.hope-valkey-headless
log "Sentinel primary: $M -> $MH"
# owner "Yes, flush and re-run" (window 3): empty the target first; MIGRATE REPLACE never removes a target-only key (window 2)
log "FLUSH target $MH: dbsize before $(kubectl -n $N exec hope-redis-0 -c redis -- sh -c "REDISCLI_AUTH=\"\$REDIS_PASSWORD\" redis-cli --no-auth-warning -h $MH dbsize"), FLUSHALL SYNC: $(kubectl -n $N exec hope-redis-0 -c redis -- sh -c "REDISCLI_AUTH=\"\$REDIS_PASSWORD\" redis-cli --no-auth-warning -h $MH flushall sync"), after $(kubectl -n $N exec hope-redis-0 -c redis -- sh -c "REDISCLI_AUTH=\"\$REDIS_PASSWORD\" redis-cli --no-auth-warning -h $MH dbsize")"
log "COPY: MIGRATE COPY REPLACE from hope-redis-0 to $MH"
kubectl -n $N exec -i hope-redis-0 -- env TH=$MH sh -s <<'IN' 2>&1 | tee -a $L
export REDISCLI_AUTH="$REDIS_PASSWORD"; C="redis-cli --no-auth-warning"; cd /tmp
s=$(date +%s); $C --scan --count 1000 > mig.k
awk -v h="$TH" -v pw="$REDIS_PASSWORD" 'BEGIN{n=0} {gsub(/"/,"\\\""); if(n%200==0){if(n) printf "\n"; printf "MIGRATE %s 6379 \"\" 0 60000 COPY REPLACE AUTH \"%s\" KEYS",h,pw} printf " \"%s\"",$0; n++} END{printf "\n"}' mig.k > mig.cmd
$C < mig.cmd > mig.out; rm -f mig.cmd
echo "keys $(wc -l < mig.k), batches $(wc -l < mig.out): $(sort mig.out | uniq -c | tr '\n' ' '), $(( $(date +%s)-s )) s"; rm -f mig.k mig.out
IN
# gate v2 (owner-approved): one source key list, long-lived keys only, no long-lived target-only keys
for try in 1 2; do bash /root/e11/vk-gate.sh $MH > /root/e11/vk-gate.txt 2>&1; tail -1 /root/e11/vk-gate.txt | grep -qx GATE-OK && break; log "gate fail on try $try"; sleep 5; done
while read l; do log "  $l"; done < /root/e11/vk-gate.txt
if ! tail -1 /root/e11/vk-gate.txt | grep -qx GATE-OK; then log "GATE FAIL. No switch; clients back on hope-redis (rollback before step 4)"; restore; log "VKCUT-ABORTED"; exit 1; fi
log "GATE OK (long-lived keys identical). SWITCH: new platform ConfigMap + exporter + egress 26379"
kubectl apply --server-side --force-conflicts --field-manager=lab-w7 -f /root/e11/v2-small.yaml 2>&1 | tee -a $L
for d in $W; do
  P=$(kubectl -n $N get deploy $d -o json | python3 -c "
import json,sys
d=json.load(sys.stdin); t=d['spec']['template']['spec']; ops=[]
for kind in ('containers','initContainers'):
    for i,c in enumerate(t.get(kind,[])):
        for j,e in enumerate(c.get('envFrom',[])):
            if e.get('configMapRef',{}).get('name')=='$OLD': ops.append({'op':'replace','path':'/spec/template/spec/%s/%d/envFrom/%d/configMapRef/name'%(kind,i,j),'value':'$NEW'})
        for j,e in enumerate(c.get('env',[])):
            r=(e.get('valueFrom') or {}).get('configMapKeyRef')
            if r and r.get('name')=='$OLD': ops.append({'op':'replace','path':'/spec/template/spec/%s/%d/env/%d/valueFrom/configMapKeyRef/name'%(kind,i,j),'value':'$NEW'})
for i,v in enumerate(t.get('volumes',[])):
    if (v.get('configMap') or {}).get('name')=='$OLD': ops.append({'op':'replace','path':'/spec/template/spec/volumes/%d/configMap/name'%i,'value':'$NEW'})
print(json.dumps(ops))")
  kubectl -n $N patch deploy $d --type json -p "$P" >/dev/null && echo -n "$d($(echo "$P" | grep -o '"op"' | wc -l)) " | tee -a $L
done; echo | tee -a $L
log "readmit (clients start in Sentinel mode); fail fast: all clients Ready within ${READY_S:-90} s or roll back"
while read d r; do kubectl -n $N scale deploy/$d --replicas=$r >/dev/null; done < /root/e11/valkey-replicas.before
t0=$(date +%s); notready=""
while :; do notready=""
  while read d r; do [ "$r" = 0 ] && continue; a=$(kubectl -n $N get deploy $d -o jsonpath='{.status.updatedReplicas}/{.status.availableReplicas}/{.status.unavailableReplicas}'); u=${a%%/*}; rest=${a#*/}; av=${rest%%/*}; un=${rest#*/}
    { [ "${u:-0}" -ge "$r" ] && [ "${av:-0}" -ge "$r" ] && [ -z "$un" -o "$un" = 0 ]; } || notready="$notready $d"; done < /root/e11/valkey-replicas.before
  [ -z "$notready" ] && break
  [ $(( $(date +%s) - t0 )) -ge ${READY_S:-90} ] && break; sleep 5; done
if [ -n "$notready" ]; then log "FAIL FAST after $(( $(date +%s) - t0 )) s: not Ready:$notready. Logs of the first:"; f=${notready# }; f=${f%% *}
  kubectl -n $N logs deploy/$f --all-containers --tail=60 2>&1 | grep -iE "redis|sentinel|wrongpass|master" | cut -c1-220 | sort | uniq -c | sort -rn | head -4 | tee -a $L
  log "ROLLBACK (automatic)"; bash /root/e11/vk-rb.sh; log "VKCUT-ROLLED-BACK"; exit 1; fi
log "all clients Ready in $(( $(date +%s) - t0 )) s"
sleep 20
log "connections on Valkey primary by name: $(kubectl -n $N exec hope-redis-0 -- sh -c "REDISCLI_AUTH=\"\$REDIS_PASSWORD\" redis-cli --no-auth-warning -h $MH client list" | grep -o 'name=[^ ]*' | sort | uniq -c | sort -rn | head -12 | tr '\n' ' ')"
log "connections left on hope-redis (not counting this one): $(kubectl -n $N exec hope-redis-0 -- sh -c 'REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli --no-auth-warning client list' | grep -v 'cmd=client|' | grep -o 'name=[^ ]*' | sort | uniq -c | tr '\n' ' ')"
log "VKCUT-SWITCHED"

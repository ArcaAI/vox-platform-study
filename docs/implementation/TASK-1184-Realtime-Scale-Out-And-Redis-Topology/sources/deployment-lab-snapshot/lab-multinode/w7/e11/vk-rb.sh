#!/bin/bash
# E-11 Valkey ROLLBACK (redis-ha README rollback, after step 4): every client ConfigMap reference back to the old
# platform ConfigMap (standalone hope-redis), exporter back on hope-redis. hope-redis kept running throughout.
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; N=hope-v2; L=/root/e11/valkey.log; OLD=hope-platform-config-2bffg4tfb2; NEW=hope-platform-config-d5h5gck2g5
log() { echo "$(date -u +%T.%3N) $*" | tee -a $L; }
log "ROLLBACK: clients back to the standalone hope-redis"
for d in $(awk '{print $1}' /root/e11/valkey-replicas.before); do
  P=$(kubectl -n $N get deploy $d -o json | python3 -c "
import json,sys
d=json.load(sys.stdin); t=d['spec']['template']['spec']; ops=[]
for kind in ('containers','initContainers'):
    for i,c in enumerate(t.get(kind,[])):
        for j,e in enumerate(c.get('envFrom',[])):
            if e.get('configMapRef',{}).get('name')=='$NEW': ops.append({'op':'replace','path':'/spec/template/spec/%s/%d/envFrom/%d/configMapRef/name'%(kind,i,j),'value':'$OLD'})
        for j,e in enumerate(c.get('env',[])):
            r=(e.get('valueFrom') or {}).get('configMapKeyRef')
            if r and r.get('name')=='$NEW': ops.append({'op':'replace','path':'/spec/template/spec/%s/%d/env/%d/valueFrom/configMapKeyRef/name'%(kind,i,j),'value':'$OLD'})
for i,v in enumerate(t.get('volumes',[])):
    if (v.get('configMap') or {}).get('name')=='$NEW': ops.append({'op':'replace','path':'/spec/template/spec/volumes/%d/configMap/name'%i,'value':'$OLD'})
print(json.dumps(ops))")
  [ "$P" != "[]" ] && kubectl -n $N patch deploy $d --type json -p "$P" >/dev/null && echo -n "$d " | tee -a $L
done; echo | tee -a $L
XP=$(kubectl -n $N get deploy hope-redis-exporter -o json | python3 -c "
import json,sys
c=json.load(sys.stdin)['spec']['template']['spec']['containers'][0]; env=[]
for e in c['env']:
    if e['name']=='REDIS_USER': continue
    if e['name']=='REDIS_ADDR': e={'name':'REDIS_ADDR','value':'redis://hope-redis:6379'}
    if e['name']=='REDIS_PASSWORD': e={'name':'REDIS_PASSWORD','valueFrom':{'secretKeyRef':{'name':'hope-secrets','key':'REDIS_PASS'}}}
    env.append(e)
print(json.dumps([{'op':'replace','path':'/spec/template/spec/containers/0/env','value':env}]))")
kubectl -n $N patch deploy hope-redis-exporter --type json -p "$XP" 2>&1 | tee -a $L
kubectl -n $N get deploy hope-redis-exporter -o json | python3 -c "import json,sys; print([ (e['name'],e.get('value'),(e.get('valueFrom') or {}).get('secretKeyRef')) for e in json.load(sys.stdin)['spec']['template']['spec']['containers'][0]['env']])" | tee -a $L
for d in $(awk '{print $1}' /root/e11/valkey-replicas.before); do kubectl -n $N rollout status deploy/$d --timeout=240s >/dev/null 2>&1 && echo -n "$d ok; " || echo -n "$d NOT READY; "; done | tee -a $L; echo | tee -a $L
log "clients on hope-redis: $(kubectl -n $N exec hope-redis-0 -- sh -c 'REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli --no-auth-warning client list' | grep -v 'cmd=client|' | grep -o 'name=[^ ]*' | sort | uniq -c | tr '\n' ' ')"
log "VKRB-DONE"

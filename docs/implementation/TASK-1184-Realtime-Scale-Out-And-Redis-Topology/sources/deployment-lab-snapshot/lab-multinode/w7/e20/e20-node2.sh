#!/bin/bash
# TASK-1184 E-20 "node2" (orchestrator, 2026-11-23): producer loss by NODE loss while clients stay attached LIVE through a
# gateway on another node (the F4 caveat; the first E-20 node run lost only a gateway, no text pod was on lab-cpu-4).
# Experiment-only placement (logged; reverted at the end):
#   hope-text x2 pinned one per node to lab-cpu-2 / lab-cpu-4 (w7/e18/pin.json, required anti-affinity)
#   hope-api  x2 pinned to lab-cpu-1 / lab-cpu-2 (pin.json with those two nodes), hpa 2/2, so no gateway dies with 623
# Driver /root/e20drv.py C=6, DUR=150 s, --max-tokens 1000 (long streams), agent lab-e20-qwen-text. At +FIRST (45 s):
# snapshot every RUNNING text task in Valkey (text:task:*), then qm stop 623 (start 60 s later). Snapshots again at stop+15 s,
# stop+60 s and at the end: each task RUNNING at the stop must end completed (producer on lab-cpu-2) or failed/producer_lost
# (producer on lab-cpu-4); none may stay running. Then: side-effect SQL per correlation id, revert placement.
# Runs on pve-node1. usage: e20-node2.sh   env C (6) DUR (150) FIRST (45) MAXTOK (1000) TAG (r2)
set -euo pipefail
C=${C:-6}; DUR=${DUR:-150}; FIRST=${FIRST:-45}; MAXTOK=${MAXTOK:-1000}; TAG=${TAG:-r2}
K='export KUBECONFIG=/etc/rancher/k3s/k3s.yaml'; O=/root/e20$TAG/node2; mkdir -p $O
log() { echo "$(date -u +%T) $*" | tee -a $O/node2.log; }
kc() { echo "$K; $1" | /root/gx.sh 610 ${2:-120} | grep -v '^\[exit'; }
rc() { kc "kubectl -n hope-v2 exec hope-redis-0 -c redis -- sh -c 'valkey-cli -a \"\$REDIS_PASSWORD\" --no-auth-warning $1'" 60; }
snap() {  # all text:task:* records -> $O/tasks-$1.jsonl (one JSON per line: key + status/error/completed_at)
  rc "--scan --pattern text:task:* | while read k; do printf \"%s \" \$k; valkey-cli -a \"\$REDIS_PASSWORD\" --no-auth-warning get \$k; done" \
   | python3 -c "
import sys, json
for l in sys.stdin:
    k, _, v = l.strip().partition(' ')
    try: d = json.loads(v)
    except Exception: continue
    print(json.dumps({'key': k, 'snap': '$1', **{x: d.get(x) for x in ('task_id','status','error','created_at','completed_at','total_chunks')}}))" > $O/tasks-$1.jsonl
  log "snapshot $1: $(python3 -c "import json,collections;print(dict(collections.Counter(json.loads(l)['status'] for l in open('$O/tasks-$1.jsonl'))))")"; }
pods() { kc "kubectl -n hope-v2 get pod -l 'app in (hope-api,hope-text,hope-lmstudio)' -o custom-columns=P:.metadata.name,N:.spec.nodeName,R:.status.containerStatuses[0].ready,RS:.status.containerStatuses[0].restartCount --no-headers" 30; }
sed 's/"lab-cpu-2","lab-cpu-4"/"lab-cpu-1","lab-cpu-2"/' /root/e18/pin.json > /root/e18/pin-api-12.json
( sha256sum /root/e20-node2.sh /root/e18/pin.json /root/e18/pin-api-12.json /root/e18/unpin.json | sed 's#/root/##'; echo "e20drv: $(echo 'sha256sum /root/e20drv.py' | /root/gx.sh 610 20 | grep -v exit)" ) > $O/setup.txt
log "E-20 node2: C=$C DUR=$DUR FIRST=$FIRST MAXTOK=$MAXTOK"
kc "kubectl -n hope-v2 patch deploy hope-text --type strategic -p '$(sed "s/APP/hope-text/" /root/e18/pin.json | tr -d '\n')' >/dev/null && echo hope-text pinned lab-cpu-2/lab-cpu-4" 30 | tee -a $O/node2.log
kc "kubectl -n hope-v2 patch deploy hope-api --type strategic -p '$(sed "s/APP/hope-api/" /root/e18/pin-api-12.json | tr -d '\n')' >/dev/null && echo hope-api pinned lab-cpu-1/lab-cpu-2" 30 | tee -a $O/node2.log
kc "kubectl -n hope-v2 patch hpa hope-api --type merge -p '{\"spec\":{\"minReplicas\":2,\"maxReplicas\":2}}' >/dev/null; kubectl -n hope-v2 rollout status deploy/hope-text --timeout=600s | tail -1; kubectl -n hope-v2 rollout status deploy/hope-api --timeout=600s | tail -1" 660 | tee -a $O/node2.log
pods | tee $O/pods-before.txt | tee -a $O/node2.log
grep -q 'hope-text.*lab-cpu-4' $O/pods-before.txt && ! grep -q 'hope-api.*lab-cpu-4' $O/pods-before.txt || { log "ERROR placement not as designed"; exit 1; }
for i in $(seq 1 30); do s=$(echo "timeout 60 python3 /root/e20drv.py /tmp/e20probe.jsonl 1 1 >/dev/null 2>&1; python3 -c \"import json;print([json.loads(l).get('outcome') for l in open('/tmp/e20probe.jsonl') if 'rid' in l][-1])\"" | /root/gx.sh 610 90 | grep -v '^\[exit' | tail -1); [ "$s" = complete ] && break; sleep 10; done; log "qwen ready: $s"
echo "systemctl reset-failed e20drv >/dev/null 2>&1; rm -f /root/e20-node2.jsonl; systemd-run --quiet --collect --unit=e20drv /bin/bash -c 'python3 /root/e20drv.py /root/e20-node2.jsonl $C $DUR --max-tokens $MAXTOK > /root/e20-node2.log 2>&1'" | /root/gx.sh 610 30 >/dev/null
T0=$(date +%s); log "driver started"; sleep $FIRST
snap pre-stop
TS=$(date +%s.%N); qm stop 623 >/dev/null 2>&1; log "fault node qm stop 623 (t=$TS)"; echo "$TS" > $O/stop-epoch.txt
sleep 15; snap stop+15
sleep 45; qm start 623 >/dev/null 2>&1; log "node started"; snap stop+60
for i in $(seq 1 120); do r=$(kc "kubectl get node lab-cpu-4 --no-headers | awk '{print \$2}'" 15 | head -1); [ "$r" = Ready ] && break; sleep 3; done; log "node $r"
for i in $(seq 1 120); do echo "systemctl is-active -q e20drv && echo run || echo done" | /root/gx.sh 610 15 | grep -q done && break; sleep 5; done
echo "systemctl is-active -q e20drv && { systemctl stop e20drv; echo STOPPED-STILL-RUNNING; } || true" | /root/gx.sh 610 30 | grep STOPPED && log "WARN driver still running after the wait: stopped" || true
snap end
echo "cat /root/e20-node2.jsonl" | /root/gx.sh 610 60 | grep -v '^\[exit' > $O/driver.jsonl; echo "cat /root/e20-node2.log" | /root/gx.sh 610 30 | grep -v '^\[exit' > $O/driver.log
log "driver: $(tail -1 $O/driver.log)"
python3 - $O/driver.jsonl > $O/cids.txt <<'PY'
import json, sys
rows = []
for l in open(sys.argv[1]):
    try: rows.append(json.loads(l))
    except Exception: pass
print('\n'.join(r['cid'] for r in rows if r.get('cid')))
PY
CIDS=$(awk 'NF{printf "%s'"'"'%s'"'"'", (n++?",":""), $1}' $O/cids.txt)
kc "kubectl -n hope-v2 exec -i hope-postgres-0 -- sh -c 'psql -U \"\$POSTGRES_USER\" -d hope -At -F\"|\"' <<'SQL'
select \"requestId\", count(*), string_agg(status||'/'||operation||'/'||tier||'.'||attempt, ',' order by \"startedAt\") from core.\"AiInferenceAttempt\" where service='text' and \"requestId\" in ($CIDS) group by 1;
select 'window', count(*) from core.\"AiInferenceAttempt\" where service='text' and \"agentSlug\"='lab-e20-qwen-text' and \"startedAt\" >= to_timestamp($T0) and \"startedAt\" < to_timestamp($(date +%s));
SQL" 120 > $O/side-effects.txt 2>&1 || true
pods | tee $O/pods-after.txt | tee -a $O/node2.log
kc "for P in \$(kubectl -n hope-v2 get pod -l app=hope-api -o name); do echo \"== \$P\"; kubectl -n hope-v2 logs \$P -c api --since=10m 2>/dev/null | grep -iE 'text|stream|upstream|ECONN|timeout' | grep -viE 'health' | tail -40; done" 120 > $O/gateway-logs.txt 2>&1 || true
# revert the experiment-only placement
kc "kubectl -n hope-v2 patch deploy hope-text --type json -p '$(tr -d '\n' < /root/e18/unpin.json)' >/dev/null && echo hope-text unpinned; kubectl -n hope-v2 patch deploy hope-api --type json -p '$(tr -d '\n' < /root/e18/unpin.json)' >/dev/null && echo hope-api unpinned; kubectl -n hope-v2 patch hpa hope-api --type merge -p '{\"spec\":{\"minReplicas\":1,\"maxReplicas\":1}}' >/dev/null; kubectl -n hope-v2 rollout status deploy/hope-text --timeout=600s | tail -1; kubectl -n hope-v2 rollout status deploy/hope-api --timeout=600s | tail -1" 660 | tee -a $O/node2.log
pods | tee -a $O/node2.log
log "NODE2-DONE"

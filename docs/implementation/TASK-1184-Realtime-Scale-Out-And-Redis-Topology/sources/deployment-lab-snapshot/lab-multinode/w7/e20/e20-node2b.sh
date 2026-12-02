#!/bin/bash
# TASK-1184 E-20 node2b (2026-11-23): controlled version of node2 (node2 had no streamed producer on lab-cpu-4 at the stop).
# Experiment-only placement (logged, reverted at the end): hope-text x2 pinned lab-cpu-2/lab-cpu-4 (w7/e18/pin.json),
# hope-api x2 pinned lab-cpu-1/lab-cpu-2 (pin-api-12.json), hpa hope-api 2/2.
#  1. cordon lab-cpu-2 and delete its text pod: the replacement stays Pending, so the lab-cpu-4 pod is the only producer
#  2. e20-node2b.py (lab-srv-1) POSTs N=4 long streams (max_tokens 1000) -> all producers on lab-cpu-4
#  3. uncordon lab-cpu-2, wait for its text pod Ready, signal the driver: R=2 live readers per task (relay on cpu-2 or cpu-4)
#  4. +8 s: Valkey snapshot, qm stop 623; snapshots at stop+10 / stop+20 / stop+60; qm start 623 at stop+60
#  5. driver ends (WATCH 200 s per reader); side-effect rows by correlation id; revert placement
# Pass (OD-W7-44, F5 sweep + F6 relay idle timeout): every reader ends with GENERATION_PRODUCER_LOST directly or after one
# resume within 45 + 11 s of the stop; every task failed/producer_lost with exactly 1 attempt row within 8 + 11 s, readers or not;
# no reader open past WATCH. (Before F5/F6: only a reader on a live relay could fail the task.)
set -euo pipefail
TAG=${TAG:-r2}; K='export KUBECONFIG=/etc/rancher/k3s/k3s.yaml'; O=/root/e20$TAG/node2b; mkdir -p $O
log() { echo "$(date -u +%T.%3N) $*" | tee -a $O/node2b.log; }
kc() { echo "$K; $1" | /root/gx.sh 610 ${2:-120} | grep -v '^\[exit'; }
rc() { kc "kubectl -n hope-v2 exec hope-redis-0 -c redis -- sh -c 'valkey-cli -a \"\$REDIS_PASSWORD\" --no-auth-warning $1'" 60; }
snap() { rc "--scan --pattern text:task:* | while read k; do printf \"%s \" \$k; valkey-cli -a \"\$REDIS_PASSWORD\" --no-auth-warning get \$k; done" \
   | python3 -c "
import sys, json
for l in sys.stdin:
    k, _, v = l.strip().partition(' ')
    try: d = json.loads(v)
    except Exception: continue
    print(json.dumps({'snap': '$1', **{x: d.get(x) for x in ('task_id','status','error','created_at','completed_at')}}))" > $O/tasks-$1.jsonl; log "snapshot $1 done"; }
pods() { kc "kubectl -n hope-v2 get pod -l 'app in (hope-api,hope-text)' -o custom-columns=P:.metadata.name,N:.spec.nodeName,R:.status.containerStatuses[0].ready,PH:.status.phase,RS:.status.containerStatuses[0].restartCount --no-headers" 30; }
( sha256sum /root/e20-node2b.sh /root/e18/pin.json /root/e18/pin-api-12.json | sed 's#/root/##'; echo "e20-node2b.py: $(echo 'sha256sum /root/e20-node2b.py' | /root/gx.sh 610 20 | grep -v exit)" ) > $O/setup.txt
log "E-20 node2b start"
kc "kubectl -n hope-v2 patch deploy hope-text --type strategic -p '$(sed "s/APP/hope-text/" /root/e18/pin.json | tr -d '\n')' >/dev/null && echo hope-text pinned lab-cpu-2/lab-cpu-4; kubectl -n hope-v2 patch deploy hope-api --type strategic -p '$(sed "s/APP/hope-api/" /root/e18/pin-api-12.json | tr -d '\n')' >/dev/null && echo hope-api pinned lab-cpu-1/lab-cpu-2; kubectl -n hope-v2 patch hpa hope-api --type merge -p '{\"spec\":{\"minReplicas\":2,\"maxReplicas\":2}}' >/dev/null; kubectl -n hope-v2 scale deploy/hope-api --replicas=2 >/dev/null; kubectl -n hope-v2 rollout status deploy/hope-text --timeout=600s | tail -1; kubectl -n hope-v2 rollout status deploy/hope-api --timeout=600s | tail -1" 700 | tee -a $O/node2b.log
pods | tee $O/pods-0.txt | tee -a $O/node2b.log
grep -q 'hope-text.*lab-cpu-4.*true' $O/pods-0.txt && ! grep -q 'hope-api.*lab-cpu-4' $O/pods-0.txt || { log "ERROR placement"; exit 1; }
# 1. only the lab-cpu-4 text pod may produce
kc "kubectl cordon lab-cpu-2 >/dev/null; kubectl -n hope-v2 delete \$(kubectl -n hope-v2 get pod -l app=hope-text --field-selector spec.nodeName=lab-cpu-2 -o name) --wait=true >/dev/null; echo cordoned lab-cpu-2, its text pod deleted" 120 | tee -a $O/node2b.log
sleep 5; pods | tee $O/pods-1.txt | tee -a $O/node2b.log
[ "$(grep -c 'hope-text.*true' $O/pods-1.txt)" = 1 ] && grep -q 'hope-text.*lab-cpu-4.*true' $O/pods-1.txt || { log "ERROR not exactly one ready text pod on lab-cpu-4"; kc "kubectl uncordon lab-cpu-2" 30; exit 1; }
# 2. producers
echo "rm -f /tmp/n2b-go /root/e20-node2b.json; systemctl reset-failed n2b >/dev/null 2>&1; systemd-run --quiet --collect --unit=n2b /bin/bash -c 'python3 /root/e20-node2b.py /root/e20-node2b.json 4 2 1000 200 > /root/e20-node2b.out 2>&1'" | /root/gx.sh 610 30 >/dev/null
for i in $(seq 1 60); do echo "grep -c '^POST' /root/e20-node2b.out" | /root/gx.sh 610 15 | head -1 | grep -qx 4 && break; sleep 1; done
log "phase 1: $(echo 'grep ^POST /root/e20-node2b.out | tr "\n" ";"' | /root/gx.sh 610 15 | head -1)"
# 3. second text pod on lab-cpu-2, then readers
kc "kubectl uncordon lab-cpu-2 >/dev/null; kubectl -n hope-v2 rollout status deploy/hope-text --timeout=300s | tail -1" 330 | tee -a $O/node2b.log
pods | tee $O/pods-2.txt | tee -a $O/node2b.log
echo "touch /tmp/n2b-go" | /root/gx.sh 610 15 >/dev/null; log "readers released"
sleep 8
snap pre-stop
TS=$(date +%s.%N); qm stop 623 >/dev/null 2>&1; log "fault node qm stop 623 (t=$TS)"; echo "$TS" > $O/stop-epoch.txt
sleep 10; snap stop+10
sleep 10; snap stop+20
sleep 40; snap stop+60; qm start 623 >/dev/null 2>&1; log "node started"
for i in $(seq 1 120); do r=$(kc "kubectl get node lab-cpu-4 --no-headers | awk '{print \$2}'" 15 | head -1); [ "$r" = Ready ] && break; sleep 3; done; log "node $r"
for i in $(seq 1 80); do echo "systemctl is-active -q n2b && echo run || echo done" | /root/gx.sh 610 15 | grep -q done && break; sleep 5; done
snap end
echo "cat /root/e20-node2b.json" | /root/gx.sh 610 60 | grep -v '^\[exit' > $O/driver.json; echo "cat /root/e20-node2b.out" | /root/gx.sh 610 30 | grep -v '^\[exit' > $O/driver.out
CIDS=$(python3 -c "import json;print(','.join(\"'\"+t['cid']+\"'\" for t in json.load(open('$O/driver.json'))['tasks'] if t.get('cid')))" 2>/dev/null || true)
[ -n "$CIDS" ] && kc "kubectl -n hope-v2 exec -i hope-postgres-0 -- sh -c 'psql -U \"\$POSTGRES_USER\" -d hope -At -F\"|\"' <<'SQL'
select \"requestId\", count(*), string_agg(status||'/'||operation||'/'||tier||'.'||attempt, ',' order by \"startedAt\") from core.\"AiInferenceAttempt\" where service='text' and \"requestId\" in ($CIDS) group by 1;
SQL" 120 > $O/side-effects.txt 2>&1 || true
pods | tee $O/pods-after.txt | tee -a $O/node2b.log
kc "kubectl -n hope-v2 patch deploy hope-text --type json -p '$(tr -d '\n' < /root/e18/unpin.json)' >/dev/null && echo hope-text unpinned; kubectl -n hope-v2 patch deploy hope-api --type json -p '$(tr -d '\n' < /root/e18/unpin.json)' >/dev/null && echo hope-api unpinned; kubectl -n hope-v2 patch hpa hope-api --type merge -p '{\"spec\":{\"minReplicas\":1,\"maxReplicas\":1}}' >/dev/null; kubectl -n hope-v2 rollout status deploy/hope-text --timeout=600s | tail -1; kubectl -n hope-v2 rollout status deploy/hope-api --timeout=600s | tail -1" 660 | tee -a $O/node2b.log
pods | tee -a $O/node2b.log
log "NODE2B-DONE"

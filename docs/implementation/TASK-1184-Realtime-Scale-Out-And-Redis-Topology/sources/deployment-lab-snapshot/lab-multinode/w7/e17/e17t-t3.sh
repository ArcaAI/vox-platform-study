#!/bin/bash
# TASK-1184 E-17 T3: Temporal server restart mid-load. 2 batch workers (concurrency 4), engine temporal; 4 x 20.9-min jobs, then
# delete the hope-temporal pod (normal delete; auto-setup 1.25.1 on Postgres DBs temporal/temporal_visibility), submit a 5th job while
# Temporal is down, wait for the new pod, poll all. Engine restored to dramatiq by the trap.
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; NS=hope-v2; O=/root/e17/t3; mkdir -p $O; cd /root/e17
log(){ echo "$(date -u +%T.%3N) $*" | tee -a $O/chain.log; }
restore(){ python3 /root/e10-setting.py stt.batch.engine '"dramatiq"' > $O/engine-restore.txt 2>&1; log "RESTORED engine $(tail -1 $O/engine-restore.txt)"; }
trap restore EXIT
log start; kubectl -n $NS scale deploy hope-stt-batch-temporal --replicas=2; kubectl -n $NS rollout status deploy/hope-stt-batch-temporal --timeout=600s | tail -1
sleep 5; PODS=$(kubectl -n $NS get pods -l app=hope-stt-batch-temporal --field-selector=status.phase=Running -o name | sed 's#pod/##'); log "workers $(echo $PODS)"
for p in $PODS; do (kubectl -n $NS logs -f $p -c worker --since=1s > $O/$p.log 2>&1 &); done
TP=$(kubectl -n $NS get pods -l app=hope-temporal -o name | sed 's#pod/##'); log "temporal pod $TP"
(kubectl -n $NS logs -f deploy/hope-api --since=1s > $O/api.log 2>&1 &)
( kubectl -n $NS get pods -l app=hope-temporal -w > $O/temporal-watch.txt 2>&1 & )
python3 /root/e10-setting.py stt.batch.engine '"temporal"' > $O/engine-set.txt 2>&1; log "engine temporal"; sleep 20
python3 e17t-submit.py submit $O/t3.jsonl 4 0 lab-realtime-transcription-vllm /root/e17/e17t-21min.wav >> $O/chain.log 2>&1
sleep 1; log "delete $TP"; kubectl -n $NS delete pod $TP --wait=false >> $O/chain.log 2>&1
sleep 3; log "submit #5 while Temporal restarts"; python3 e17t-submit.py submit $O/t3.jsonl 1 0 lab-realtime-transcription-vllm /root/e17/e17t-21min.wav >> $O/chain.log 2>&1; log "submit #5 returned"
kubectl -n $NS rollout status deploy/hope-temporal --timeout=600s >> $O/chain.log 2>&1; log "temporal ready: $(kubectl -n $NS get pods -l app=hope-temporal -o wide | tail -n +2)"
python3 -c "import json;[print(json.loads(l)['id']) for l in open('$O/t3.jsonl') if json.loads(l).get('id')]" > $O/ids.txt
python3 e17t-submit.py poll $O/t3.jsonl 1200 > $O/poll.txt 2>&1; log "poll done: $(cat $O/t3.jsonl.final.json)"
python3 jobget.py $O/ids.txt > $O/jobs.txt 2>&1
kubectl -n $NS exec deploy/hope-temporal -- tctl --ad hope-temporal:7233 workflow list --pagesize 30 > $O/tctl-list.txt 2>&1
kubectl -n $NS logs deploy/hope-temporal --tail=300 > $O/temporal.log 2>&1
pkill -f "logs -f" ; pkill -f "app=hope-temporal -w"; log end

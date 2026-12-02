#!/bin/bash
# TASK-1184 E-17 T1 (build sha-6dee185f): batch worker killed mid-activity. 2 workers (hope-stt-batch-temporal), engine temporal,
# MODE=force: N x 20.9-min jobs (WAV env), the 52.2-min file fails /complete with 413 (100 kB body limit), force-delete (grace 0) the worker running the most jobs KD (default 4) s after the Nth stt.batch.started (crash:
# retry after the 60 s heartbeat timeout). MODE=graceful: same, plain delete (SIGTERM, worker graceful shutdown -> WORKER_SHUTDOWN retry).
# Engine restored to dramatiq by the trap. MODE=none: control, no kill. usage: e17t-t1.sh <run-name> force|graceful|none [n-jobs=4]
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; NS=hope-v2; RUN=$1; MODE=$2; N=${3:-4}; O=/root/e17/$RUN; mkdir -p $O; cd /root/e17
restore(){ python3 /root/e10-setting.py stt.batch.engine '"dramatiq"' > $O/engine-restore.txt 2>&1; echo "$(date -u +%T) RESTORED engine" >> $O/chain.log; }
trap restore EXIT
log(){ echo "$(date -u +%T.%3N) $*" | tee -a $O/chain.log; }
log "start $RUN $MODE"; python3 /root/hope-prom.py 'sum(vllm:request_success_total)' > $O/vllm-before.txt 2>&1
kubectl -n $NS scale deploy hope-stt-batch-temporal --replicas=2; kubectl -n $NS rollout status deploy/hope-stt-batch-temporal --timeout=600s | tail -1
sleep 5; PODS=$(kubectl -n $NS get pods -l app=hope-stt-batch-temporal --field-selector=status.phase=Running -o name | sed 's#pod/##'); log "pods $(echo $PODS)"
kubectl -n $NS get pods -l app=hope-stt-batch-temporal -o wide >> $O/chain.log
for p in $PODS; do (kubectl -n $NS logs -f $p -c worker --since=1s > $O/$p.log 2>&1 &) ; done
python3 /root/e10-setting.py stt.batch.engine '"temporal"' > $O/engine-set.txt 2>&1; log "engine temporal"; sleep 20
python3 e17t-submit.py submit $O/t1.jsonl $N 0 lab-realtime-transcription-vllm ${WAV:-/root/e17/e17t-21min.wav} >> $O/chain.log 2>&1
python3 -c "import json;[print(json.loads(l)['id']) for l in open('$O/t1.jsonl')]" > $O/ids.txt
for i in $(seq 1 600); do n=$(cat $O/*.log 2>/dev/null | grep -c '"stt.batch.started"'); [ "$n" -ge $N ] && break; sleep 0.5; done
log "started events: $n"; for p in $PODS; do log "  $p started=$(grep -c '"stt.batch.started"' $O/$p.log)"; done
sleep ${KD:-4}
VICTIM=$(for p in $PODS; do echo "$(grep -c '"stt.batch.started"' $O/$p.log) $(grep -c '"stt.batch.completed"' $O/$p.log) $p"; done | sort -k1,1nr | head -1)
log "victim (started completed pod): $VICTIM"; V=$(echo $VICTIM | awk '{print $3}')
if [ "$MODE" = none ]; then :; elif [ "$MODE" = force ]; then kubectl -n $NS delete pod $V --grace-period=0 --force >> $O/chain.log 2>&1; else kubectl -n $NS delete pod $V --wait=false >> $O/chain.log 2>&1; fi
[ "$MODE" = none ] || log "deleted $V ($MODE)"
sleep 15; for p in $(kubectl -n $NS get pods -l app=hope-stt-batch-temporal -o name | sed 's#pod/##'); do [ -f $O/$p.log ] || { (kubectl -n $NS logs -f $p -c worker > $O/$p.log 2>&1 &); log "following new pod $p"; }; done
python3 e17t-submit.py poll $O/t1.jsonl 1800 > $O/poll.txt 2>&1
log "poll done: $(cat $O/t1.jsonl.final.json)"
python3 /root/hope-prom.py 'sum(vllm:request_success_total)' > $O/vllm-after.txt 2>&1
python3 jobget.py $O/ids.txt > $O/jobs.txt 2>&1
kubectl -n $NS exec deploy/hope-temporal -- tctl --ad hope-temporal:7233 workflow list --pagesize 20 > $O/tctl-list.txt 2>&1
pkill -f "kubectl -n $NS logs -f" ; log end

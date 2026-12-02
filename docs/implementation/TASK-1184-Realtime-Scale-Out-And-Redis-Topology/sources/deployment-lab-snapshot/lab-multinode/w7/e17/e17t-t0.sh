#!/bin/bash
# TASK-1184 E-17 T0 re-run (build sha-6dee185f): 1 worker, engine temporal, one 626 s job, poll; engine restored to dramatiq by the trap.
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; NS=hope-v2; O=/root/e17/t0r; mkdir -p $O; cd /root/e17
restore(){ python3 /root/e10-setting.py stt.batch.engine '"dramatiq"' > $O/engine-restore.txt 2>&1; echo "$(date -u +%T) RESTORED engine" >> $O/chain.log; }
trap restore EXIT
log(){ echo "$(date -u +%T) $*" | tee -a $O/chain.log; }
log start; python3 /root/hope-prom.py 'sum(vllm:request_success_total)' > $O/vllm-before.txt 2>&1
kubectl -n $NS scale deploy hope-stt-batch-temporal --replicas=1; kubectl -n $NS rollout status deploy/hope-stt-batch-temporal --timeout=600s | tail -1
kubectl -n $NS get pods -l app=hope-stt-batch-temporal -o wide >> $O/chain.log
python3 /root/e10-setting.py stt.batch.engine '"temporal"' > $O/engine-set.txt 2>&1; log "engine temporal"; sleep 20
python3 e17t-submit.py submit $O/t0.jsonl 1 0 lab-realtime-transcription-vllm /root/e17/e17t-10min.wav >> $O/chain.log 2>&1
python3 e17t-submit.py poll $O/t0.jsonl 2400 > $O/poll.txt 2>&1
log "poll done: $(cat $O/t0.jsonl.final.json)"
python3 /root/hope-prom.py 'sum(vllm:request_success_total)' > $O/vllm-after.txt 2>&1
for p in $(kubectl -n $NS get pods -l app=hope-stt-batch-temporal -o name); do kubectl -n $NS logs $p --tail=-1 > $O/$(basename $p).log 2>&1; done
log end

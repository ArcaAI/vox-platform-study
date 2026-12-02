#!/bin/bash
# TASK-1184 E-17 T2s (diagnostic for T2n's zero KEDA metric): same load as T2 (concurrency 1, 5 x 20.9-min jobs) without KEDA;
# sample Temporal's own task-queue stats (temporal task-queue describe, enhanced API) every ~1 s. Restores concurrency 4 + engine.
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; NS=hope-v2; O=/root/e17/t2s; mkdir -p $O; cd /root/e17
log(){ echo "$(date -u +%T.%3N) $*" | tee -a $O/chain.log; }
restore(){ kill $SP 2>/dev/null; python3 /root/e10-setting.py stt.batch.engine '"dramatiq"' > $O/engine-restore.txt 2>&1; python3 /root/e10-setting.py stt.workers.concurrency 4 > $O/conc-restore.txt 2>&1
  kubectl -n $NS rollout restart deploy/hope-stt-batch-temporal >> $O/chain.log 2>&1; kubectl -n $NS rollout status deploy/hope-stt-batch-temporal --timeout=600s >> $O/chain.log 2>&1
  log "RESTORED engine=$(tail -1 $O/engine-restore.txt) conc=$(tail -1 $O/conc-restore.txt)"; }
trap restore EXIT
log start; python3 /root/e10-setting.py stt.workers.concurrency 1 > $O/conc-set.txt 2>&1; log "conc $(tail -1 $O/conc-set.txt)"
kubectl -n $NS scale deploy hope-stt-batch-temporal --replicas=1; kubectl -n $NS rollout restart deploy/hope-stt-batch-temporal; kubectl -n $NS rollout status deploy/hope-stt-batch-temporal --timeout=600s | tail -1; sleep 20
( while true; do echo "== $(date -u +%T)"; kubectl -n $NS exec deploy/hope-temporal -c temporal -- temporal task-queue describe --address hope-temporal:7233 -n default -t stt-batch-default 2>&1 | sed -n 2,4p; done > $O/tq-stats.txt ) & SP=$!
python3 /root/e10-setting.py stt.batch.engine '"temporal"' > $O/engine-set.txt 2>&1; log "engine temporal"; sleep 20
python3 e17t-submit.py submit $O/t2s.jsonl 5 0 lab-realtime-transcription-vllm /root/e17/e17t-21min.wav >> $O/chain.log 2>&1
python3 e17t-submit.py poll $O/t2s.jsonl 900 > $O/poll.txt 2>&1; log "poll done: $(cat $O/t2s.jsonl.final.json)"; sleep 10; log end

#!/bin/bash
# TASK-1184 E-17 T2 (owner option (a), 2026-11-25): scale on Temporal backlog. LAB DELTAS, all restored by the trap:
#   stt.workers.concurrency 4 -> 1 (SYSTEM global-kv; restored by writing 4 = descriptor default, SYSTEM rows cannot be reset),
#   ScaledObject hope-stt-batch-temporal (e17t-keda.yaml: temporal scaler, stt-batch-default, target 2, min 1 / max 3),
#   stt.batch.engine temporal -> dramatiq; Role+RoleBinding keda-scale-hope-stt-batch-temporal + NetworkPolicies keda-operator-to-temporal (keda) / allow-keda-operator-to-temporal (hope-v2) (e17t-keda-rbac.yaml, run t2n; run t2r: first run t2 had none, KEDA denied deployments/scale). Load: 5 x 20.9-min jobs at once (stt.batch.maxActiveJobsPerUser stays 5).
# Sampler every 2 s: deploy spec/ready, HPA desired + metric. After the queue drains, 330 s more for scale-in. Worker left at 1 replica.
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; NS=hope-v2; O=/root/e17/${RUN:-t2}; mkdir -p $O; cd /root/e17
log(){ echo "$(date -u +%T.%3N) $*" | tee -a $O/chain.log; }
restore(){ kill $SP 2>/dev/null; kubectl -n $NS delete scaledobject hope-stt-batch-temporal --ignore-not-found >> $O/chain.log 2>&1; sleep 10
  kubectl delete -f /root/e17/e17t-keda-rbac.yaml --ignore-not-found >> $O/chain.log 2>&1
  python3 /root/e10-setting.py stt.batch.engine '"dramatiq"' > $O/engine-restore.txt 2>&1
  python3 /root/e10-setting.py stt.workers.concurrency 4 > $O/conc-restore.txt 2>&1
  kubectl -n $NS scale deploy hope-stt-batch-temporal --replicas=1 >> $O/chain.log 2>&1; kubectl -n $NS rollout restart deploy/hope-stt-batch-temporal >> $O/chain.log 2>&1
  kubectl -n $NS rollout status deploy/hope-stt-batch-temporal --timeout=600s >> $O/chain.log 2>&1
  log "RESTORED engine=$(tail -1 $O/engine-restore.txt) conc=$(tail -1 $O/conc-restore.txt) SO=$(kubectl -n $NS get scaledobject -o name | grep -c batch) rbac=$(kubectl -n $NS get role,rolebinding -o name | grep -c stt-batch) netpol=$(kubectl get networkpolicy -A -o name | grep -c keda-operator-to-temporal) hpa=$(kubectl -n $NS get hpa -o name | grep -c batch)"; }
trap restore EXIT
log start; python3 /root/hope-prom.py 'sum(vllm:request_success_total)' > $O/vllm-before.txt 2>&1
python3 /root/e10-setting.py stt.workers.concurrency 1 > $O/conc-set.txt 2>&1; log "conc: $(tail -1 $O/conc-set.txt)"
kubectl -n $NS scale deploy hope-stt-batch-temporal --replicas=1; kubectl -n $NS rollout restart deploy/hope-stt-batch-temporal; kubectl -n $NS rollout status deploy/hope-stt-batch-temporal --timeout=600s | tail -1
sleep 10; P=$(kubectl -n $NS get pods -l app=hope-stt-batch-temporal --field-selector=status.phase=Running -o name | head -1)
sleep 20; P=$(kubectl -n $NS get pods -l app=hope-stt-batch-temporal -o name | tail -1); log "slots: $(kubectl -n $NS logs $P -c worker | grep -o '"activity_slots":[0-9]*' | tail -1) on $P"
kubectl apply -f /root/e17/e17t-keda-rbac.yaml >> $O/chain.log 2>&1; kubectl apply -f /root/e17/e17t-keda.yaml >> $O/chain.log 2>&1; sleep 25
for i in $(seq 1 12); do R=$(kubectl -n $NS get scaledobject hope-stt-batch-temporal -o jsonpath='{.status.conditions[?(@.type=="Ready")].status}'); [ "$R" = True ] && break; sleep 5; done
kubectl -n $NS get scaledobject hope-stt-batch-temporal -o json | jq -c .status.conditions >> $O/chain.log
[ "$R" = True ] || { log "ScaledObject not Ready, no load"; exit 1; }; log "ScaledObject Ready"
kubectl -n $NS get scaledobject hope-stt-batch-temporal >> $O/chain.log 2>&1; kubectl -n $NS get hpa keda-hpa-hope-stt-batch-temporal >> $O/chain.log 2>&1
( while true; do echo "$(date -u +%T) $(kubectl -n $NS get deploy hope-stt-batch-temporal -o jsonpath='{.spec.replicas}/{.status.readyReplicas}') $(kubectl -n $NS get hpa keda-hpa-hope-stt-batch-temporal -o jsonpath='{.status.desiredReplicas} {.status.currentMetrics[0].external.current.averageValue}' 2>/dev/null)"; sleep 2; done > $O/sampler.txt ) & SP=$!
( kubectl -n $NS get pods -l app=hope-stt-batch-temporal -w -o wide > $O/pods-watch.txt 2>&1 & )
python3 /root/e10-setting.py stt.batch.engine '"temporal"' > $O/engine-set.txt 2>&1; log "engine temporal"; sleep 20
python3 e17t-submit.py submit $O/t2.jsonl 5 0 lab-realtime-transcription-vllm /root/e17/e17t-21min.wav >> $O/chain.log 2>&1
python3 -c "import json;[print(json.loads(l)['id']) for l in open('$O/t2.jsonl')]" > $O/ids.txt
python3 e17t-submit.py poll $O/t2.jsonl 1800 > $O/poll.txt 2>&1; log "poll done: $(cat $O/t2.jsonl.final.json)"
python3 jobget.py $O/ids.txt > $O/jobs.txt 2>&1
for p in $(kubectl -n $NS get pods -l app=hope-stt-batch-temporal -o name); do kubectl -n $NS logs $p -c worker > $O/$(basename $p).log 2>&1; done
log "scale-in watch 330 s"; sleep 330
kubectl -n $NS describe hpa keda-hpa-hope-stt-batch-temporal | tail -25 > $O/hpa-describe.txt 2>&1
python3 /root/hope-prom.py 'sum(vllm:request_success_total)' > $O/vllm-after.txt 2>&1
pkill -f "get pods -l app=hope-stt-batch-temporal -w"; log end

#!/bin/bash
# TASK-1184 E-18 watcher (runs on lab-srv-2, off the nodes under test): every 5 s one line with each service's
# ready/desired, the hope-api and hope-stt endpoints ready, and nodes not Ready. usage: e18-watch.sh <out> <seconds>
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; N=hope-v2; OUT=$1; end=$(( $(date +%s) + $2 ))
while [ $(date +%s) -lt $end ]; do
  d=$(kubectl -n $N get deploy hope-api hope-stt hope-text hope-harness hope-harness-worker hope-mlflow hope-guardrail hope-lmstudio hope-vllm-asr-gpu0 hope-vllm-asr-gpu1 -o jsonpath='{range .items[*]}{.metadata.name}={.status.readyReplicas}/{.spec.replicas} {end}' 2>/dev/null | sed 's/hope-//g')
  q=$(kubectl -n $N get sts hope-qdrant -o jsonpath='qdrant={.status.readyReplicas}/{.spec.replicas}' 2>/dev/null)
  e=$(for s in hope-api hope-stt hope-text; do echo -n "ep:${s#hope-}=$(kubectl -n $N get endpointslices -l kubernetes.io/service-name=$s -o jsonpath='{range .items[*].endpoints[*]}{.conditions.ready}{" "}{end}' 2>/dev/null | tr ' ' '\n' | grep -c true) "; done)
  n=$(kubectl get nodes --no-headers 2>/dev/null | awk '$2!="Ready"{printf "%s:%s ", $1, $2}')
  echo "$(date +%s) $d $q $e notready=[${n}]" >> $OUT
  sleep 5
done

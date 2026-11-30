#!/bin/bash
# TASK-1184 E-17 T2-R sampler (lab-srv-1), every ~2 s, until killed. Four files in $1:
#   tq.txt     "== <epoch>" + `temporal task-queue describe` (enhanced API) of stt-batch-default, JSON when the CLI gives it
#   match.txt  "<epoch> <pod> <approximate_backlog_count line>" for stt_batch_default, read from each matching pod's own :9090
#   prom.txt   "<epoch> <value>" of the KEDA query through a long-lived port-forward to the platform Prometheus
#   k8s.txt    "<epoch> spec/ready=<r>/<r> hpa=<metric> desired=<n> pods=<names>"
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; NS=hope-v2; O=$1; mkdir -p $O
Q='sum(approximate_backlog_count{taskqueue="stt_batch_default",task_type="Activity"})'
kubectl -n $NS port-forward svc/prometheus 19091:9090 >/dev/null 2>&1 & PF=$!
trap 'kill $PF $L1 $L2 $L3 2>/dev/null' EXIT
( while true; do echo "== $(date +%s.%N | cut -c1-14)"; kubectl -n $NS exec deploy/hope-temporal -c temporal -- temporal task-queue describe --address hope-temporal:7233 -n default -t stt-batch-default -o json 2>&1 | tr -d '\n' | cut -c1-4000; echo; sleep 1; done >> $O/tq.txt ) & L1=$!
( while true; do t=$(date +%s.%N | cut -c1-14); for p in $(kubectl -n $NS get pod -o name | grep hope-temporal-matching); do
    kubectl -n $NS exec $p -c temporal -- sh -c 'wget -qO- http://127.0.0.1:9090/metrics' 2>/dev/null | grep '^approximate_backlog_count{' | grep stt_batch_default | sed "s|^|$t ${p#pod/} |"; done; sleep 1; done >> $O/match.txt ) & L2=$!
( sleep 3; while true; do v=$(curl -s --max-time 3 --data-urlencode "query=$Q" http://127.0.0.1:19091/api/v1/query | python3 -c "import json,sys; r=json.load(sys.stdin)['data']['result']; print(r[0]['value'][1] if r else 'none')" 2>/dev/null); echo "$(date +%s.%N | cut -c1-14) ${v:-err}"; sleep 2; done >> $O/prom.txt ) & L3=$!
while true; do
  echo "$(date +%s.%N | cut -c1-14) spec/ready=$(kubectl -n $NS get deploy hope-stt-batch-temporal -o jsonpath='{.spec.replicas}/{.status.readyReplicas}') hpa=$(kubectl -n $NS get hpa keda-hpa-hope-stt-batch-temporal -o jsonpath='{.status.currentMetrics[0].external.current.averageValue}' 2>/dev/null) desired=$(kubectl -n $NS get hpa keda-hpa-hope-stt-batch-temporal -o jsonpath='{.status.desiredReplicas}' 2>/dev/null) pods=$(kubectl -n $NS get pods -l app=hope-stt-batch-temporal --no-headers 2>/dev/null | awk '{printf "%s:%s:%s,", $1, $2, $3}')" >> $O/k8s.txt
  sleep 2; done

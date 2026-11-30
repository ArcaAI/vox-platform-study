#!/bin/bash
# TASK-1184 3329635 check: every 15 s, from Prometheus: spec replicas, live sessions, max p95, the UNGATED step-up query (w8c 4794699)
# and the GATED one (3329635). usage: e9g-qsamp.sh <out.tsv> <seconds>
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; OUT=$1; end=$(( $(date +%s) + $2 ))
U='(max(kube_deployment_spec_replicas{deployment="hope-stt",namespace="hope-v2"}) + 1) * on () (max(hope:inference_replica_latency_p95:seconds{service="hope-stt",namespace="hope-v2"}) > bool 1.0)'
G="$U"' * on () (sum(hope:inference_replica_active:sum{service="hope-stt",namespace="hope-v2"}) > bool 0)'
q() { kubectl -n hope-v2 exec deploy/prometheus -- wget -qO- "http://127.0.0.1:9090/api/v1/query?query=$(python3 -c 'import sys,urllib.parse;print(urllib.parse.quote(sys.argv[1]))' "$1")" 2>/dev/null | jq -r '.data.result[0].value[1] // "none"'; }
echo -e "ts\tspec\tlive\tp95\tungated\tgated" > $OUT
while [ $(date +%s) -lt $end ]; do t=$(date +%s)
  echo -e "$t\t$(q 'max(kube_deployment_spec_replicas{deployment="hope-stt",namespace="hope-v2"})')\t$(q 'sum(hope:inference_replica_active:sum{service="hope-stt",namespace="hope-v2"})')\t$(q 'max(hope:inference_replica_latency_p95:seconds{service="hope-stt",namespace="hope-v2"})')\t$(q "$U")\t$(q "$G")" >> $OUT
  sleep $(( 15 - ( $(date +%s) - t ) > 0 ? 15 - ( $(date +%s) - t ) : 1 )); done

#!/bin/bash
# TASK-1184 E-9 per-pod gateway memory (orchestrator 2026-11-24: headroom of the memory trigger under load). Runs on lab-srv-1.
# Every 15 s: epoch pod working-set (metrics-server, what the HPA memory trigger uses) cgroup memory.current, and requests.
# usage: e9-mem-sampler.sh <out> <seconds>
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml
OUT=$1; END=$(( $(date +%s) + $2 ))
while [ "$(date +%s)" -lt "$END" ]; do
  T=$(date +%s.%N | cut -c1-14)
  kubectl -n hope-v2 get --raw /apis/metrics.k8s.io/v1beta1/namespaces/hope-v2/pods 2>/dev/null | jq -r --arg t "$T" '.items[] | select(.metadata.name|startswith("hope-api-")) | $t + " " + .metadata.name + " ws=" + (.containers[] | select(.name=="api") | .usage.memory) + " cpu=" + (.containers[] | select(.name=="api") | .usage.cpu)' >> $OUT
  sleep 15
done

#!/bin/bash
# TASK-1184 E-8 sampler (runs on lab-srv-1): every 2 s, for each hope-api pod, its Ready condition and container cgroup
# memory.current (via kubectl exec, which does not use the pod network, so it works for a partitioned pod), plus Valkey
# used_memory and connected_clients. One line per pod per sample: epoch pod node ready mem_bytes.  usage: e8-sampler.sh <out> <seconds>
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml
OUT=$1; END=$(( $(date +%s) + $2 ))
while [ "$(date +%s)" -lt "$END" ]; do
  T=$(date +%s.%N | cut -c1-14)
  kubectl -n hope-v2 get pod -l app=hope-api -o go-template='{{range .items}}{{.metadata.name}} {{.spec.nodeName}} {{range .status.conditions}}{{if eq .type "Ready"}}{{.status}}{{end}}{{end}}{{"\n"}}{{end}}' 2>/dev/null | while read p n r; do
    m=$(timeout 3 kubectl -n hope-v2 exec $p -c api -- cat /sys/fs/cgroup/memory.current 2>/dev/null || echo NA)
    echo "$T $p $n $r $m"
  done >> $OUT
  v=$(timeout 3 kubectl -n hope-v2 exec hope-redis-0 -c redis -- sh -c 'valkey-cli -a "$REDIS_PASSWORD" --no-auth-warning info memory | grep ^used_memory: ; valkey-cli -a "$REDIS_PASSWORD" --no-auth-warning info clients | grep ^connected_clients:' 2>/dev/null | tr -d '\r' | tr '\n' ' ')
  echo "$T valkey $v" >> $OUT
  # E-8 r2 (OD-W7-45): the Service's EndpointSlice view, i.e. what Traefik routes to (pod ready/serving/terminating)
  e=$(kubectl -n hope-v2 get endpointslice -l kubernetes.io/service-name=hope-api -o go-template='{{range .items}}{{range .endpoints}}{{.targetRef.name}}:r={{.conditions.ready}},s={{.conditions.serving}} {{end}}{{end}}' 2>/dev/null)
  echo "$T endpoints $e" >> $OUT
  sleep 2
done

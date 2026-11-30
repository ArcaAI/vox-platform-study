#!/bin/bash
# TASK-1184 E-9 sampler (runs on lab-srv-1). Every 5 s one line:
#   epoch spec=<deploy spec replicas> ready=<ready> hpa=<current>/<desired> metrics=<KEDA HPA current metrics> pods=<pod:node:Ready ...>
# and every 15 s one line with the per-pod live sessions the KEDA trigger reads (hope:inference_replica_active:sum).
# It also follows the logs of every hope-api pod it sees (filtered to warn/error and drain/close/resume lines) into
# <logdir>/<pod>.log, so a pod removed by scale-down keeps its drain trail.  usage: e9-sampler.sh <out> <seconds> <logdir>
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml
OUT=$1; END=$(( $(date +%s) + $2 )); LD=$3; mkdir -p $LD; i=0
while [ "$(date +%s)" -lt "$END" ]; do
  T=$(date +%s.%N | cut -c1-14)
  d=$(kubectl -n hope-v2 get deploy hope-api -o jsonpath='{.spec.replicas} {.status.readyReplicas}' 2>/dev/null)
  h=$(kubectl -n hope-v2 get hpa keda-hpa-hope-api -o json 2>/dev/null | jq -c '[.status.currentReplicas, .status.desiredReplicas, [.status.currentMetrics[]? | (.external.metric.name // .resource.name) + "=" + ((.external.current.averageValue // .external.current.value // (.resource.current.averageUtilization|tostring)) // "?")]]' 2>/dev/null)
  p=$(kubectl -n hope-v2 get pod -l app=hope-api -o go-template='{{range .items}}{{.metadata.name}}:{{.spec.nodeName}}:{{range .status.conditions}}{{if eq .type "Ready"}}{{.status}}{{end}}{{end}}{{if .metadata.deletionTimestamp}}:terminating{{end}} {{end}}' 2>/dev/null)
  echo "$T spec_ready=${d// /\/} hpa=$h pods=$p" >> $OUT
  for pod in $(kubectl -n hope-v2 get pod -l app=hope-api -o jsonpath='{.items[*].metadata.name}' 2>/dev/null); do
    [ -e $LD/$pod.log ] && continue; : > $LD/$pod.log
    ( kubectl -n hope-v2 logs -f $pod -c api --since=10m 2>/dev/null | grep --line-buffered -E '"level":"(warn|error)"|[Dd]rain|SIGTERM|[Ss]hutdown|1012|[Rr]esum' >> $LD/$pod.log ) &
  done
  if [ $(( i % 3 )) -eq 0 ]; then
    s=$(kubectl -n hope-v2 exec deploy/prometheus -- wget -qO- 'http://127.0.0.1:9090/api/v1/query?query=hope%3Ainference_replica_active%3Asum%7Bservice%3D%22hope-api%22%7D' 2>/dev/null | jq -r '[.data.result[] | .metric.pod + "=" + .value[1]] | join(" ")' 2>/dev/null)
    echo "$T sessions $s" >> $OUT
  fi
  i=$(( i + 1 )); sleep 5
done
pkill -f "kubectl -n hope-v2 logs -f hope-api" || true

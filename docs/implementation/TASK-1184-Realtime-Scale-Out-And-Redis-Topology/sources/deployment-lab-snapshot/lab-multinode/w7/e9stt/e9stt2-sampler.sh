#!/bin/bash
# TASK-1184 E-9 STT sampler (e9stt2: log followers start once the stt container is Ready) (lab-srv-1). Every 5 s: spec/ready of hope-stt, KEDA HPA current/desired + metrics, pods:node:Ready.
# Every 15 s: per-pod active sessions and inference p95 (the two trigger inputs), vLLM running/waiting per pool, Valkey used %.
# Follows each hope-stt pod's logs (warn/error, drain/hand-off/preStop/SIGTERM lines) into <logdir>/<pod>.log.
# usage: e9stt-sampler.sh <out> <seconds> <logdir>
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml
OUT=$1; END=$(( $(date +%s) + $2 )); LD=$3; mkdir -p $LD; i=0
Q() { kubectl -n hope-v2 exec deploy/prometheus -- wget -qO- "http://127.0.0.1:9090/api/v1/query?query=$1" 2>/dev/null; }
while [ "$(date +%s)" -lt "$END" ]; do
  T=$(date +%s.%N | cut -c1-14)
  d=$(kubectl -n hope-v2 get deploy hope-stt -o jsonpath='{.spec.replicas} {.status.readyReplicas}' 2>/dev/null)
  h=$(kubectl -n hope-v2 get hpa keda-hpa-hope-stt -o json 2>/dev/null | jq -c '[.status.currentReplicas, .status.desiredReplicas, [.status.currentMetrics[]? | (.external.metric.name // .resource.name) + "=" + ((.external.current.averageValue // .external.current.value // (.resource.current.averageUtilization|tostring)) // "?")]]' 2>/dev/null)
  p=$(kubectl -n hope-v2 get pod -l app=hope-stt -o go-template='{{range .items}}{{.metadata.name}}:{{.spec.nodeName}}:{{range .status.conditions}}{{if eq .type "Ready"}}{{.status}}{{end}}{{end}}{{if .metadata.deletionTimestamp}}:terminating{{end}} {{end}}' 2>/dev/null)
  echo "$T spec_ready=${d// /\/} hpa=$h pods=$p" >> $OUT
  for pod in $(kubectl -n hope-v2 get pod -l app=hope-stt -o jsonpath='{.items[*].metadata.name}' 2>/dev/null); do
    [ -e $LD/$pod.log ] && continue
    [ "$(kubectl -n hope-v2 get pod $pod -o jsonpath='{.status.containerStatuses[?(@.name=="stt")].ready}' 2>/dev/null)" = true ] || continue  # e9stt: followers started before Ready got nothing
    : > $LD/$pod.log
    ( kubectl -n hope-v2 logs -f $pod -c stt --since=10m 2>/dev/null | grep --line-buffered -i -E '"level":"(warn|error)"|drain|hand.?off|prestop|sigterm|shutdown|terminat' >> $LD/$pod.log ) &
  done
  if [ $(( i % 3 )) -eq 0 ]; then
    s=$(Q 'hope%3Ainference_replica_active%3Asum%7Bservice%3D%22hope-stt%22%7D' | jq -r '[.data.result[] | .metric.pod + "=" + .value[1]] | join(" ")')
    l=$(Q 'hope%3Ainference_replica_latency_p95%3Aseconds%7Bservice%3D%22hope-stt%22%7D' | jq -r '[.data.result[] | .metric.pod + "=" + (.value[1]|tostring|.[0:6])] | join(" ")')
    v=$(Q 'sum%20by%20(pod)(vllm%3Anum_requests_running)' | jq -r '[.data.result[] | (.metric.pod|.[0:22]) + "=" + .value[1]] | join(" ")')
    w=$(Q 'sum%20by%20(pod)(vllm%3Anum_requests_waiting)' | jq -r '[.data.result[] | (.metric.pod|.[0:22]) + "=" + .value[1]] | join(" ")')
    r=$(Q 'max(redis_memory_used_bytes)%2Fmax(redis_memory_max_bytes)*100' | jq -r '.data.result[0].value[1]|tonumber|floor')
    echo "$T sessions $s | p95 $l | vllm_run $v | vllm_wait $w | valkey_pct $r" >> $OUT
  fi
  i=$(( i + 1 )); sleep 5
done
pkill -f "kubectl -n hope-v2 logs -f hope-stt" || true

#!/bin/bash
# E-16 sampler (lab-srv-1): every 15 s, firing/pending ALERTS from Prometheus and active alerts in Alertmanager. usage: <out> <seconds>
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; OUT=$1; END=$(( $(date +%s) + $2 ))
while [ "$(date +%s)" -lt "$END" ]; do T=$(date -u +%T)
  a=$(kubectl -n hope-v2 exec deploy/prometheus -- wget -qO- 'http://127.0.0.1:9090/api/v1/query?query=ALERTS' 2>/dev/null | jq -r '[.data.result[] | select(.metric.alertname|test("^(SttRecording|Redis|MinIO|TargetDown|SttIngest|SttRelay|SttAudio|Node)")) | .metric.alertname + "{" + (.metric.artifact // .metric.pod // .metric.instance // "") + "}=" + .metric.alertstate] | sort | join(" ")')
  m=$(kubectl -n hope-v2 exec deploy/prometheus -- wget -qO- 'http://alertmanager:9093/api/v2/alerts?active=true' 2>/dev/null | jq -r '[.[] | select(.labels.alertname|test("^(SttRecording|Redis|MinIO|TargetDown|SttIngest|SttRelay|SttAudio|Node)")) | .labels.alertname + "{" + (.labels.artifact // .labels.pod // .labels.instance // "") + "}:" + .labels.severity] | sort | join(" ")')
  echo "$T prom: $a | am: $m" >> $OUT; sleep 15; done

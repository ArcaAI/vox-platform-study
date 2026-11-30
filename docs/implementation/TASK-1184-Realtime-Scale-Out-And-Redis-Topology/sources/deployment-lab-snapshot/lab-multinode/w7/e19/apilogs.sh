#!/bin/bash
# TASK-1184 E-19 (F-17.3): keep hope-api logs across pod replacements: every 60 s append each running hope-api pod's last
# 70 s of logs (with kubectl timestamps) to /root/e19-apilogs/<pod>.log; dedupe later by line. usage: apilogs.sh <duration s>
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; mkdir -p /root/e19-apilogs; end=$(( $(date +%s) + ${1:-5400} ))
while [ $(date +%s) -lt $end ]; do
  for p in $(kubectl -n hope-v2 get pod -l app=hope-api -o go-template='{{range .items}}{{.metadata.name}} {{end}}'); do
    kubectl -n hope-v2 logs $p --since=70s --timestamps >> /root/e19-apilogs/$p.log 2>/dev/null
  done; sleep 60
done

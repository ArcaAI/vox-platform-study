#!/bin/bash
# TASK-1184 E-17 queue sampler (lab-srv-1), every 3 s: per BullMQ queue wait/active (lists), failed/delayed/completed (zsets),
# the id counter; hope-api + checkpoint-worker pods; Valkey up. Read-only. usage: e17-qsample.sh <out> <seconds>
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; OUT=$1; END=$(( $(date +%s) + $2 ))
while [ "$(date +%s)" -lt "$END" ]; do
  T=$(date +%s.%N | cut -c1-14)
  q=$(kubectl -n hope-v2 exec hope-redis-0 -- sh -c 'for Q in AuditLog SysEvent WebhookDelivery TenantCheckpointExport; do P="bull:{$Q}:$Q"; printf "%s=%s/%s/%s/%s/%s/%s " $Q $(redis-cli -a "$REDIS_PASSWORD" --no-auth-warning llen $P:wait) $(redis-cli -a "$REDIS_PASSWORD" --no-auth-warning llen $P:active) $(redis-cli -a "$REDIS_PASSWORD" --no-auth-warning zcard $P:failed) $(redis-cli -a "$REDIS_PASSWORD" --no-auth-warning zcard $P:delayed) $(redis-cli -a "$REDIS_PASSWORD" --no-auth-warning zcard $P:completed) $(redis-cli -a "$REDIS_PASSWORD" --no-auth-warning get $P:id); done' 2>/dev/null || echo DOWN)
  p=$(kubectl -n hope-v2 get pod -l 'app in (hope-api,hope-checkpoint-worker)' -o go-template='{{range .items}}{{.metadata.name}}:{{range .status.conditions}}{{if eq .type "Ready"}}{{.status}}{{end}}{{end}}{{if .metadata.deletionTimestamp}}:term{{end}} {{end}}' 2>/dev/null)
  echo "$T q[wait/active/failed/delayed/completed/id] $q| pods $p" >> $OUT
  sleep 3
done

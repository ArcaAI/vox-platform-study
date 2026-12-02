#!/bin/bash
# TASK-1184 E-1c (orchestrator-approved, experiment-only lab config change, 2026-11-22): set the lab SYSTEM vLLM ASR
# connection's maxConcurrent (core."AiProviderConnection" id 87000000-0000-0000-0000-0000000000c5, provider vllm,
# baseUrl http://hope-vllm-asr:8867/v1) and gate on STT actually using it: 1-session probes until a fresh session's
# `stt.vllm.model_bound` log line carries the new cap (#83 lesson: never trust a DB write alone). Records before/after.
# Runs on pve-node1. usage: vllm-cap.sh <cap> <log-file>
set -euo pipefail
CAP=${1:?cap}; L=${2:?log}; K='export KUBECONFIG=/etc/rancher/k3s/k3s.yaml'; ID=87000000-0000-0000-0000-0000000000c5
log() { echo "$(date -u +%T) $*" | tee -a $L; }
q() { echo "$K; kubectl -n hope-v2 exec hope-postgres-0 -c postgres -- psql -U postgres -d hope -XAt -c \"$1\"" | /root/gx.sh 610 60 | grep -v '^\[exit'; }
log "before: $(q "select 'maxConcurrent='||coalesce(\\\"maxConcurrent\\\"::text,'null')||' _version='||\\\"_version\\\"||' updatedAt='||\\\"updatedAt\\\" from core.\\\"AiProviderConnection\\\" where id='$ID'")"
log "set: $(q "update core.\\\"AiProviderConnection\\\" set \\\"maxConcurrent\\\"=$CAP, \\\"_version\\\"=\\\"_version\\\"+1, \\\"updatedAt\\\"=now() where id='$ID' returning 'maxConcurrent='||\\\"maxConcurrent\\\"||' _version='||\\\"_version\\\"")" 
for i in $(seq 1 12); do
  T0=$(date +%s)
  AGENT=lab-realtime-transcription-vllm AUDIO=speech/speech-0.wav PROBE=e4-probe-edc.mjs HOLD=5 /root/e4-run.sh capgate-$CAP-$i graceful 1 15 0 45 120 > /dev/null 2>&1 || true
  got=$(echo "$K; for p in \$(kubectl -n hope-v2 get pod -l app=hope-stt -o go-template='{{range .items}}{{if not .metadata.deletionTimestamp}}{{.metadata.name}} {{end}}{{end}}'); do kubectl -n hope-v2 logs \$p -c stt --since=$(( $(date +%s) - T0 + 5 ))s | grep stt.vllm.model_bound | grep -o '\"max_concurrent\":[0-9]*' | tail -1; done" | /root/gx.sh 610 60 | grep -o '[0-9]*$' | sort -u | tr '\n' ' ')
  log "gate $i: model_bound max_concurrent seen: ${got:-none}"
  echo " $got " | grep -q " $CAP " && { log "CAP-GATE-OK $CAP"; exit 0; }
  sleep 20
done
log "CAP-GATE-FAIL $CAP"; exit 1

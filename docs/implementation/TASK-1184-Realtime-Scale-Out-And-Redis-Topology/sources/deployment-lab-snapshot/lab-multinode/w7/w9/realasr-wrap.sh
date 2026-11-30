#!/bin/bash
# TASK-1184 (orchestrator 2026-11-25): run a chain on the REAL ASR engine and prove it. pve-node1.
# Saves hope-stt, removes STT_SYNTHETIC_ASR (one rollout), runs "$@", re-adds the env from the saved deploy on EXIT (a second
# rollout), and records the vLLM request count before/after: ENGINE-CHECK PASS only if it rose (> 0 requests served).
# usage: realasr-wrap.sh <tag> <command...>
set -uo pipefail; TAG=$1; shift; L=/root/realasr-$TAG.log; K='export KUBECONFIG=/etc/rancher/k3s/k3s.yaml'
log() { echo "$(date -u +%T) $*" | tee -a $L; }
kc() { echo "$K; $1" | /root/gx.sh 610 ${2:-120} | grep -v '^\[exit' || true; }
vl() { kc "python3 /root/hope-prom.py 'sum(vllm:request_success_total)'" 60 | awk 'NR==2{print int($2)}'; }
kc "kubectl -n hope-v2 get deploy hope-stt -o json > /root/realasr-$TAG-deploy.saved.json" 30
IDX=$(kc "jq '.spec.template.spec.containers[0].env | map(.name) | index(\"STT_SYNTHETIC_ASR\")' /root/realasr-$TAG-deploy.saved.json" 20 | tr -d '\n')
restore() { if [ "$IDX" != null ]; then E=$(kc "jq -c '.spec.template.spec.containers[0].env[] | select(.name==\"STT_SYNTHETIC_ASR\")' /root/realasr-$TAG-deploy.saved.json" 20 | tr -d '\n')
    kc "kubectl -n hope-v2 patch deploy hope-stt --type json -p '[{\"op\":\"add\",\"path\":\"/spec/template/spec/containers/0/env/-\",\"value\":$E}]' && kubectl -n hope-v2 rollout status deploy/hope-stt --timeout=600s | tail -1" 660 | tee -a $L; fi
  V1=$(vl); log "vLLM requests before=$V0 after=$V1 delta=$(( ${V1:-0} - ${V0:-0} )) -> ENGINE-CHECK $([ $(( ${V1:-0} - ${V0:-0} )) -gt 0 ] && echo PASS || echo FAIL)"
  log "RESTORED STT_SYNTHETIC_ASR: $(kc "kubectl -n hope-v2 get deploy hope-stt -o json | jq -c '[.spec.template.spec.containers[0].env[].name | select(.==\"STT_SYNTHETIC_ASR\")]'" 30 | tr -d '\n')"; }
trap restore EXIT
if [ "$IDX" != null ]; then kc "kubectl -n hope-v2 patch deploy hope-stt --type json -p '[{\"op\":\"test\",\"path\":\"/spec/template/spec/containers/0/env/$IDX/name\",\"value\":\"STT_SYNTHETIC_ASR\"},{\"op\":\"remove\",\"path\":\"/spec/template/spec/containers/0/env/$IDX\"}]' && kubectl -n hope-v2 rollout status deploy/hope-stt --timeout=600s | tail -1" 660 | tee -a $L; log "STT_SYNTHETIC_ASR removed (env[$IDX])"; else log "STT_SYNTHETIC_ASR not present: already real"; fi
V0=$(vl); log "vLLM requests before: $V0; running: $*"
"$@"; log "command exit $?"

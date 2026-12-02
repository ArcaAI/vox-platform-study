#!/bin/bash
# TASK-1184 E-18b on Profile S (orchestrator 2026-11-22; bars 2026-11-23): text per-replica capacity.
# e18b2 (2026-11-23): lms-textload2.sh (STREAM_EVERY=2: half the workers stream, ttft + done-event check), per step also pod
# memory, GPU framebuffer used, and the request count per text pod from its own logs (spread). D=/root/e18b2. hope-text x1 then x2 behind
# hope-api (Traefik) -> LM Studio x1 (lab-gpu-1, gemma-4-e2b), concurrency C = 2 / 4 / 8 / 16, STEP s each (default 120).
# Per step: requests/s, ok/errors by status, latency p50/p95 (lms-textload.sh), and Prometheus windows: text and
# LM Studio pod CPU, GPU util/power/temperature on lab-gpu-1, hope-api 5xx. The tenant throttle (150/min) can cap high C:
# 429s are counted, not hidden. No STT load. Runs on pve-node1. usage: e18b-chain.sh [replicas...] (default: 1 2)
set -euo pipefail
RS=${*:-1 2}; CS=${CS:-2 4 8 16}; STEP=${STEP:-120}; K='export KUBECONFIG=/etc/rancher/k3s/k3s.yaml'; D=/root/e18b2; mkdir -p $D
log() { echo "$(date -u +%T) $*" | tee -a $D/events.log; }
kc() { echo "$K; $1" | /root/gx.sh 610 ${2:-120} | grep -v '^\[exit'; }
log "E-18b replicas=$RS C=$CS step=${STEP}s"
( sha256sum /root/e18b2-chain.sh /root/lms-textload2.sh | sed 's#/root/##'; kc "kubectl -n hope-v2 get deploy hope-text hope-lmstudio hope-api -o wide --no-headers; kubectl -n hope-v2 get hpa --no-headers" 30 ) > $D/setup.txt
TR0=$(kc "kubectl -n hope-v2 get deploy hope-text -o jsonpath='{.spec.replicas}'" 30 | head -1)
kc "kubectl -n hope-v2 scale deploy/hope-lmstudio --replicas=1 >/dev/null; kubectl -n hope-v2 rollout status deploy/hope-lmstudio --timeout=900s | tail -1" 960; log "hope-lmstudio replicas=1"
/root/quiet.sh
for r in $RS; do
  kc "kubectl -n hope-v2 scale deploy/hope-text --replicas=$r >/dev/null; kubectl -n hope-v2 rollout status deploy/hope-text --timeout=600s | tail -1; kubectl -n hope-v2 get pod -l app=hope-text -o wide --no-headers" 660 | tee -a $D/events.log; log "hope-text replicas=$r"
  # warm-up (model load / first-token caches), not measured
  echo "API_BASE=http://10.10.1.65/api/v1 API_HOST=api.hope.invalid STREAM_EVERY=0 /root/lms-textload2.sh /root/e18b2-warm.jsonl 1 30 >/dev/null 2>&1; echo warm" | /root/gx.sh 610 120 >/dev/null || true
  for c in $CS; do
    N=r$r-c$c; T0=$(date +%s); log "step $N start"
    echo "API_BASE=http://10.10.1.65/api/v1 API_HOST=api.hope.invalid BACKOFF_S=1 STREAM_EVERY=2 /root/lms-textload2.sh /root/e18b2-$N.jsonl $c $STEP > /root/e18b2-$N.log 2>&1; tail -1 /root/e18b2-$N.log" | /root/gx.sh 610 $(( STEP + 400 )) | grep -v '^\[exit' | sed "s/^/$N: /" | tee -a $D/events.log
    T1=$(date +%s); W=$(( T1 - T0 )); log "step $N end (${W}s)"
    echo "cat /root/e18b2-$N.jsonl" | /root/gx.sh 610 60 | grep -v '^\[exit' > $D/$N.jsonl || true
    kc "python3 /root/hope-prom.py --at $T1 'sum by (pod) (rate(container_cpu_usage_seconds_total{namespace=\"hope-v2\",pod=~\"hope-(text|lmstudio|api)-.*\",container!=\"\"}[${W}s]))' 'avg by (Hostname) (avg_over_time(DCGM_FI_DEV_GPU_UTIL[${W}s]))' 'max by (Hostname) (max_over_time(DCGM_FI_DEV_GPU_TEMP[${W}s]))' 'avg by (Hostname) (avg_over_time(DCGM_FI_DEV_POWER_USAGE[${W}s]))' 'sum by (status) (increase(http_requests_total{service=\"hope-api\",route=~\".*text-generations.*\"}[${W}s]))' 'max by (pod) (max_over_time(container_memory_working_set_bytes{namespace=\"hope-v2\",pod=~\"hope-(text|lmstudio|api)-.*\",container!=\"\"}[${W}s]))' 'max by (Hostname, gpu) (max_over_time(DCGM_FI_DEV_FB_USED[${W}s]))' 'max by (Hostname, gpu) (max_over_time(DCGM_FI_DEV_FB_FREE[${W}s]))'" 120 > $D/$N-prom.txt 2>&1 || true
    kc "for p in \$(kubectl -n hope-v2 get pod -l app=hope-text -o name); do echo \"\${p#pod/} \$(kubectl -n hope-v2 logs \$p --since=$(( W + 5 ))s 2>/dev/null | grep 'hope-text.access' | grep -cE '\"route\":\"/(generate|stream)')\"; done" 60 > $D/$N-textpods.txt 2>&1 || true
    sleep 20
  done
done
kc "kubectl -n hope-v2 scale deploy/hope-text --replicas=${TR0:-2} >/dev/null; kubectl -n hope-v2 rollout status deploy/hope-text --timeout=600s | tail -1" 660; log "hope-text replicas restored to ${TR0:-2}"
kc "kubectl -n hope-v2 scale deploy/hope-lmstudio --replicas=0 >/dev/null; echo ok" 60; log "hope-lmstudio replicas=0"
log "E18B-DONE"

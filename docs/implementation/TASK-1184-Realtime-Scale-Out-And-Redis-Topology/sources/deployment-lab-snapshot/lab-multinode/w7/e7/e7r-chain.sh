#!/bin/bash
# TASK-1184 E-7 GPU repeat on build 1756 (W8 D2 80fbdc93b: 2 s connect timeout, free connect retry, resizable cap):
# GPU node loss under real-ASR load, exactly as E-7's e7-gpu-vm (STT x1, 48 streams, 300 s, qm stop 624 at +90 s, qm start
# 60 s later), expecting 0 dropped utterances. No Redis key deletion (E1_CLEAN=0): waits for Redis < 200 MB. Afterwards: STT
# log counts for drops and D2's retry events, and the GPU node back (nvidia-smi, vLLM gpu0 Ready). Runs on pve-node1.
set -euo pipefail
K='export KUBECONFIG=/etc/rancher/k3s/k3s.yaml'; NAME=${1:-e7r-gpu-vm}
log() { echo "$(date -u +%T) $*"; }
rc() { echo "$K; kubectl -n hope-v2 exec hope-redis-0 -c redis -- sh -c 'valkey-cli -a \"\$REDIS_PASSWORD\" --no-auth-warning $1'" | /root/gx.sh 610 40 | grep -v '^\[exit'; }
echo "$K; kubectl -n hope-v2 patch hpa hope-stt --type merge -p '{\"spec\":{\"minReplicas\":1,\"maxReplicas\":1}}' >/dev/null; kubectl -n hope-v2 scale deploy/hope-stt --replicas=1 >/dev/null; kubectl -n hope-v2 rollout status deploy/hope-stt --timeout=600s | tail -1; kubectl -n hope-v2 get deploy hope-vllm-asr-gpu0 hope-vllm-asr-gpu1 --no-headers" | /root/gx.sh 610 660 | grep -v '^\[exit'
rc 'config set latency-monitor-threshold 10' >/dev/null
for i in $(seq 1 60); do m=$(rc "info memory" | awk -F: '/^used_memory:/{print int($2/1048576)}'); [ "${m:-999}" -lt 200 ] && break; sleep 30; done; log "redis ${m} MB"
sleep 60   # STT settled; Cadence warm-up on first use is part of the run either way
T0=$(date +%s)
E1_CLEAN=0 MODE=vm VMID=624 DOWN_S=60 /root/e1-failover.sh $NAME 48 300 90 || log "WARN e1-failover exit $?"
D=/root/e1/$NAME
echo "$K; P=\$(kubectl -n hope-v2 get pod -l app=hope-stt -o go-template='{{range .items}}{{if not .metadata.deletionTimestamp}}{{.metadata.name}} {{end}}{{end}}'); P=\${P% }; kubectl -n hope-v2 logs \$P -c stt --since=$(( $(date +%s) - T0 + 30 ))s > /tmp/e7r.log; mkdir -p /root/w8-logs/$NAME; gzip -c /tmp/e7r.log > /root/w8-logs/$NAME/\$P.log.gz; for m in 'Background inference failed' ConnectTimeout ReadTimeout ConnectError stt.vllm.connect_retry stt.vllm.retry_budget_exhausted '\"message\":\"stt.vllm.retry\"' stt.stream.tail_wait_timeout 'Cadence-Fast punctuation unavailable' stt.streaming.punctuation.stood_down '\"level\":\"error\"' stt.vllm.read_timeout_retry; do echo \"  \$(grep -c \"\$m\" /tmp/e7r.log) \$m\"; done; grep stt.vllm.connect_retry /tmp/e7r.log | grep -o '\"retry\":[0-9]*' | sort | uniq -c | sed 's/^/  connect_retry /'; rm -f /tmp/e7r.log" | /root/gx.sh 610 180 | grep -v '^\[exit' | tee $D/stt-counts.txt
echo "nvidia-smi --query-gpu=name,driver_version,memory.used --format=csv,noheader" | /root/gx.sh 624 60 | grep -v '^\[exit' | sed 's/^/lab-gpu-1 nvidia-smi: /' | tee -a $D/events.log
echo "$K; kubectl -n hope-v2 get deploy hope-vllm-asr-gpu0 hope-vllm-asr-gpu1 --no-headers; kubectl get node lab-gpu-1 --no-headers" | /root/gx.sh 610 60 | grep -v '^\[exit' | tee -a $D/events.log
rc 'latency latest' > $D/latency-latest.txt || true
log "E7R-DONE"

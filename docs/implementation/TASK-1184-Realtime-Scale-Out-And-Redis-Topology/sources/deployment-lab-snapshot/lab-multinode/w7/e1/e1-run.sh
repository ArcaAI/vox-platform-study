#!/bin/bash
# TASK-1184 W7 E-1 (AC-11): per-hop latency at N real-ASR streams through the vLLM pool (one instance per GPU node).
# Engine: lab row `lab-whisper-large-v3-turbo-vllm` (public base, OD-W7-16a) via agent `lab-realtime-transcription-vllm`
# (English decoding), hope-stt x1 on its REAL engine (no STT_SYNTHETIC_ASR), LM Studio at 0. Audio: TTS-made speech
# (w7/make-speech-audio.py) in lab-load /opt/loadgen/speech. One gateway pod (HPA pinned), single writer.
# Runs on pve-node1. usage: e1-run.sh <run> <n> [duration-s=180] [stagger-ms=450]
# Output: /root/e1/<run>/{events.log,driver.txt,report.json,prom.txt,cpu.txt,etcd.txt,local-lvm.txt,resources/}
set -euo pipefail
R=$1; NS=$2; DUR=${3:-180}; ST=${4:-450}
D=/root/e1/$R; rm -rf $D; mkdir -p $D; ev() { echo "$(date -u +%s) $*" | tee -a $D/events.log; }
K='export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; N=hope-v2'
ev "run=$R n=$NS duration=$DUR stagger=$ST agent=lab-realtime-transcription-vllm"
# E1_CLEAN=0: no Redis key deletion (owner rule 2026-11-22: deleting stored data, lab test state included, needs the
# owner's per-item word). The caller waits for Redis < 200 MB instead; W2g expires a finished session's audio in ~2 min.
if [ "${E1_CLEAN:-0}" = 1 ]; then /root/gx.sh 610 300 < /root/e4clean.sh | tr '\n' ' ' | sed 's/^/clean: /' | tee -a $D/events.log; echo; else ev "clean: skipped (E1_CLEAN=0)"; fi
echo "$K; kubectl -n \$N patch hpa hope-api --type merge -p '{\"spec\":{\"minReplicas\":1,\"maxReplicas\":1}}' >/dev/null && echo hpa-pinned-1
kubectl -n \$N get deploy hope-stt hope-lmstudio hope-vllm-asr-gpu0 hope-vllm-asr-gpu1 --no-headers | awk '{print \$1, \$2}' | tr '\n' ' '; echo
kubectl -n \$N get deploy hope-stt -o jsonpath='{.spec.template.spec.containers[0].env[*].name}' | tr ' ' '\n' | grep -c STT_SYNTHETIC_ASR | sed 's/^/synthetic-env-count /' || true" | /root/gx.sh 610 120 | tee -a $D/events.log
/root/quiet.sh | tee -a $D/events.log
ev "load-start"
( while true; do echo "$K; echo \$(date -u +%s) \$(kubectl -n \$N top pod --no-headers 2>/dev/null | grep -E '^(hope-api-|hope-stt-|hope-vllm-asr|hope-redis-0)' | awk '{printf \"%s=%s \", \$1, \$2}')" | /root/gx.sh 610 30 2>/dev/null | grep -v '^\[exit' >> $D/cpu.txt; sleep 15; done ) & CPUPID=$!
echo "cd /opt/loadgen; set -a; . /root/lab-secrets/loadgen.env; set +a; export HOPE_API_URL=http://api.hope.invalid HOPE_STT_AGENT_SLUG=lab-realtime-transcription-vllm; rm -rf results/e1-$R; timeout 1500 /opt/node/bin/node stt-concurrency.mjs --audio-dir speech --n $NS --duration-s $DUR --stagger-ms $ST --cooldown-s 0 --out /opt/loadgen/results/e1-$R 2>&1 | tail -n 8" | /root/gx.sh 630 1600 > $D/driver.txt 2>&1
ev "load-end"; kill $CPUPID 2>/dev/null || true
echo "cat /opt/loadgen/results/e1-$R/report.json" | /root/gx.sh 630 60 > $D/report.json 2>/dev/null
T0=$(awk '/load-start/{print $1}' $D/events.log | tail -n 1); T1=$(awk '/load-end/{print $1}' $D/events.log | tail -n 1); W=$(( T1 - T0 ))s
G='job="kubernetes-pods",service="hope-api"'; V='service=~"hope-vllm-asr-gpu.*"'
hq() { echo "'histogram_quantile($1, sum by (le${3:-}) (rate($2[$W])))'"; }
echo "python3 /root/hope-prom.py --at $T1 \
 $(hq 0.5 "stt_gateway_audio_xadd_seconds_bucket{$G}") $(hq 0.95 "stt_gateway_audio_xadd_seconds_bucket{$G}") \
 $(hq 0.5 stt_streaming_stream_clock_lag_seconds_bucket) $(hq 0.95 stt_streaming_stream_clock_lag_seconds_bucket) \
 $(hq 0.5 stt_streaming_inference_latency_seconds_bucket) $(hq 0.95 stt_streaming_inference_latency_seconds_bucket) \
 $(hq 0.5 "vllm:e2e_request_latency_seconds_bucket{$V}" ', service') $(hq 0.95 "vllm:e2e_request_latency_seconds_bucket{$V}" ', service') \
 $(hq 0.5 "stt_gateway_relay_lag_seconds_bucket{$G}") $(hq 0.95 "stt_gateway_relay_lag_seconds_bucket{$G}") \
 $(hq 0.5 "stt_gateway_commit_latency_seconds_bucket{$G}") $(hq 0.95 "stt_gateway_commit_latency_seconds_bucket{$G}") \
 'sum by (service) (increase(vllm:e2e_request_latency_seconds_count{$V}[$W]))' \
 'max by (service) (max_over_time(vllm:num_requests_running{$V}[$W]))' \
 'max by (service) (max_over_time(vllm:num_requests_waiting{$V}[$W]))' \
 'max by (service) (max_over_time(vllm:kv_cache_usage_perc{$V}[$W]))' \
 'sum by (service) (rate(vllm:generation_tokens_total{$V}[$W]))' \
 'sum by (service) (increase(vllm:admission_rejections_total{$V}[$W]))' \
 'sum(increase(stt_streaming_inference_queue_dropped_total[$W]))' \
 'sum(increase(stt_gateway_audio_ingest_dropped_total{$G}[$W]))' \
 'max_over_time(hope_gateway_sessions_active{$G,state=\"live\"}[$W])'" | /root/gx.sh 610 180 > $D/prom.txt 2>&1
echo "$K; kubectl -n \$N logs deploy/hope-stt -c stt --since=$(( T1 - T0 + 120 ))s 2>/dev/null | grep -c 'stt.vllm.truncation_suspected' | sed 's/^/truncation_suspected /'" | /root/gx.sh 610 120 >> $D/events.log 2>&1
(echo "Q_END=$T1 Q_WIN=$(( (T1-T0)/60 + 1 ))m"; cat /root/etcd-control.sh) | /root/gx.sh 611 60 > $D/etcd.txt 2>/dev/null
pvesm status | grep local-lvm > $D/local-lvm.txt
/root/resources-export.sh $D/resources $T0 $T1 | tee -a $D/events.log   # OD-W7-17, after the window
ev "done window=$W"

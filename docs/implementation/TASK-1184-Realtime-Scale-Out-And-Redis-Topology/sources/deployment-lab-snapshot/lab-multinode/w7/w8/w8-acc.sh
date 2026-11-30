#!/bin/bash
# TASK-1184 W8 acceptance on Profile S (orchestrator 2026-11-22), real engine, N=100, audio <= 300 s per session (#70).
#   A1  STT x1, no failure (control)        A3  STT x3, no failure (spread, one consumer per session, finals)
#   K3  STT x3, the busiest STT pod force-killed at +45 s (0 acked lost, sessions resume on the survivors)
#   R3  STT x3, the busiest STT pod deleted gracefully at +45 s (sessions recovered, not abandoned: #71)
# Each: probe e4-probe-w2d.mjs --log-finals, sampler, STT log counts, Redis memory + STT claim counts at start.
# Valkey is 512 MB noeviction (pod limit 768Mi): with trimming OFF (needed by the verifier) 100 x 200 s of audio is
# ~640 MB and Redis fills (first A1, 2026-11-22). So A1/A3 run trimming ON, 200 s (no verifier needed: spread,
# consumers, finals); K3/R3 run trimming OFF, 100 s (~330 MB), kill at +45 s, for the 0-acked-lost verifier.
# Runs on pve-node1. usage: w8-acc.sh [runs...]   (default: A1 A3 K3 R3)
set -euo pipefail
RUNS=${*:-A1 A3 K3 R3}; K='export KUBECONFIG=/etc/rancher/k3s/k3s.yaml'; N=100; HOLD=240
log() { echo "$(date -u +%T) $*"; }
sttws() {
  echo "$K; kubectl -n hope-v2 top pod -l app=hope-stt --containers --no-headers 2>/dev/null | awk '\$2==\"stt\"{print \$1, \$3, \$4}'" | /root/gx.sh 610 30 | grep -v '^\[exit' | sed "s/^/$1 stt-ws: /" | tee -a /root/e4/$NAME/stt-memory.txt
}
trim() { echo "$K; kubectl -n hope-v2 exec hope-postgres-0 -c postgres -- psql -U postgres -d hope -XAt -c \"update core.\\\"GlobalSetting\\\" set value='$1', \\\"updatedAt\\\"=now() where key='stt.streaming.audioTrimIntervalS' and \\\"tenantId\\\"='00000000-0000-0000-0000-000000000000' returning key, value\"" | /root/gx.sh 610 30 | grep audioTrim; }
scale() { local R=$1
  echo "$K; kubectl -n hope-v2 patch hpa hope-stt --type merge -p '{\"spec\":{\"minReplicas\":$R,\"maxReplicas\":$R}}' >/dev/null 2>&1; kubectl -n hope-v2 scale deploy/hope-stt --replicas=$R >/dev/null; kubectl -n hope-v2 rollout restart deploy/hope-stt >/dev/null; kubectl -n hope-v2 rollout status deploy/hope-stt --timeout=600s | tail -1" | /root/gx.sh 610 660
  for i in $(seq 1 60); do a=$(echo "$K; kubectl -n hope-v2 exec hope-redis-0 -c redis -- sh -c 'valkey-cli -a \"\$REDIS_PASSWORD\" --no-auth-warning hkeys \"{stt:admission}:addrs\" | while read w; do [ \"\$(valkey-cli -a \"\$REDIS_PASSWORD\" --no-auth-warning exists stt:worker:\$w)\" = 1 ] && echo \$w; done | wc -l'" | /root/gx.sh 610 20 | head -1)
    p=$(echo "$K; kubectl -n hope-v2 get pod -l app=hope-stt --no-headers | grep -c ' 2/2 *Running'" | /root/gx.sh 610 20 | head -1); [ "$a" = "$R" ] && [ "$p" = "$R" ] && { log "stt x$R ready, addrs=$a"; return 0; }; sleep 10; done
  log "WARN stt x$R not settled: live-addrs=$a ready-pods=$p"; }   # live = addrs entry with a live stt:worker key (caveat #78: a hard-killed pod's entry never leaves)
sttlogs() { echo "$K; mkdir -p /root/w8-logs/$2; for p in \$(kubectl -n hope-v2 get pod -l app=hope-api -o name); do kubectl -n hope-v2 logs \$p --since=$1s 2>/dev/null | gzip > /root/w8-logs/$2/\${p#pod/}.log.gz; done; for p in \$(kubectl -n hope-v2 get pod -l app=hope-stt -o name); do echo \"== \$p\"; kubectl -n hope-v2 logs \$p -c stt --since=$1s 2>/dev/null > /tmp/w8.log; gzip -c /tmp/w8.log > /root/w8-logs/$2/\${p#pod/}.log.gz; for m in stt.stream.session_claimed 'Session recovered' 'Failed to recover session' STT_SESSION_UNRECOVERABLE 'Background inference failed' 'Session takeover' 'lease' '\"level\":\"error\"'; do echo \"  \$(grep -c \"\$m\" /tmp/w8.log) \$m\"; done; done" | /root/gx.sh 610 180 | grep -v '^\[exit'; }
log "W8 acceptance runs: $RUNS"
for run in $RUNS; do
  case $run in A1) R=1; KT=redis; M=graceful; KILLS=0; TR=30; DUR=200;; A3) R=3; KT=redis; M=graceful; KILLS=0; TR=30; DUR=200;;
               K3) R=3; KT=stt; M=force; KILLS=1; TR=0; DUR=100;; R3) R=3; KT=stt; M=graceful; KILLS=1; TR=0; DUR=100;; *) log "unknown run $run"; continue;; esac
  NAME=w8-$(echo $run | tr A-Z a-z); log "=== $NAME (stt x$R, target=$KT mode=$M kills=$KILLS)"
  trim $TR; scale $R; /root/quiet.sh
  for i in $(seq 1 90); do m=$(echo "$K; kubectl -n hope-v2 exec hope-redis-0 -c redis -- sh -c 'valkey-cli -a \"\$REDIS_PASSWORD\" --no-auth-warning info memory' | awk -F: '/^used_memory:/{print int(\$2/1048576)}'" | /root/gx.sh 610 30 | head -1); [ "${m:-999}" -lt 200 ] && break; [ $i = 1 ] && log "waiting for Redis < 200 MB (now ${m} MB; finished sessions' streams expire within 1 h, caveat #75)"; sleep 60; done; log "redis used ${m} MB"
  echo "$K; kubectl -n hope-v2 exec hope-redis-0 -c redis -- sh -c 'valkey-cli -a \"\$REDIS_PASSWORD\" --no-auth-warning info memory | grep ^used_memory_human'; for p in \$(kubectl -n hope-v2 get pod -l app=hope-stt -o name); do echo \"\$p claimed=\$(kubectl -n hope-v2 logs \$p -c stt | grep -c session_claimed)\"; done" | /root/gx.sh 610 60 | grep -v '^\[exit' | sed "s/^/start: /"
  mkdir -p /root/e4/$NAME; /root/gx.sh 610 120 < /root/w8-setup.sh | grep -v '^\[exit' > /root/e4/$NAME/setup.txt || true
  ( echo "## scripts (sha256)"; sha256sum /root/w8-acc.sh /root/e4-run.sh /root/w8-setup.sh /root/quiet.sh | sed 's#/root/##'; echo "w8-sampler.sh (lab-srv-2): $(echo 'sha256sum /root/w8-sampler.sh' | /root/gx.sh 611 20 | head -1 | cut -c1-64)"; echo "## run: N=$N audio_s=$DUR hold_s=$HOLD trim_s=$TR stt=x$R target=$KT mode=$M kills=$KILLS first_kill_s=45"; echo "## host: $(pvesm status | awk '$1=="local-lvm"{print "local-lvm", $7}')" ) >> /root/e4/$NAME/setup.txt
  sttws before; /root/gx.sh 610 60 < /root/w8-idle.sh | grep -v '^\[exit' > /root/e4/$NAME/idle-baseline.txt || true   # caveat #77 baseline, before the window
  echo "systemctl reset-failed w8samp >/dev/null 2>&1; systemd-run --quiet --collect --unit=w8samp /root/w8-sampler.sh /root/w8-sampler-$NAME.log $(( DUR + HOLD + 240 ))" | /root/gx.sh 611 30 >/dev/null
  errs() { echo "$K; kubectl -n hope-v2 exec hope-redis-0 -c redis -- sh -c 'valkey-cli -a \"\$REDIS_PASSWORD\" --no-auth-warning info all | grep -E \"^(errorstat_|cmdstat_.*failed_calls=[1-9]|cmdstat_.*rejected_calls=[1-9])\" | sed -E \"s/usec=[^,]*,usec_per_call=[^,]*,//\"'" | /root/gx.sh 610 30 | grep -v '^\[exit' | sed "s/^/$1 /" >> /root/e4/$NAME/redis-errors.txt; }   # ERR grows ~20/s under load (evalsha/eval failed_calls), 0 idle
  errs before
  T0=$(date +%s)
  KILL_TARGET=$KT AGENT=lab-realtime-transcription-vllm AUDIO=speech/speech-0.wav PROBE=e4-probe-w2d.mjs PROBE_ARGS="--log-finals" HOLD=$HOLD \
    /root/e4-run.sh $NAME $M $N $DUR $KILLS 45 120 || log "WARN e4-run exit $?"
  echo "systemctl stop w8samp >/dev/null 2>&1; true" | /root/gx.sh 611 30 >/dev/null
  errs after
  echo "cat /root/w8-sampler-$NAME.log" | /root/gx.sh 611 120 | grep -v '^\[exit' > /root/e4/$NAME/sampler.log || true
  sttws after; sleep 120; sttws after+120s
  sttlogs $(( $(date +%s) - T0 + 60 )) $NAME > /root/e4/$NAME/stt-logcounts.txt || true   # full STT + gateway logs stay in lab-srv-1:/root/w8-logs/$NAME/
  P0=$(awk '/probe-started/{print int($1)}' /root/e4/$NAME/events.log | tail -1); P1=$(awk '/verify-start/{print int($1)}' /root/e4/$NAME/events.log | tail -1); PW=$(( ${P1:-0} - ${P0:-0} ))
  if [ "$PW" -gt 0 ]; then G='job="kubernetes-pods",service="hope-api"'; V='service=~"hope-vllm-asr-gpu.*"'; Q=""
    for m in "stt_gateway_audio_xadd_seconds_bucket{$G}" "stt_streaming_stream_clock_lag_seconds_bucket" "stt_streaming_inference_latency_seconds_bucket" "stt_gateway_relay_lag_seconds_bucket{$G}" "stt_gateway_commit_latency_seconds_bucket{$G}"; do for q in 0.5 0.95 0.99; do Q="$Q 'histogram_quantile($q, sum by (le) (rate($m[${PW}s])))'"; done; done
    for q in 0.5 0.95 0.99; do Q="$Q 'histogram_quantile($q, sum by (le, service) (rate(vllm:e2e_request_latency_seconds_bucket{$V}[${PW}s])))'"; done
    Q="$Q 'sum by (service) (increase(vllm:e2e_request_latency_seconds_count{$V}[${PW}s]))' 'max by (pod) (max_over_time(stt_streaming_sessions_active[${PW}s]))' 'sum by (pod) (increase(stt_admission_fleet_skipped_total[${PW}s]))' 'max_over_time(redis_memory_used_bytes[${PW}s])' 'sum(increase(redis_errorstat_total{errorstat=\"OOM\"}[${PW}s]))' 'sum(increase(stt_gateway_audio_ingest_dropped_total{$G}[${PW}s]))' 'max_over_time(hope_gateway_sessions_active{$G,state=\"live\"}[${PW}s])'"
    echo "python3 /root/hope-prom.py --at $P1 $Q" | /root/gx.sh 610 240 > /root/e4/$NAME/prom.txt 2>&1 || true; fi
  grep -h TOTAL /root/e4/$NAME/verify.err 2>/dev/null | tail -1 | sed "s/^/$NAME verify: /" || true
  # caveat #76 / W2g: a finished session's AUDIO stream must expire in <= ~170 s (the result stream keeps 1 h)
  echo "$K; kubectl -n hope-v2 exec hope-redis-0 -c redis -- sh -c 'A=\"valkey-cli -a \$REDIS_PASSWORD --no-auth-warning\"; n=0; mx=0; for k in \$(\$A --scan --count 5000 --pattern \"stt:{*}:audio\"); do t=\$(\$A pttl \$k); n=\$((n+1)); [ \$t -gt \$mx ] && mx=\$t; done; echo \"audio streams \$n max_pttl_ms \$mx\"'" | /root/gx.sh 610 120 | grep audio | sed "s/^/$NAME after-run: /" | tee -a /root/e4/$NAME/events.log || true
  sleep 30
done
trim 30; scale 1; log "W8-ACC-DONE"

#!/bin/bash
# TASK-1184 E-5 on Profile S (orchestrator 2026-11-22): rolling gateway deploy under live real-ASR sessions.
# `kubectl rollout restart deploy/hope-api` with the base strategy (maxSurge 1 / maxUnavailable 0, HPA as deployed) at
# +90 s, at N = 20 then 50 (180 s audio, hold 240 s). Acceptance: 0 sessions and 0 acked frames lost, finals exactly once,
# 1012 closes resumed, rollout time recorded. Probe e4-probe-e1.mjs (vox-node @ dev-2.3 435e11026: seq dedup + ack-stall).
# Trimming OFF for the verifier, gated on STT's applied line (#83); restored after. No Redis key deletion (< 200 MB gate).
# Runs on pve-node1. usage: e5-chain.sh [N...]  (default: 20 50)
set -euo pipefail
NS=${*:-20 50}; K='export KUBECONFIG=/etc/rancher/k3s/k3s.yaml'; DUR=${DUR:-180}; HOLD=${HOLD:-240}; PR=${PROBE:-e4-probe-e1.mjs}
log() { echo "$(date -u +%T) $*" | tee -a /root/e5-changes.log; }
kc() { echo "$K; $1" | /root/gx.sh 610 ${2:-120} | grep -v '^\[exit'; }
rc() { kc "kubectl -n hope-v2 exec hope-redis-0 -c redis -- sh -c 'valkey-cli -a \"\$REDIS_PASSWORD\" --no-auth-warning $1'" 40; }
eval "$(sed -n '/^trim() {/,/^  if \[ "\$T" != 30 \]/p' /root/e18-chain.sh)"   # the gated trim() of e18-chain.sh (ends '...; fi; }')
log "E-5 runs: N=$NS DUR=$DUR HOLD=$HOLD probe=$PR"
kc "kubectl -n hope-v2 get deploy hope-api -o jsonpath='replicas={.spec.replicas} strategy={.spec.strategy}'; echo; kubectl -n hope-v2 get hpa hope-api hope-stt --no-headers" 30 | tee -a /root/e5-changes.log
trim 0
for n in $NS; do
  NAME=e5-n$n; D=/root/e4/$NAME; mkdir -p $D; log "=== $NAME"
  /root/quiet.sh
  for i in $(seq 1 90); do m=$(rc "info memory" | awk -F: '/^used_memory:/{print int($2/1048576)}'); [ "${m:-999}" -lt 200 ] && break; sleep 60; done; log "redis used ${m} MB"
  rc 'config set latency-monitor-threshold 10' >/dev/null
  /root/gx.sh 610 120 < /root/w8-setup.sh | grep -v '^\[exit' > $D/setup.txt || true
  ( echo "## scripts (sha256)"; sha256sum /root/e5-chain.sh /root/e4-run.sh /root/quiet.sh | sed 's#/root/##'; echo "## probe: $(echo "sha256sum /opt/loadgen/$PR" | /root/gx.sh 630 20 | head -1)"; echo "## run: N=$n audio_s=$DUR hold_s=$HOLD trim_s=0 target=rollout hope-api first_s=90"; echo "## host: $(pvesm status | awk '$1=="local-lvm"{print "local-lvm", $7}')" ) >> $D/setup.txt
  echo "systemctl reset-failed e18watch w8samp >/dev/null 2>&1; rm -f /root/e18-watch-$NAME.txt; systemd-run --quiet --collect --unit=e18watch /root/e18-watch.sh /root/e18-watch-$NAME.txt $(( DUR + HOLD + 420 )); systemd-run --quiet --collect --unit=w8samp /root/w8-sampler.sh /root/w8-sampler-$NAME.log $(( DUR + HOLD + 240 ))" | /root/gx.sh 611 30 >/dev/null
  ( while :; do echo "$(date +%s) $(rc 'info memory' | awk -F: '/^used_memory:/{printf "%d", $2/1048576}')"; sleep 5; done ) > $D/redis-mem.txt 2>/dev/null & MP=$!
  T0=$(date +%s)
  KILL_TARGET=rollout ROLLOUT_DEPLOY=hope-api AGENT=lab-realtime-transcription-vllm AUDIO=speech/speech-0.wav PROBE=$PR PROBE_ARGS="--log-finals" HOLD=$HOLD \
    /root/e4-run.sh $NAME force $n $DUR 1 90 120 || log "WARN e4-run exit $?"
  T1=$(date +%s); kill $MP 2>/dev/null || true
  log "$NAME valkey used_memory peak $(awk '$2!=""{if($2>m)m=$2} END{print m}' $D/redis-mem.txt) MB"
  echo "systemctl stop e18watch w8samp >/dev/null 2>&1; cat /root/e18-watch-$NAME.txt" | /root/gx.sh 611 60 | grep -v '^\[exit' > $D/watch.txt || true
  echo "cat /root/w8-sampler-$NAME.log" | /root/gx.sh 611 120 | grep -v '^\[exit' > $D/sampler.log || true
  rc "latency latest" > $D/latency-latest.txt || true
  kc "mkdir -p /root/w8-logs/$NAME; for p in \$(kubectl -n hope-v2 get pod -l app=hope-api -o name); do kubectl -n hope-v2 logs \$p --since=$(( T1 - T0 + 300 ))s 2>/dev/null | gzip > /root/w8-logs/$NAME/\${p#pod/}.log.gz; done; for p in \$(kubectl -n hope-v2 get pod -l app=hope-stt -o name); do kubectl -n hope-v2 logs \$p -c stt --since=$(( T1 - T0 + 300 ))s > /tmp/e5.log 2>/dev/null; gzip -c /tmp/e5.log > /root/w8-logs/$NAME/\${p#pod/}.log.gz; echo \"== \$p\"; for m in 'Background inference failed' stt.stream.session_claimed 'Session recovered' STT_SESSION_UNRECOVERABLE stt.stream.tail_wait_timeout '\"level\":\"error\"'; do echo \"  \$(grep -c \"\$m\" /tmp/e5.log) \$m\"; done; done; rm -f /tmp/e5.log" 300 > $D/stt-counts.txt || true
  python3 /root/e4-resume-report.py $D > $D/resume-report.md 2>&1 || true
  grep -h TOTAL $D/verify.err 2>/dev/null | tail -1 | sed "s/^/$NAME verify: /" || true
  grep -E 'rollout|kill-1' $D/events.log | sed "s/^/$NAME /"
  log "$NAME done"; sleep 30
done
trim 30
log "E5-DONE"

#!/bin/bash
# TASK-1184 final E-4 on the A7 image (build 1755): Redis kill with live sessions, old SDK (e4-probe.mjs, vox-node @
# 5138a9af8) vs W2d SDK (e4-probe-w2d.mjs, vox-node @ bdc8e55d7), 1 and 5 kills. Real engine, STT x1, trimming OFF for
# the verifier. Sizing (caveat #75: ~32 KB/s per untrimmed stream, 512 MB cap): N=30 x 300 s ~ 290 MB.
#   x1 : kill9 (valkey-server SIGKILL from the node, container restarts in place) at +60 s
#   x5 : force (pod delete, new pod) at +30 s then every 60 s: kill9 x5 runs into the crash-loop back-off (outages
#        26-92 s, caveat #57), so the 5-kill runs use force, which starts a fresh pod each time
# Each run: trim 0 + STT restart, quiet gate, Redis < 200 MB, setup.txt, idle baseline, Redis error snapshots, sampler,
# e4-run.sh, verify (AC-3: 0 acked lost), e4-resume-report.py (resume liveness per kill), audio PTTL after.
# Runs on pve-node1. usage: e4-final.sh [runs...]  (default: old-x1 w2d-x1 old-x5 w2d-x5)
set -euo pipefail
RUNS=${*:-old-x1 w2d-x1 old-x5 w2d-x5}; K='export KUBECONFIG=/etc/rancher/k3s/k3s.yaml'; N=30; DUR=300; HOLD=300
log() { echo "$(date -u +%T) $*"; }
rc() { echo "$K; kubectl -n hope-v2 exec hope-redis-0 -c redis -- sh -c 'valkey-cli -a \"\$REDIS_PASSWORD\" --no-auth-warning $1'" | /root/gx.sh 610 40 | grep -v '^\[exit'; }
# trim <s>: write the SYSTEM key, WAIT until the gateway serves it (its effective-config snapshot is cached: an STT that
# boots within that window gets the OLD value, and SessionManager keeps what it read at init, caveat #42/#83), restart
# STT, and require STT's own `stt.control_plane.applied ... audioTrimIntervalS` line (none needed for the default 30).
trim() { local T=$1 i v
  echo "$K; kubectl -n hope-v2 exec hope-postgres-0 -c postgres -- psql -U postgres -d hope -XAt -c \"update core.\\\"GlobalSetting\\\" set value='$T', \\\"updatedAt\\\"=now() where key='stt.streaming.audioTrimIntervalS' and \\\"tenantId\\\"='00000000-0000-0000-0000-000000000000' returning key, value\"" | /root/gx.sh 610 60 | grep -v '^\[exit'
  for i in $(seq 1 40); do
    v=$(echo "$K; P=\$(kubectl -n hope-v2 get pod -l app=hope-stt -o name | head -1); kubectl -n hope-v2 exec \$P -c stt -- python -c 'import asyncio; from stt.core.effective_config import get_effective_config_client as g; print(\"SERVED\", asyncio.run(g().get()).raw[\"settings\"][\"stt.streaming.audioTrimIntervalS\"][\"value\"])' 2>/dev/null | grep SERVED" | /root/gx.sh 610 60 | awk '/^SERVED/{print $2}')
    awk -v a="${v:-x}" -v b="$T" 'BEGIN{exit !(a+0==b+0 && a!="x")}' && break; sleep 15; done
  log "trim $T: gateway serves ${v:-?} after $(( (i-1)*15 )) s"
  echo "$K; kubectl -n hope-v2 rollout restart deploy/hope-stt >/dev/null; kubectl -n hope-v2 rollout status deploy/hope-stt --timeout=600s | tail -1; sleep 20; for p in \$(kubectl -n hope-v2 get pod -l app=hope-stt -o go-template=\"{{range .items}}{{if not .metadata.deletionTimestamp}}pod/{{.metadata.name}} {{end}}{{end}}\"); do echo \"\$p applied: \$(kubectl -n hope-v2 logs \$p -c stt | grep stt.control_plane.applied | grep -c audioTrimIntervalS)\"; done" | /root/gx.sh 610 700 | grep -v '^\[exit' | tee /tmp/trim-check.txt
  if [ "$T" != 30 ] && grep -q 'applied: 0' /tmp/trim-check.txt; then log "ERROR STT did not apply audioTrimIntervalS=$T"; exit 1; fi; }
log "E-4 final runs: $RUNS"
echo "$K; kubectl -n hope-v2 patch hpa hope-stt --type merge -p '{\"spec\":{\"minReplicas\":1,\"maxReplicas\":1}}' >/dev/null; kubectl -n hope-v2 scale deploy/hope-stt --replicas=1 >/dev/null" | /root/gx.sh 610 60 >/dev/null
trim 0
for run in $RUNS; do
  # old SDK = the unchanged e4-probe.mjs (no --log-finals in that build); W2d SDK logs finals (#53). SDK resume budget
  # left at its default (30 x 500 ms) in both: production clients use the default.
  case $run in old-x1) P=e4-probe.mjs; PA=""; M=kill9; KL=1; F=60; E=120;; w2d-x1) P=e4-probe-w2d.mjs; PA="--log-finals"; M=kill9; KL=1; F=60; E=120;;
               old-x5) P=e4-probe.mjs; PA=""; M=force; KL=5; F=30; E=60;; w2d-x5) P=e4-probe-w2d.mjs; PA="--log-finals"; M=force; KL=5; F=30; E=60;; *) log "unknown $run"; continue;; esac
  NAME=e4f-$run; D=/root/e4/$NAME; mkdir -p $D; log "=== $NAME probe=$P args=$PA mode=$M kills=$KL first=$F every=$E"
  /root/quiet.sh
  for i in $(seq 1 90); do m=$(rc "info memory" | awk -F: '/^used_memory:/{print int($2/1048576)}'); [ "${m:-999}" -lt 200 ] && break; [ $i = 1 ] && log "waiting for Redis < 200 MB (now ${m} MB)"; sleep 60; done; log "redis used ${m} MB"
  if [ "$M" = kill9 ]; then echo "$K; kubectl -n hope-v2 get pod hope-redis-0 -o jsonpath='{.status.containerStatuses[0].restartCount}'" | /root/gx.sh 610 20 | head -1 | sed 's/^/redis restartCount at start: /' | tee -a $D/events.log; fi
  /root/gx.sh 610 120 < /root/w8-setup.sh | grep -v '^\[exit' > $D/setup.txt || true
  ( echo "## scripts (sha256)"; sha256sum /root/e4-final.sh /root/e4-run.sh /root/w8-setup.sh /root/quiet.sh | sed 's#/root/##'; echo "## run: N=$N audio_s=$DUR hold_s=$HOLD trim_s=0 stt=x1 probe=$P args=$PA mode=$M kills=$KL first_s=$F every_s=$E"; echo "## host: $(pvesm status | awk '$1=="local-lvm"{print "local-lvm", $7}')"; echo "## valkey latency-monitor-threshold $(rc 'config get latency-monitor-threshold' | tail -1)" ) >> $D/setup.txt
  /root/gx.sh 610 60 < /root/w8-idle.sh | grep -v '^\[exit' > $D/idle-baseline.txt || true
  rc "info all" | grep -E '^(errorstat_|cmdstat_)' | sed -E 's/usec=[^,]*,usec_per_call=[^,]*,//' > $D/redis-before.txt || true
  echo "systemctl reset-failed w8samp >/dev/null 2>&1; systemd-run --quiet --collect --unit=w8samp /root/w8-sampler.sh /root/w8-sampler-$NAME.log $(( DUR + HOLD + 240 ))" | /root/gx.sh 611 30 >/dev/null
  AGENT=lab-realtime-transcription-vllm AUDIO=speech/speech-0.wav PROBE=$P PROBE_ARGS="$PA" HOLD=$HOLD /root/e4-run.sh $NAME $M $N $DUR $KL $F $E || log "WARN e4-run exit $?"
  echo "systemctl stop w8samp >/dev/null 2>&1; true" | /root/gx.sh 611 30 >/dev/null
  echo "cat /root/w8-sampler-$NAME.log" | /root/gx.sh 611 120 | grep -v '^\[exit' > $D/sampler.log || true
  rc "info all" | grep -E '^(errorstat_|cmdstat_)' | sed -E 's/usec=[^,]*,usec_per_call=[^,]*,//' > $D/redis-after.txt || true
  rc "latency latest" > $D/latency-latest.txt || true
  echo "$K; mkdir -p /root/w8-logs/$NAME; for p in \$(kubectl -n hope-v2 get pod -l app=hope-api -o name); do kubectl -n hope-v2 logs \$p --since=$(( DUR + HOLD + 300 ))s 2>/dev/null | gzip > /root/w8-logs/$NAME/\${p#pod/}.log.gz; done; for p in \$(kubectl -n hope-v2 get pod -l app=hope-stt -o name); do kubectl -n hope-v2 logs \$p -c stt --since=$(( DUR + HOLD + 300 ))s 2>/dev/null | gzip > /root/w8-logs/$NAME/\${p#pod/}.log.gz; done; echo saved" | /root/gx.sh 610 180 >/dev/null || true
  python3 /root/e4-resume-report.py $D > $D/resume-report.md 2>&1 || true
  grep -h TOTAL $D/verify.err 2>/dev/null | tail -1 | sed "s/^/$NAME verify: /" || true
  sed -n '1,40p' $D/resume-report.md | sed "s/^/$NAME resume: /"
  rc "--scan --count 5000 --pattern stt:{*}:audio" | head -400 > /tmp/e4f-keys || true
  echo "$NAME after-run: audio streams $(wc -l < /tmp/e4f-keys)"; rm -f /tmp/e4f-keys
  sleep 30
done
trim 30; log "E4F-DONE"

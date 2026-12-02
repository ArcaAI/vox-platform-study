#!/bin/bash
# TASK-1184 E-5 v3 n50 (2026-11-23): 5 rolling restarts of hope-api x2 under 50 live real-ASR sessions with PRODUCTION trim
# (stt.streaming.audioTrimIntervalS as deployed, 30 s; not touched), Valkey 512 MB noeviction unchanged. With trim on the server-side
# stream read-back (verify.py) cannot see trimmed entries, so the verdict is client-side (as E-19): per session framesSent ==
# maxAck and unackedAtEnd 0, finals with no utteranceIndex hole, nothing after finalize. Valkey used_memory sampled every 5 s.
# Runs on pve-node1. usage: e5v3-n50.sh   env N (50) DUR (660) HOLD (240)
set -euo pipefail
N=${N:-50}; DUR=${DUR:-660}; HOLD=${HOLD:-240}; PR=e4-probe-e9.mjs; NAME=e5v3-n$N; D=/root/e4/$NAME; mkdir -p $D
K='export KUBECONFIG=/etc/rancher/k3s/k3s.yaml'
log() { echo "$(date -u +%T) $*" | tee -a /root/e5v3-changes.log; }
kc() { echo "$K; $1" | /root/gx.sh 610 ${2:-120} | grep -v '^\[exit'; }
rc() { kc "kubectl -n hope-v2 exec hope-redis-0 -c redis -- sh -c 'valkey-cli -a \"\$REDIS_PASSWORD\" --no-auth-warning $1'" 40; }
LVM_ONLY=1 /root/quiet.sh
log "=== $NAME N=$N DUR=$DUR HOLD=$HOLD probe=$PR trim as deployed"
kc "kubectl -n hope-v2 exec hope-postgres-0 -c postgres -- psql -U postgres -d hope -XAt -c \"select key, value from core.\\\"GlobalSetting\\\" where key='stt.streaming.audioTrimIntervalS' and \\\"tenantId\\\"='00000000-0000-0000-0000-000000000000'\"" 60 | sed 's/^/trim setting: /' | tee -a /root/e5v3-changes.log
kc "kubectl -n hope-v2 patch hpa hope-api --type merge -p '{\"spec\":{\"minReplicas\":2,\"maxReplicas\":2}}' >/dev/null; kubectl -n hope-v2 scale deploy/hope-api --replicas=2 >/dev/null; kubectl -n hope-v2 rollout status deploy/hope-api --timeout=600s | tail -1; kubectl -n hope-v2 get pod -l 'app in (hope-api,hope-stt)' -o wide --no-headers | awk '{print \$1, \$7}'" 660 | tee -a /root/e5v3-changes.log
rc 'info memory' | grep -E '^(used_memory_human|maxmemory_human|maxmemory_policy):' | sed 's/^/valkey: /' | tee -a /root/e5v3-changes.log
( echo "## scripts (sha256)"; sha256sum /root/e5v3-n50.sh /root/e4-run.sh | sed 's#/root/##'; echo "## probe: $(echo "sha256sum /opt/loadgen/$PR" | /root/gx.sh 630 20 | head -1)"; echo "## run: N=$N audio_s=$DUR hold_s=$HOLD target=rollout hope-api x5"; echo "## host: $(pvesm status | awk '$1=="local-lvm"{print "local-lvm", $7}')" ) > $D/setup.txt
( while :; do echo "$(date +%s) $(rc 'info memory' | awk -F: '/^used_memory:/{printf "%d", $2/1048576}')"; sleep 5; done ) > $D/redis-mem.txt 2>/dev/null & MP=$!
KILL_TARGET=rollout ROLLOUT_DEPLOY=hope-api AGENT=lab-realtime-transcription-vllm AUDIO=speech/speech-0.wav PROBE=$PR PROBE_ARGS="--log-all" HOLD=$HOLD \
  /root/e4-run.sh $NAME force $N $DUR 5 90 120 || log "WARN e4-run exit $?"
kill $MP 2>/dev/null || true
log "$NAME valkey used_memory peak $(awk '$2!=""{if($2>m)m=$2} END{print m}' $D/redis-mem.txt) MB"
grep -h TOTAL $D/verify.err 2>/dev/null | tail -1 | sed "s/^/$NAME server verify (trim on, informational): /" | tee -a /root/e5v3-changes.log || true
grep -E 'rollout-done|kill-' $D/events.log | sed "s/^/$NAME /" | tee -a /root/e5v3-changes.log
kc "kubectl -n hope-v2 patch hpa hope-api --type merge -p '{\"spec\":{\"minReplicas\":1,\"maxReplicas\":1}}' >/dev/null; kubectl -n hope-v2 rollout status deploy/hope-api --timeout=600s | tail -1" 660 | tee -a /root/e5v3-changes.log
log "$NAME DONE"

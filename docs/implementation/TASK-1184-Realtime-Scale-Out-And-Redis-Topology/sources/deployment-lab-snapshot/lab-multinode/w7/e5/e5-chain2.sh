#!/bin/bash
# TASK-1184 E-5 v2 (orchestrator queue 2026-11-23, plan row E-5): rolling gateway deploy under live real-ASR sessions, five
# rollouts per run, plus the caveat #90 duplicate-POST check. Supersedes e5-chain.sh (one rollout per run, never run).
#  - gateway hope-api x2 for the whole chain (hpa 2/2; E-16 "N >= 2"), strategy as deployed (maxSurge 1 / maxUnavailable 0),
#    no node pinning; trim OFF (gated, as e18/e19) for the verifier, restored to 30 after.
#  - runs e5r-n20 and e5r-n50: N sessions x DUR (660 s) of speech-0.wav via probe e4-probe-e9.mjs --log-all, rollout restart
#    of hope-api at +90 s and every 120 s after (5 in all, e4-run.sh KILL_TARGET=rollout), hold HOLD (240 s).
#    During each run e5-posts.py (lab-srv-1) sends creating POSTs (2 workers, 0.5 s apart).
#  - run e5r-kill: N=20 x 300 s, KILL_TARGET=gateway (force-delete the gateway pod with the most live sessions) at +60, +140,
#    +220 s, with e5-posts.py at 8 workers and no pause, so POSTs are in flight at each kill.
#  - after each run: Traefik access log (JSON, RetryAttempts per POST, matched by client port), gateway logs, verify,
#    e19_an.py-style holes later (local), DB rows per slug (read-only).
# Runs on pve-node1. usage: e5-chain2.sh [runs...]  (default: n20 n50 kill)   env DUR HOLD TAG
set -euo pipefail
RUNS=${*:-n20 n50 kill}; DUR=${DUR:-660}; HOLD=${HOLD:-240}; PR=e4-probe-e9.mjs; TAG=${TAG:-}
K='export KUBECONFIG=/etc/rancher/k3s/k3s.yaml'
log() { echo "$(date -u +%T) $*" | tee -a /root/e5r-changes.log; }
kc() { echo "$K; $1" | /root/gx.sh 610 ${2:-120} | grep -v '^\[exit'; }
rc() { kc "kubectl -n hope-v2 exec hope-redis-0 -c redis -- sh -c 'valkey-cli -a \"\$REDIS_PASSWORD\" --no-auth-warning $1'" 40; }
eval "$(sed -n '/^trim() {/,/^  if \[ "\$T" != 30 \]/p' /root/e18-chain.sh)"
log "E-5 v2 runs: $RUNS DUR=$DUR HOLD=$HOLD probe=$PR"
kc "kubectl -n hope-v2 patch hpa hope-api --type merge -p '{\"spec\":{\"minReplicas\":2,\"maxReplicas\":2}}' >/dev/null; kubectl -n hope-v2 scale deploy/hope-api --replicas=2 >/dev/null; kubectl -n hope-v2 rollout status deploy/hope-api --timeout=600s | tail -1; kubectl -n hope-v2 get deploy hope-api -o jsonpath='replicas={.spec.replicas} strategy={.spec.strategy}'; echo; kubectl -n hope-v2 get pod -l 'app in (hope-api,hope-stt)' -o wide --no-headers | awk '{print \$1, \$7}'" 660 | tee -a /root/e5r-changes.log
trim 0
for run in $RUNS; do
  NAME=e5r-$run$TAG; D=/root/e4/$NAME; mkdir -p $D; log "=== $NAME"
  LVM_ONLY=1 /root/quiet.sh
  for i in $(seq 1 60); do m=$(rc "info memory" | awk -F: '/^used_memory:/{print int($2/1048576)}'); [ "${m:-999}" -lt 200 ] && break; sleep 30; done; log "redis used ${m} MB"
  case $run in
    n20) N=20; RD=$DUR; KT=rollout; KILLS=5; FIRST=90; EVERY=120; PW=2; PS=0.5;;
    n50) N=50; RD=$DUR; KT=rollout; KILLS=5; FIRST=90; EVERY=120; PW=2; PS=0.5;;
    kill) N=20; RD=300; KT=gateway; KILLS=3; FIRST=60; EVERY=80; PW=8; PS=0;;
    *) log "unknown run $run"; continue;;
  esac
  ( echo "## scripts (sha256)"; sha256sum /root/e5-chain2.sh /root/e4-run.sh | sed 's#/root/##'; echo "e5-posts.py: $(echo 'sha256sum /root/e5-posts.py' | /root/gx.sh 610 20 | grep -v exit)"; echo "## probe: $(echo "sha256sum /opt/loadgen/$PR" | /root/gx.sh 630 20 | head -1)"; echo "## run: N=$N audio_s=$RD hold_s=$HOLD target=$KT kills=$KILLS first=$FIRST every=$EVERY posts=${PW}w/${PS}s"; echo "## host: $(pvesm status | awk '$1=="local-lvm"{print "local-lvm", $7}')" ) > $D/setup.txt
  PSECS=$(( RD + HOLD + 60 ))
  echo "rm -f /tmp/e5-posts-stop /root/$NAME-posts.jsonl; systemctl reset-failed e5posts >/dev/null 2>&1; systemd-run --quiet --collect --unit=e5posts /bin/bash -c 'python3 /root/e5-posts.py /root/$NAME-posts.jsonl $run $PW $PSECS $PS > /root/$NAME-posts.log 2>&1'" | /root/gx.sh 610 30 >/dev/null
  T0=$(date +%s); log "$NAME posts started (${PW} workers)"
  KILL_TARGET=$KT ROLLOUT_DEPLOY=hope-api AGENT=lab-realtime-transcription-vllm AUDIO=speech/speech-0.wav PROBE=$PR PROBE_ARGS="--log-all" HOLD=$HOLD \
    /root/e4-run.sh $NAME force $N $RD $KILLS $FIRST $EVERY || log "WARN e4-run exit $?"
  echo "touch /tmp/e5-posts-stop; for i in \$(seq 1 60); do systemctl is-active -q e5posts || break; sleep 2; done; cat /root/$NAME-posts.log" | /root/gx.sh 610 150 | grep -v '^\[exit' | sed "s/^/$NAME /" | tee -a /root/e5r-changes.log
  T1=$(date +%s)
  echo "cat /root/$NAME-posts.jsonl" | /root/gx.sh 610 60 | grep -v '^\[exit' > $D/posts.jsonl
  kc "P=\$(kubectl -n kube-system get pod -l app.kubernetes.io/name=traefik -o name | head -1); kubectl -n kube-system logs \$P --since=$(( T1 - T0 + 120 ))s | grep '^{' | grep '\"RequestMethod\":\"POST\"'" 120 | gzip > $D/traefik-post-access.jsonl.gz || true
  kc "for p in \$(kubectl -n hope-v2 get pod -l app=hope-api -o name); do echo \"== \$p\"; kubectl -n hope-v2 logs \$p --since=$(( T1 - T0 + 120 ))s 2>/dev/null | grep -c consultation-context-schemas; done" 120 > $D/gateway-post-counts.txt || true
  SL=$(python3 -c "import json;print(','.join(\"'\"+json.loads(l)['slug']+\"'\" for l in open('$D/posts.jsonl') if l.strip()))")
  [ -n "$SL" ] && kc "kubectl -n hope-v2 exec -i hope-postgres-0 -c postgres -- psql -U postgres -d hope -XAt -F'|' <<'SQL'
select slug, count(*), min(\"createdAt\"), max(\"createdAt\") from core.\"ConsultationContextSchema\" where \"tenantId\"='50000000-0000-0000-0000-000000000001' and slug in ($SL) group by 1;
SQL" 180 > $D/rows-per-slug.txt 2>&1 || true
  grep -h TOTAL $D/verify.err 2>/dev/null | tail -1 | sed "s/^/$NAME verify: /" | tee -a /root/e5r-changes.log || true
  grep -E 'rollout-done|kill-|gateway-back' $D/events.log | sed "s/^/$NAME /" | tee -a /root/e5r-changes.log
  log "$NAME posts $(wc -l < $D/posts.jsonl), slugs with a row $(grep -c '|' $D/rows-per-slug.txt || true), slugs with >1 row $(awk -F'|' '$2>1' $D/rows-per-slug.txt | wc -l)"
  log "$NAME done"; sleep 30
done
trim 30
kc "kubectl -n hope-v2 patch hpa hope-api --type merge -p '{\"spec\":{\"minReplicas\":1,\"maxReplicas\":1}}' >/dev/null; kubectl -n hope-v2 rollout status deploy/hope-api --timeout=600s | tail -1" 660 | tee -a /root/e5r-changes.log
log "hpa hope-api back to 1/1"
log "E5R-DONE"

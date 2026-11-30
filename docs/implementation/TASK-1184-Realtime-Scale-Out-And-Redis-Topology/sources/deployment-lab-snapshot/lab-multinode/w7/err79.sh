#!/bin/bash
# TASK-1184 caveat #79 capture (orchestrator 2026-11-22): which Redis commands fail under load (errorstat_ERR +19-26/s
# in W8 A1/A3, 0 at idle). Build 1754, STT x1 as left by w8-acc.sh, N=20, 120 s, real engine, trimming as configured (30).
#   1. latency-monitor-threshold 10 on the lab Valkey (kept from now on)
#   2. INFO commandstats + errorstats before/after -> per-command failed/rejected deltas
#   3. hope-api LOG_LEVEL=debug for this window only (explicit env over the platform ConfigMap's info), then removed
#   4. gateway: "Session-state write failed" / ReplyError / user_script; STT: ResponseError / user_script
# Runs on pve-node1, never during another run. usage: err79.sh
set -euo pipefail
K='export KUBECONFIG=/etc/rancher/k3s/k3s.yaml'; NAME=w8-err79; D=/root/e4/$NAME; mkdir -p $D
log() { echo "$(date -u +%T) $*" | tee -a $D/err79.log; }
rc() { echo "$K; kubectl -n hope-v2 exec hope-redis-0 -c redis -- sh -c 'valkey-cli -a \"\$REDIS_PASSWORD\" --no-auth-warning $1'" | /root/gx.sh 610 30 | grep -v '^\[exit'; }
snap() { rc "info all" | grep -E '^(errorstat_|cmdstat_)' | sed -E 's/usec=[^,]*,usec_per_call=[^,]*,//' > $D/redis-$1.txt; }
api() { echo "$K; $1" | /root/gx.sh 610 400 | grep -v '^\[exit'; }
log "latency-monitor-threshold: $(rc 'config set latency-monitor-threshold 10') -> $(rc 'config get latency-monitor-threshold' | tail -1)"
api "kubectl -n hope-v2 set env deploy/hope-api -c api LOG_LEVEL=debug >/dev/null; kubectl -n hope-v2 rollout status deploy/hope-api --timeout=300s | tail -1" | tee -a $D/err79.log
sleep 20; snap idle0; sleep 30; snap idle1; log "idle 30 s window captured"
snap before; T0=$(date +%s); log "window start"
KILL_TARGET=redis AGENT=lab-realtime-transcription-vllm AUDIO=speech/speech-0.wav PROBE=e4-probe-w2d.mjs PROBE_ARGS="--log-finals" HOLD=60 \
  /root/e4-run.sh $NAME graceful 20 120 0 45 120 > $D/e4-run.out 2>&1 || log "WARN e4-run exit $?"
snap after; T1=$(date +%s); log "window end ($(( T1 - T0 )) s)"
rc "latency latest" > $D/latency-latest.txt || true; rc "--json slowlog get 128" > $D/slowlog.json || true
python3 - $D <<'P' | tee -a $D/err79.log
import sys,re
d=sys.argv[1]
def rd(n):
    o={}
    for l in open(f'{d}/redis-{n}.txt'):
        k,v=l.strip().split(':',1); o[k]=dict(x.split('=') for x in v.split(','))
    return o
def delta(a,b,lab):
    A,B=rd(a),rd(b); print(f'## {lab} deltas ({a} -> {b}), non-zero only')
    for k in sorted(B):
        for f in ('count','failed_calls','rejected_calls'):
            x=int(B[k].get(f,0))-int(A.get(k,{}).get(f,0))
            if x: print(f'  {k} {f} +{x}')
    for k in ('evalsha','eval','xadd','xack','xautoclaim','xreadgroup'):
        c='cmdstat_'+k; print(f'  {c} calls +{int(B.get(c,{}).get("calls",0))-int(A.get(c,{}).get("calls",0))}')
delta('idle0','idle1','idle 30 s'); delta('before','after','load window')
P
api "for p in \$(kubectl -n hope-v2 get pod -l app=hope-api -o name); do kubectl -n hope-v2 logs \$p -c api --since=$(( $(date +%s) - T0 + 30 ))s; done > /tmp/err79-api.log; for p in \$(kubectl -n hope-v2 get pod -l app=hope-stt -o name); do kubectl -n hope-v2 logs \$p -c stt --since=$(( $(date +%s) - T0 + 30 ))s; done > /tmp/err79-stt.log; wc -l /tmp/err79-api.log /tmp/err79-stt.log; echo '## gateway counts'; for m in 'Session-state write failed' ReplyError user_script 'ERR '; do echo \"  \$(grep -c \"\$m\" /tmp/err79-api.log) \$m\"; done; echo '## gateway distinct Session-state errors'; grep 'Session-state write failed' /tmp/err79-api.log | grep -o '\"error\":\"[^\"]*\"' | sed -E 's/[0-9a-f]{8}-[0-9a-f-]{27}/<id>/g; s/[0-9]{5,}/<n>/g' | sort | uniq -c | sort -rn | head -10; echo '## gateway ReplyError/user_script lines'; grep -E 'ReplyError|user_script' /tmp/err79-api.log | sed -E 's/[0-9a-f]{8}-[0-9a-f-]{27}/<id>/g' | cut -c1-400 | sort | uniq -c | sort -rn | head -5; echo '## STT counts'; for m in ResponseError user_script 'Error running script'; do echo \"  \$(grep -c \"\$m\" /tmp/err79-stt.log) \$m\"; done; grep -E 'ResponseError|user_script' /tmp/err79-stt.log | sed -E 's/[0-9a-f]{8}-[0-9a-f-]{27}/<id>/g' | cut -c1-400 | sort | uniq -c | sort -rn | head -5; mkdir -p /root/w8-logs/$NAME; gzip -c /tmp/err79-api.log > /root/w8-logs/$NAME/api.log.gz; gzip -c /tmp/err79-stt.log > /root/w8-logs/$NAME/stt.log.gz; rm -f /tmp/err79-api.log /tmp/err79-stt.log" | tee $D/logs-grep.txt
api "kubectl -n hope-v2 set env deploy/hope-api -c api LOG_LEVEL- >/dev/null; kubectl -n hope-v2 rollout status deploy/hope-api --timeout=300s | tail -1; kubectl -n hope-v2 set env deploy/hope-api -c api --list | grep -c '^LOG_LEVEL=' || true" | sed 's/^/restore: /' | tee -a $D/err79.log
log "ERR79-DONE"

#!/bin/bash
# TASK-1184 E-1b (orchestrator queue 2026-11-22): E-1 with STT x2 (W8 routing, build 1756), N = 64, 100, 130, 180 s each,
# 450 ms stagger, real engine via vLLM x2, one gateway pod. Same driver as E-1 (e1-run.sh), without Redis key deletion
# (E1_CLEAN=0): each run waits for Redis < 200 MB. Per run also: worker-hash spread + addrs every 5 s, STT log counts
# (punctuation fallback / stood_down / Cadence load, Redis errors), latency-monitor 10 ms re-applied. Runs on pve-node1.
# usage: e1b-chain.sh [N...]  (default 64 100 130)
set -euo pipefail
K='export KUBECONFIG=/etc/rancher/k3s/k3s.yaml'; NS="${*:-64 100 130}"
log() { echo "$(date -u +%T) $*"; }
rc() { echo "$K; kubectl -n hope-v2 exec hope-redis-0 -c redis -- sh -c 'valkey-cli -a \"\$REDIS_PASSWORD\" --no-auth-warning $1'" | /root/gx.sh 610 40 | grep -v '^\[exit'; }
log "E-1b: STT x2, N = $NS"
echo "$K; kubectl -n hope-v2 patch hpa hope-stt --type merge -p '{\"spec\":{\"minReplicas\":2,\"maxReplicas\":2}}' >/dev/null; kubectl -n hope-v2 scale deploy/hope-stt --replicas=2 >/dev/null; kubectl -n hope-v2 rollout status deploy/hope-stt --timeout=600s | tail -1" | /root/gx.sh 610 660 | grep -v '^\[exit'
for i in $(seq 1 60); do h=$(rc 'hlen "{stt:admission}:addrs"' | head -1); [ "$h" = 2 ] && break; sleep 10; done; log "addrs $h"
for N in $NS; do
  NAME=${PREFIX:-e1b}-n$N; D=/root/e1/$NAME
  rc 'config set latency-monitor-threshold 10' >/dev/null
  for i in $(seq 1 60); do m=$(rc "info memory" | awk -F: '/^used_memory:/{print int($2/1048576)}'); [ "${m:-999}" -lt 200 ] && break; sleep 30; done; log "=== $NAME (redis ${m} MB)"
  T0=$(date +%s)
  # spread + addrs every 5 s for the run (e1-run's 180 s + stagger + drain)
  echo "$K; kubectl -n hope-v2 exec hope-redis-0 -c redis -- sh -c 'A=\"valkey-cli -a \$REDIS_PASSWORD --no-auth-warning\"; for i in \$(seq 1 $(( (180 + N/2 + 120) / 5 ))); do t=\$(date +%s); h=\$(\$A hlen \"{stt:admission}:addrs\"); a=\"\"; for w in \$(\$A --scan --pattern \"stt:worker:*\"); do a=\"\$a \${w#stt:worker:stt-hope-stt-}=\$(\$A hget \$w active_sessions)\"; done; echo \"A \$t addrs=\$h\$a\"; sleep 5; done'" | /root/gx.sh 610 $(( 180 + N/2 + 240 )) | grep '^A ' > /tmp/$NAME-spread.txt &
  SP=$!
  E1_CLEAN=0 /root/e1-run.sh $NAME $N 180 450 || log "WARN e1-run exit $?"
  wait $SP || true; mkdir -p $D; mv /tmp/$NAME-spread.txt $D/addrs-spread.txt
  python3 - $D/addrs-spread.txt <<'P' | tee -a $D/events.log
import sys,re
rows=[]; ad=[]
for l in open(sys.argv[1]):
    p=l.split(); ad.append(int(p[2].split('=')[1])); rows.append({k:int(v or 0) for k,v in re.findall(r'(\S+)=(\d*)', ' '.join(p[3:]))})
rows=[r for r in rows if r]
if rows:
    peak=max(sum(r.values()) for r in rows); st=[r for r in rows if sum(r.values())>=0.9*peak]
    pods=sorted({k for r in st for k in r}); m={q:sum(r.get(q,0) for r in st)/len(st) for q in pods}; avg=sum(m.values())/len(m)
    print(f"spread: peak {peak}, " + ', '.join(f"{q[-5:]} {v:.1f} ({(v/avg-1)*100:+.0f} %)" for q,v in m.items()) + f"; addrs min {min(ad)} max {max(ad)} over {len(ad)} samples")
P
  echo "$K; for p in \$(kubectl -n hope-v2 get pod -l app=hope-stt -o go-template='{{range .items}}{{if not .metadata.deletionTimestamp}}{{.metadata.name}} {{end}}{{end}}'); do kubectl -n hope-v2 logs \$p -c stt --since=$(( $(date +%s) - T0 + 30 ))s > /tmp/e1b.log 2>/dev/null; mkdir -p /root/w8-logs/$NAME; gzip -c /tmp/e1b.log > /root/w8-logs/$NAME/\$p.log.gz; echo \"\$p punct_fallback_warn=\$(grep -c 'Cadence-Fast punctuation unavailable' /tmp/e1b.log) stood_down=\$(grep -c stt.streaming.punctuation.stood_down /tmp/e1b.log) cadence_load=\$(grep -c 'Loading Cadence-Fast' /tmp/e1b.log) no_model=\$(grep -c 'no model is available' /tmp/e1b.log) recovered=\$(grep -c 'Session recovered' /tmp/e1b.log) redis_errors=\$(grep -ciE 'ConnectionError|TimeoutError|redis.*(closed|reset|reconnect)' /tmp/e1b.log) level_error=\$(grep -c '\\\"level\\\":\\\"error\\\"' /tmp/e1b.log)\"; done; rm -f /tmp/e1b.log" | /root/gx.sh 610 180 | grep -v '^\[exit' | tee -a $D/events.log
  rc 'latency latest' > $D/latency-latest.txt || true
  sleep 30
done
log "E1B-DONE"

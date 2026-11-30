#!/bin/bash
# TASK-1184 A7 idle baseline (orchestrator 2026-11-22): with NO load, STT x1 then x3, sample Valkey every 10 s for
# 11 min (covers one 600 s full sweep pass): per-window HGETALL/s, SCAN/s, ops/s, net out, and {stt:admission}:addrs
# against live stt:worker keys (A8 prune). Expect HGETALL/SCAN ~0 apart from the 600 s pass (caveat #77 fix).
# Runs on pve-node1. usage: a7-idle.sh [replicas...]  (default: 1 3)
set -euo pipefail
K='export KUBECONFIG=/etc/rancher/k3s/k3s.yaml'; D=${IDLE_DIR:-/root/e4/a7-idle}; mkdir -p $D; SAMPLES=${SAMPLES:-66}
log() { echo "$(date -u +%T) $*" | tee -a $D/a7-idle.log; }
rc() { echo "$K; kubectl -n hope-v2 exec hope-redis-0 -c redis -- sh -c '$1'" | /root/gx.sh 610 40 | grep -v '^\[exit'; }
A='valkey-cli -a "$REDIS_PASSWORD" --no-auth-warning'
addrs() { rc "$A hkeys \"{stt:admission}:addrs\" | while read w; do echo \"\$w live=\$($A exists stt:worker:\$w)\"; done" | sed "s/^/$1 addrs: /" | tee -a $D/a7-idle.log; }
for R in ${*:-1 3}; do
  log "=== stt x$R"
  echo "$K; kubectl -n hope-v2 patch hpa hope-stt --type merge -p '{\"spec\":{\"minReplicas\":$R,\"maxReplicas\":$R}}' >/dev/null; kubectl -n hope-v2 scale deploy/hope-stt --replicas=$R >/dev/null; kubectl -n hope-v2 rollout restart deploy/hope-stt >/dev/null; kubectl -n hope-v2 rollout status deploy/hope-stt --timeout=600s | tail -1" | /root/gx.sh 610 660 | grep -v '^\[exit' | tee -a $D/a7-idle.log
  sleep 60; addrs "x$R start"
  echo "$K; kubectl -n hope-v2 exec hope-redis-0 -c redis -- sh -c 'A=\"valkey-cli -a \$REDIS_PASSWORD --no-auth-warning\"; for i in \$(seq 1 $SAMPLES); do t=\$(date +%s); \$A info all | grep -E \"^(cmdstat_hgetall|cmdstat_scan|cmdstat_evalsha|cmdstat_eval|cmdstat_xreadgroup|total_commands_processed|total_net_output_bytes|connected_clients|blocked_clients|errorstat_ERR):\" | sed -E \"s/^/\$t /; s/usec=.*//\"; sleep 10; done'" | /root/gx.sh 610 $(( SAMPLES * 12 + 60 )) | grep -v '^\[exit' > $D/x$R-samples.txt || true
  python3 - $D/x$R-samples.txt $R <<'P' | tee -a $D/a7-idle.log
import sys,collections,statistics as st
S=collections.defaultdict(dict)
for l in open(sys.argv[1]):
    t,kv=l.split(' ',1); k,v=kv.strip().split(':',1); v=v.rstrip(',')
    S[int(t)][k]=int(v.split('calls=')[1].split(',')[0]) if 'calls=' in v else int(v.split('=')[-1]) if '=' in v else int(v)
ts=sorted(S); W=[]
for a,b in zip(ts,ts[1:]):
    dt=b-a; f=lambda k: (S[b].get(k,0)-S[a].get(k,0))/dt
    W.append((a,f('cmdstat_hgetall'),f('cmdstat_scan'),f('total_commands_processed'),f('total_net_output_bytes')/1024,f('errorstat_ERR'),S[b].get('connected_clients'),S[b].get('blocked_clients')))
def q(i): xs=sorted(w[i] for w in W); return f"median {st.median(xs):.1f} p95 {xs[int(.95*(len(xs)-1))]:.1f} max {xs[-1]:.1f}"
print(f"x{sys.argv[2]}: {len(W)} windows over {ts[-1]-ts[0]} s")
for i,n in ((1,'HGETALL/s'),(2,'SCAN/s'),(3,'ops/s'),(4,'net out KB/s'),(5,'ERR/s')): print(f"  {n}: {q(i)}")
hot=[w for w in W if w[1]>5]; print(f"  windows with HGETALL > 5/s: {len(hot)}", ' '.join(f"{w[0]}:{w[1]:.0f}" for w in hot[:12]))
print(f"  clients {W[-1][6]} blocked {W[-1][7]}")
P
  addrs "x$R end"
  rc "$A --scan --count 5000 --pattern \"stt:{*}:session\" | wc -l" | sed "s/^/x$R retained session hashes: /" | tee -a $D/a7-idle.log
done
log "A7-IDLE-DONE"

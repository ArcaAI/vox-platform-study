#!/bin/bash
# TASK-1184 first load run on the A7 image (build 1755, orchestrator 2026-11-22): N=20, 120 s, real engine, STT as
# deployed, with err79-wire.sh for 60 s from +30 s on the node hosting hope-redis-0 (caveat #79), Valkey errorstats /
# per-command failed+rejected deltas, and the -ERR client IPs mapped to pods. Runs on pve-node1. usage: a7-first.sh [vmid=621]
set -euo pipefail
K='export KUBECONFIG=/etc/rancher/k3s/k3s.yaml'; NAME=a7-first; D=/root/e4/$NAME; mkdir -p $D; RV=${1:-621}
log() { echo "$(date -u +%T) $*" | tee -a $D/a7-first.log; }
snap() { echo "$K; kubectl -n hope-v2 exec hope-redis-0 -c redis -- sh -c 'valkey-cli -a \"\$REDIS_PASSWORD\" --no-auth-warning info all'" | /root/gx.sh 610 30 | grep -E '^(errorstat_|cmdstat_)' | sed -E 's/usec=[^,]*,usec_per_call=[^,]*,//' > $D/redis-$1.txt; }
log "redis node: $(echo "$K; kubectl -n hope-v2 get pod hope-redis-0 -o jsonpath='{.spec.nodeName} {.status.podIP}'" | /root/gx.sh 610 20 | head -1) (capture on VM $RV)"
/root/gx.sh 610 120 < /root/w8-setup.sh | grep -v '^\[exit' > $D/setup.txt || true
snap before; log "window start"
KILL_TARGET=redis AGENT=lab-realtime-transcription-vllm AUDIO=speech/speech-0.wav PROBE=e4-probe-w2d.mjs PROBE_ARGS="--log-finals" HOLD=60 \
  /root/e4-run.sh $NAME graceful 20 120 0 45 120 > $D/e4-run.out 2>&1 &
RP=$!; sleep 30; log "wire capture 60 s"
echo 'export HOME=/root; /root/err79-wire.sh 60' | /root/gx.sh $RV 120 | grep -v '^\[exit\|level=warning' > $D/wire.txt || true
wait $RP || log "WARN e4-run exit $?"; snap after; log "window end"
python3 - $D <<'P' | tee -a $D/a7-first.log
import sys
d=sys.argv[1]
def rd(n):
    o={}
    for l in open(f'{d}/redis-{n}.txt'):
        k,v=l.strip().split(':',1); o[k]=dict(x.split('=') for x in v.split(','))
    return o
A,B=rd('before'),rd('after'); print('## load window deltas, non-zero failed/rejected/error counts')
for k in sorted(B):
    for f in ('count','failed_calls','rejected_calls'):
        x=int(B[k].get(f,0))-int(A.get(k,{}).get(f,0))
        if x: print(f'  {k} {f} +{x}')
P
cat $D/wire.txt | tee -a $D/a7-first.log
IPS=$(awk '$1 ~ /^[0-9]+$/ && $2 ~ /^[0-9.]+$/ {print $2}' $D/wire.txt | sort -u | tr '\n' ' ')
log "client IPs: ${IPS:-none}"
[ -n "$IPS" ] && echo "$K; { kubectl get pod -A --no-headers -o custom-columns=IP:.status.podIP,NS:.metadata.namespace,N:.metadata.name,NODE:.spec.nodeName; kubectl get node --no-headers -o custom-columns=IP:.status.addresses[0].address,N:.metadata.name | sed 's/ / node\\//'; } | awk -v ips=\"$IPS\" 'BEGIN{n=split(ips,a,\" \"); for(i=1;i<=n;i++) w[a[i]]=1} (\$1 in w)'" | /root/gx.sh 610 30 | grep -v '^\[exit' | sed 's/^/ip->pod: /' | tee -a $D/a7-first.log
grep -h TOTAL $D/verify.err 2>/dev/null | tail -1 | sed 's/^/verify: /' | tee -a $D/a7-first.log || true
log "A7-FIRST-DONE"

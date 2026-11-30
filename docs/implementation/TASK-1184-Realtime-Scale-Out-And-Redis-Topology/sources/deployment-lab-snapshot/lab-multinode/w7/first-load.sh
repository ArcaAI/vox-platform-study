#!/bin/bash
# TASK-1184 first load run on a new image (A7 build 1755 as a7-first.sh; A9 onward, orchestrator 2026-11-22): N=20, 120 s, real engine, STT as
# deployed, with err79-wire.sh for 60 s from +30 s on the node hosting hope-redis-0 (caveat #79), Valkey errorstats /
# per-command failed+rejected deltas, the -ERR client IPs mapped to pods, connection-handshake and claim rates
# (#79: HELLO/s, ERR/s, XAUTOCLAIM/s), pending entries across audio streams at the end, saved STT logs with claim lines.
# Runs on pve-node1. usage: first-load.sh <name> [vmid=621]
set -euo pipefail
K='export KUBECONFIG=/etc/rancher/k3s/k3s.yaml'; NAME=${1:?name}; D=/root/e4/$NAME; mkdir -p $D; RV=${2:-621}
log() { echo "$(date -u +%T) $*" | tee -a $D/first-load.log; }
snap() { echo "$K; kubectl -n hope-v2 exec hope-redis-0 -c redis -- sh -c 'valkey-cli -a \"\$REDIS_PASSWORD\" --no-auth-warning info all'" | /root/gx.sh 610 30 | grep -E '^(errorstat_|cmdstat_)' | sed -E 's/usec=[^,]*,usec_per_call=[^,]*,//' > $D/redis-$1.txt; }
log "redis node: $(echo "$K; kubectl -n hope-v2 get pod hope-redis-0 -o jsonpath='{.spec.nodeName} {.status.podIP}'" | /root/gx.sh 610 20 | head -1) (capture on VM $RV)"
/root/gx.sh 610 120 < /root/w8-setup.sh | grep -v '^\[exit' > $D/setup.txt || true
snap before; TS0=$(date +%s); log "window start"
KILL_TARGET=redis AGENT=lab-realtime-transcription-vllm AUDIO=speech/speech-0.wav PROBE=e4-probe-w2d.mjs PROBE_ARGS="--log-finals" HOLD=60 \
  /root/e4-run.sh $NAME graceful ${N:-20} ${DUR:-120} 0 45 120 > $D/e4-run.out 2>&1 &
RP=$!
# A8b check + P2C spread: every 5 s, HLEN addrs, live workers, and each worker's active_sessions (worker hash)
echo "$K; kubectl -n hope-v2 exec hope-redis-0 -c redis -- sh -c 'A=\"valkey-cli -a \$REDIS_PASSWORD --no-auth-warning\"; for i in \$(seq 1 $(( (${DUR:-120} + 90) / 5 ))); do t=\$(date +%s); h=\$(\$A hlen \"{stt:admission}:addrs\"); l=\$(\$A zcount \"{stt:admission}:workers\" \$((t*1000)) +inf); a=\"\"; for w in \$(\$A --scan --pattern \"stt:worker:*\"); do a=\"\$a \${w#stt:worker:stt-hope-stt-}=\$(\$A hget \$w active_sessions)\"; done; echo \"A \$t addrs=\$h live=\$l\$a\"; sleep 5; done'" | /root/gx.sh 610 $(( ${DUR:-120} + 150 )) | grep '^A ' > $D/addrs-spread.txt &
AP=$!; sleep 30; log "wire capture 60 s"
echo 'export HOME=/root; /root/err79-wire.sh 60' | /root/gx.sh $RV 120 | grep -v '^\[exit\|level=warning' > $D/wire.txt || true
PEND() { echo "$K; kubectl -n hope-v2 exec hope-redis-0 -c redis -- sh -c 'A=\"valkey-cli -a \$REDIS_PASSWORD --no-auth-warning\"; n=0; p=0; for k in \$(\$A --scan --count 5000 --pattern \"stt:{*}:audio\"); do x=\$(\$A xpending \$k stt-ingest 2>/dev/null | head -1); n=\$((n+1)); p=\$((p+\${x:-0})); done; echo \"audio streams \$n pending_total \$p\"'" | /root/gx.sh 610 120 | grep audio | sed "s/^/$1: /" | tee -a $D/first-load.log; }
sleep 60; PEND "pending mid-hold"
wait $RP || log "WARN e4-run exit $?"; wait $AP || true; snap after; TS1=$(date +%s); log "window end ($(( TS1 - TS0 )) s)"
echo "$K; mkdir -p /root/w8-logs/$NAME; for p in \$(kubectl -n hope-v2 get pod -l app=hope-stt -o name); do kubectl -n hope-v2 logs \$p -c stt --since=$(( TS1 - TS0 + 60 ))s > /tmp/fl.log 2>/dev/null; gzip -c /tmp/fl.log > /root/w8-logs/$NAME/\${p#pod/}.log.gz; echo \"\$p session_claimed: \$(grep -c stt.stream.session_claimed /tmp/fl.log) recovered: \$(grep -c 'Session recovered' /tmp/fl.log) teardown_stash_claimed: \$(grep -c stt.stream.teardown_stash_claimed /tmp/fl.log) redis_errors: \$(grep -ciE 'ConnectionError|TimeoutError|redis.*(closed|reset|reconnect)' /tmp/fl.log)\"; done; rm -f /tmp/fl.log" | /root/gx.sh 610 120 | grep -v '^\[exit' | tee -a $D/first-load.log
echo $(( TS1 - TS0 )) > $D/dt; python3 - $D <<'P' | tee -a $D/first-load.log
import sys
d=sys.argv[1]
def rd(n):
    o={}
    for l in open(f'{d}/redis-{n}.txt'):
        k,v=l.strip().split(':',1); o[k]=dict(x.split('=') for x in v.split(','))
    return o
A,B=rd('before'),rd('after'); dt=float(open(f'{d}/dt').read()); print('## load window deltas, non-zero failed/rejected/error counts')
for k in sorted(B):
    for f in ('count','failed_calls','rejected_calls'):
        x=int(B[k].get(f,0))-int(A.get(k,{}).get(f,0))
        if x: print(f'  {k} {f} +{x}')
c=lambda k: int(B.get(k,{}).get('calls',0))-int(A.get(k,{}).get('calls',0))
print(f"## rates over {dt:.0f} s: HELLO {c('cmdstat_hello')/dt:.2f}/s, CLIENT SETINFO {c('cmdstat_client|setinfo')/dt:.2f}/s, AUTH {c('cmdstat_auth')/dt:.2f}/s, ERR {(int(B.get('errorstat_ERR',{}).get('count',0))-int(A.get('errorstat_ERR',{}).get('count',0)))/dt:.2f}/s, XAUTOCLAIM {c('cmdstat_xautoclaim')/dt:.2f}/s, XCLAIM {c('cmdstat_xclaim')}, XREADGROUP {c('cmdstat_xreadgroup')/dt:.0f}/s, XACK {c('cmdstat_xack')/dt:.0f}/s")
P
cat $D/wire.txt | tee -a $D/first-load.log
IPS=$(awk '$1 ~ /^[0-9]+$/ && $2 ~ /^[0-9.]+$/ {print $2}' $D/wire.txt | sort -u | tr '\n' ' ')
log "client IPs: ${IPS:-none}"
[ -n "$IPS" ] && echo "$K; { kubectl get pod -A --no-headers -o custom-columns=IP:.status.podIP,NS:.metadata.namespace,N:.metadata.name,NODE:.spec.nodeName; kubectl get node --no-headers -o custom-columns=IP:.status.addresses[0].address,N:.metadata.name | sed 's/ / node\\//'; } | awk -v ips=\"$IPS\" 'BEGIN{n=split(ips,a,\" \"); for(i=1;i<=n;i++) w[a[i]]=1} (\$1 in w)'" | /root/gx.sh 610 30 | grep -v '^\[exit' | sed 's/^/ip->pod: /' | tee -a $D/first-load.log
awk '{split($3,h,"="); split($4,l,"="); n++; if(h[2]!=l[2]) bad++; mn=(n==1||h[2]<mn)?h[2]:mn} END{printf "addrs samples %d, addrs != live in %d, min addrs %s\n", n, bad+0, mn}' $D/addrs-spread.txt | tee -a $D/first-load.log
python3 - $D/addrs-spread.txt <<'P2' | tee -a $D/first-load.log
import sys,re,collections
rows=[dict(re.findall(r'(\S+)=(\d+)', l.split(' ',4)[4] if len(l.split(' '))>4 else '')) for l in open(sys.argv[1])]
rows=[{k:int(v) for k,v in r.items()} for r in rows if r]
if rows:
    peak=max(sum(r.values()) for r in rows); st=[r for r in rows if sum(r.values())>=0.9*peak and peak>0]
    pods=sorted({k for r in st for k in r}); m={p:sum(r.get(p,0) for r in st)/len(st) for p in pods}; avg=sum(m.values())/len(m) if m else 0
    print('spread (steady, worker hash): peak', peak, ', '.join(f"{p[-5:]} {v:.1f} ({(v/avg-1)*100:+.0f} %)" for p,v in m.items()) if avg else '')
P2
grep -h TOTAL $D/verify.err 2>/dev/null | tail -1 | sed 's/^/verify: /' | tee -a $D/first-load.log || true
log "FIRST-LOAD-DONE"

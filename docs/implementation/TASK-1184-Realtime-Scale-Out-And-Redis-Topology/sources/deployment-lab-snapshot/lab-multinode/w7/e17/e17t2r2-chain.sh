#!/bin/bash
# TASK-1184 E-17 T2-R2 chain (lab-srv-1). Plan E-17 §T2-R2; user's own word in the L-LAB session 2026-11-29: "Yes, run T2-R2
# (Recommended)". The api build + /tmp emptyDir (e17t2r2-api-tmp.sh) and the worker image/env (e17t2r-worker.sh) are applied
# before and restored after all runs, outside this script. One user: the bootstrap super admin (E17_ADMIN=1).
# usage: e17t2r2-chain.sh <run> U1|U5|P2|X
#   U1  1 x 52.2-min upload: streamed PutObject smoke (SILO sha = file sha), spool empty, job COMPLETES (F-T2R-1 sample)
#   U5  5 x 52.2-min uploads at once (no upload lock): 5 x 201, api memory/restarts, SILO shas, spool; all 5 COMPLETE in 1 attempt
#   P2  1 x 31.3-min: 413-size result COMPLETES
#   X   refusals: 280 MB (267.7 MiB > 250) WAV (size), 70-min WAV (duration), 2 MB non-audio .wav (undecidable): 400 each, no new row, spool empty
# Trap: samplers stopped, engine dramatiq, this run's SILO objects deleted.
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml E17_ADMIN=1; NS=hope-v2; RUN=$1; MODE=$2; O=/root/e17/t2r2-$RUN; mkdir -p $O; cd /root/e17
SLUG=lab-realtime-transcription-vllm; MAINPID=$BASHPID
log(){ echo "$(date -u +%T.%3N) $*" | tee -a $O/chain.log; }
follow(){ for p in $(kubectl -n $NS get pods -l app=hope-stt-batch-temporal --field-selector=status.phase=Running -o name | sed 's#pod/##'); do
    [ -f $O/$p.log ] || { (kubectl -n $NS logs -f $p -c worker > $O/$p.log 2>&1 &); log "following $p"; }; done
  A=$(kubectl -n $NS get pod -l app=hope-api -o name | head -1 | sed 's#pod/##'); [ -f $O/api-$A.log ] || (kubectl -n $NS logs -f $A -c api --since=1s > $O/api-$A.log 2>&1 &); }
setv(){ local k=$1 v=$2 f=$3 i; for i in 1 2 3 4 5 6 7 8; do python3 /root/e10-setting.py $k "$v" > $f 2>&1
    grep -q "GET after 200 value $(echo $v | tr -d '"')\b" $f && return 0; sleep 25; done; return 1; }
spool(){ kubectl -n $NS exec deploy/hope-api -c api -- sh -c 'ls -la /tmp/hope-batch-uploads 2>&1; df -k /tmp | tail -1' 2>&1 | sed "s|^|spool $1: |" | tee -a $O/chain.log; }
restore(){ [ "$BASHPID" = "$MAINPID" ] || return 0
  kill $MP $HP $FP 2>/dev/null; pkill -f "e17t2r2-mem.sh $O" 2>/dev/null; pkill -f "e17t2r2-hb.sh" 2>/dev/null
  [ "$MODE" = X ] || { setv stt.batch.engine '"dramatiq"' $O/engine-restore.txt; log "engine restore: $(tail -1 $O/engine-restore.txt | cut -c1-120)"; }
  sleep 5; pkill -f "kubectl -n $NS logs -f" 2>/dev/null; spool after-restore
  for f in $O/*.jsonl; do [ -f "$f" ] && python3 e17t2r-clean.py $f 2>&1 | sed "s|^|silo $(basename $f): |" | tee -a $O/chain.log; done
  log "RESTORED api=$(kubectl -n $NS get pod -l app=hope-api -o jsonpath='{.items[0].status.containerStatuses[0].restartCount}/{.items[0].status.containerStatuses[0].lastState.terminated.reason}') worker=$(kubectl -n $NS get deploy hope-stt-batch-temporal -o jsonpath='{.spec.replicas}/{.status.readyReplicas}')"; }
trap restore EXIT
mkwav(){ python3 - "$@" <<'PY'
import wave, sys, hashlib
out, n = sys.argv[1], int(sys.argv[2])
r = wave.open('/root/e17/e17t-10min.wav'); p = r.getparams(); d = r.readframes(r.getnframes()); r.close()
w = wave.open(out, 'wb'); w.setparams(p)
for _ in range(n): w.writeframes(d)
w.close(); r = wave.open(out); print(out, r.getnframes() / r.getframerate(), 's')
PY
}
log "start $RUN $MODE"
kubectl -n $NS get deploy hope-api -o jsonpath='api image={.spec.template.spec.containers[0].image} vols={.spec.template.spec.volumes}{"\n"}' | tee -a $O/chain.log
kubectl -n $NS get deploy hope-stt-batch-temporal -o jsonpath='worker image={.spec.template.spec.containers[?(@.name=="worker")].image} hf_modules={.spec.template.spec.containers[?(@.name=="worker")].env[?(@.name=="HF_MODULES_CACHE")].value}{"\n"}' | tee -a $O/chain.log
follow; ( while true; do follow >/dev/null 2>&1; sleep 10; done ) & FP=$!
( bash /root/e17/e17t2r2-mem.sh $O ) & MP=$!
spool before
if [ "$MODE" = X ]; then
  [ -f e17t-280mb.wav ] || mkwav /root/e17/e17t-280mb.wav 14 | tee -a $O/chain.log
  [ -f e17t-70min.wav ] || mkwav /root/e17/e17t-70min.wav 7 | tee -a $O/chain.log
  [ -f e17t-junk.wav ] || head -c 2097152 /dev/urandom > /root/e17/e17t-junk.wav
  python3 e17t2r-submit.py recent x > $O/recent-before.txt 2>&1
  for f in e17t-280mb.wav e17t-70min.wav e17t-junk.wav; do log "file $f $(stat -c %s $f) B $(sha256sum $f | cut -c1-16)"
    python3 e17t2r-submit.py submit $O/x-${f%.wav}.jsonl 1 1 $SLUG /root/e17/$f > $O/submit-${f%.wav}.txt 2>&1
    log "refusal $f: $(cut -c1-400 $O/x-${f%.wav}.jsonl)"; sleep 3; spool after-$f; sleep 25; done
  python3 e17t2r-submit.py recent x > $O/recent-after.txt 2>&1
  log "rows: before $(grep -c '^row' $O/recent-before.txt) after $(grep -c '^row' $O/recent-after.txt); new: $(diff <(grep '^row' $O/recent-before.txt | cut -d' ' -f2 | sort) <(grep '^row' $O/recent-after.txt | cut -d' ' -f2 | sort) | grep -c '^>')"
  rm -f /root/e17/e17t-280mb.wav /root/e17/e17t-70min.wav /root/e17/e17t-junk.wav; log "X files deleted"
else
  if [ "$MODE" = P2 ]; then W=/root/e17/e17t-31min.wav; [ -f $W ] || mkwav $W 3 | tee -a $O/chain.log
  else W=/root/e17/e17t-52min.wav; [ -f $W ] || mkwav $W 5 | tee -a $O/chain.log; fi
  log "wav $(sha256sum $W | cut -c1-64) $(stat -c %s $W) B"
  setv stt.batch.engine '"temporal"' $O/engine-set.txt || { log "engine write FAILED: no run"; exit 1; }; log "engine $(tail -1 $O/engine-set.txt | cut -c1-120)"; sleep 20
  N=1; [ "$MODE" = U5 ] && { export E17_PARALLEL=1 E17_THREADS=5; N=5; }
  log "submit $N x $(basename $W) (parallel=${E17_PARALLEL:-0})"; python3 e17t2r-submit.py submit $O/load.jsonl 1 1 $SLUG $W > $O/submit.txt 2>&1
  log "submitted: $(grep -o '"http": [0-9]*' $O/load.jsonl | sort | uniq -c | tr '\n' ' ') ($(python3 -c "import json;R=[json.loads(l) for l in open('$O/load.jsonl')];print('upload s', sorted(round(r['t1']-r['t0'],1) for r in R))"))"
  sleep 3; spool after-submit
  ( bash /root/e17/e17t2r2-hb.sh $O/load.jsonl $O 3600 ) & HP=$!
  python3 e17t2r-clean.py --sha $O/load.jsonl > $O/silo-sha.txt 2>&1; log "silo sha: $(grep -c "^$(sha256sum $W | cut -c1-64)" $O/silo-sha.txt) objects match the wav ($(wc -l < $O/silo-sha.txt) listed)"
  python3 e17t2r-submit.py poll $O/load.jsonl 3600 > $O/poll.txt 2>&1; log "poll done: $(tail -1 $O/poll.txt)"
  python3 e17t2r-submit.py get $O/load.jsonl > $O/jobs.txt 2>&1; log "jobs: $(cut -c1-500 $O/jobs.txt)"
  sleep 10
  for j in $(python3 -c "import json,hashlib;[print(hashlib.sha256(json.loads(l)['id'].encode()).hexdigest()[:12]) for l in open('$O/load.jsonl') if json.loads(l).get('id')]"); do
    log "worker $j: started=$(grep -h "\"job\":\"$j\"" $O/hope-stt-batch-temporal-*.log | grep -c stt.batch.started) resumed=$(grep -h "\"job\":\"$j\"" $O/hope-stt-batch-temporal-*.log | grep -c temporal.resumed) $(grep -h "\"job\":\"$j\"" $O/hope-stt-batch-temporal-*.log | grep stt.batch.transcribed | grep -oE '"(processingS|inferenceS)":[0-9.]*' | tr '\n' ' ')"; done
  log "timeouts in worker logs: $(grep -hc 'ACTIVITY_TIMEOUT\|heartbeat.*timeout' $O/hope-stt-batch-temporal-*.log | awk '{s+=$1} END {print s+0}')"
fi
kubectl -n $NS get pod -l app=hope-api -o jsonpath='{range .items[*]}{.metadata.name} restarts={.status.containerStatuses[0].restartCount} last={.status.containerStatuses[0].lastState}{"\n"}{end}' | tee -a $O/chain.log
log "mem: $(python3 -c "
import re
L=[l for l in open('$O/mem.txt') if 'anon=' in l]
g=lambda k:[int(re.search(k+r'=(\d+)',l).group(1)) for l in L if re.search(k+r'=(\d+)',l)]
print('samples',len(L),'max anon MiB',max(g('anon'))//2**20,'max current MiB',max(g('current'))//2**20,'peak MiB',max(g('peak'))//2**20,'max spool files',max(g('spool_n')),'max spool MiB',max(g('spool_kib'))//1024)")"
log end

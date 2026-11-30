#!/bin/bash
# TASK-1184 E-17 T2-R chain (lab-srv-1). Plan E-17 §T2-R; user's own word in the L-LAB session 2026-11-29: "Yes, run T2-R
# (Recommended)", "Create 5 test users (Recommended)". The worker image/env change (e17t2r-worker.sh) is applied before and
# restored after all runs, outside this script.
# usage: [WAV=<file>] e17t2r-chain.sh <run> M|S|R|P   (P: one job, no kill, as R's control)
#   M  metric check, no KEDA: concurrency 1, 1 worker, 5 users x 5 x 52.2-min jobs; sampler (describe / matching / Prometheus)
#   S  as M with the ScaledObject (e17t2r-keda.yaml: prometheus trigger + per-target Role/RoleBinding); 330 s scale-in watch
#   R  partial chunk resume: 2 workers x 4 slots, a control job, then up to 3 tries of 1 job each, force-deleting the worker
#      that runs it once the job has >= K decode-memo chunk objects (K = 1, 2, 3 per try)
# Trap: ScaledObject + Role/RoleBinding deleted, engine dramatiq, concurrency 4, worker 1 replica; this run's SILO objects deleted.
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; NS=hope-v2; RUN=$1; MODE=$2; O=/root/e17/t2r-$RUN; mkdir -p $O; cd /root/e17
W=${WAV:-/root/e17/e17t-21min.wav}; SLUG=lab-realtime-transcription-vllm; MAINPID=$BASHPID
log(){ echo "$(date -u +%T.%3N) $*" | tee -a $O/chain.log; }
follow(){ for p in $(kubectl -n $NS get pods -l app=hope-stt-batch-temporal --field-selector=status.phase=Running -o name | sed 's#pod/##'); do
    [ -f $O/$p.log ] || { (kubectl -n $NS logs -f $p -c worker > $O/$p.log 2>&1 &); log "following $p"; }; done; }
# run S (first try): both setting writes were refused by the login rate limit (KeyError 'token') and the chain went on,
# so the run had 4 slots and cap 4 and built no backlog. Every setting write now retries and must read the value back.
setv(){ local k=$1 v=$2 f=$3 i; for i in 1 2 3 4 5 6 7 8; do python3 /root/e10-setting.py $k "$v" > $f 2>&1
    grep -q "GET after 200 value $(echo $v | tr -d '"')\b" $f && return 0; sleep 25; done; return 1; }
restore(){ [ "$BASHPID" = "$MAINPID" ] || return 0
  kill $SP $FP 2>/dev/null; pkill -f "e17t2r-sample.sh $O" 2>/dev/null
  if [ "$MODE" = S ]; then kubectl -n $NS delete scaledobject hope-stt-batch-temporal --ignore-not-found >> $O/chain.log 2>&1; sleep 10
    kubectl delete -f /root/e17/e17t2r-keda.yaml --ignore-not-found >> $O/chain.log 2>&1; fi
  setv stt.batch.engine '"dramatiq"' $O/engine-restore.txt
  setv stt.workers.concurrency 4 $O/conc-restore.txt
  [ "$MODE" = R -o "$MODE" = P ] || { setv stt.batch.perTenantMaxInFlight 4 $O/cap-restore.txt; log "cap restore: $(tail -1 $O/cap-restore.txt | cut -c1-120)"; }
  kubectl -n $NS scale deploy hope-stt-batch-temporal --replicas=1 >> $O/chain.log 2>&1
  kubectl -n $NS rollout restart deploy/hope-stt-batch-temporal >> $O/chain.log 2>&1; kubectl -n $NS rollout status deploy/hope-stt-batch-temporal --timeout=600s >> $O/chain.log 2>&1
  pkill -f "kubectl -n $NS logs -f" 2>/dev/null
  for f in $O/*.jsonl; do [ -f "$f" ] && python3 e17t2r-clean.py $f 2>&1 | sed "s|^|silo $(basename $f): |" | tee -a $O/chain.log; done
  log "RESTORED engine=$(tail -1 $O/engine-restore.txt | cut -c1-120) conc=$(tail -1 $O/conc-restore.txt | cut -c1-120) SO=$(kubectl -n $NS get scaledobject -o name | grep -c batch) rbac=$(kubectl -n $NS get role,rolebinding -o name | grep -c batch-temporal) replicas=$(kubectl -n $NS get deploy hope-stt-batch-temporal -o jsonpath='{.spec.replicas}/{.status.readyReplicas}')"; }
trap restore EXIT
log "start $RUN $MODE"; [ -f $W ] || [ "$W" != /root/e17/e17t-52min.wav ] || { python3 - <<'PY'
import wave
r = wave.open('/root/e17/e17t-10min.wav'); p = r.getparams(); d = r.readframes(r.getnframes()); r.close()
w = wave.open('/root/e17/e17t-52min.wav', 'wb'); w.setparams(p)
for _ in range(5): w.writeframes(d)
w.close(); r = wave.open('/root/e17/e17t-52min.wav'); print(r.getnframes() / r.getframerate(), 's')
PY
}; log "wav $(sha256sum $W | cut -c1-16) $(stat -c %s $W) B"
kubectl -n $NS get deploy hope-stt-batch-temporal -o jsonpath='image={.spec.template.spec.containers[?(@.name=="worker")].image} hf_modules={.spec.template.spec.containers[?(@.name=="worker")].env[?(@.name=="HF_MODULES_CACHE")].value}{"\n"}' | tee -a $O/chain.log
if [ "$MODE" = R -o "$MODE" = P ]; then CV=4; R=2; else CV=1; R=1; fi
setv stt.workers.concurrency $CV $O/conc-set.txt || { log "concurrency write FAILED: no run"; exit 1; }
log "conc: $(tail -1 $O/conc-set.txt | cut -c1-160)"
# user's word 2026-11-29 "Raise cap to 12 for the run (Recommended)": the gateway releases at most this many jobs per tenant
[ "$MODE" = R -o "$MODE" = P ] || { setv stt.batch.perTenantMaxInFlight 12 $O/cap-set.txt || { log "cap write FAILED: no run"; exit 1; }; log "cap: $(tail -1 $O/cap-set.txt | cut -c1-160)"; }
kubectl -n $NS scale deploy hope-stt-batch-temporal --replicas=$R; kubectl -n $NS rollout restart deploy/hope-stt-batch-temporal; kubectl -n $NS rollout status deploy/hope-stt-batch-temporal --timeout=600s | tail -1
sleep 25; follow; sleep 5
for p in $(kubectl -n $NS get pods -l app=hope-stt-batch-temporal --field-selector=status.phase=Running -o name); do log "slots $p: $(kubectl -n $NS logs $p -c worker | grep -o '"activity_slots":[0-9]*' | tail -1)"; done
grep -h -o '"activity_slots":[0-9]*' $O/hope-stt-batch-temporal-*.log | tail -1 | grep -q ":$CV\$" || { log "worker slots are not $CV: no run"; exit 1; }
( while true; do follow >/dev/null 2>&1; sleep 10; done ) & FP=$!
( bash /root/e17/e17t2r-sample.sh $O ) & SP=$!
if [ "$MODE" = S ]; then
  kubectl apply -f /root/e17/e17t2r-keda.yaml >> $O/chain.log 2>&1; sleep 20
  for i in $(seq 1 24); do RD=$(kubectl -n $NS get scaledobject hope-stt-batch-temporal -o jsonpath='{.status.conditions[?(@.type=="Ready")].status}'); [ "$RD" = True ] && break; sleep 5; done
  kubectl -n $NS get scaledobject hope-stt-batch-temporal -o json | jq -c .status >> $O/chain.log
  [ "$RD" = True ] || { log "ScaledObject not Ready, no load"; exit 1; }; log "ScaledObject Ready"; kubectl -n $NS get hpa keda-hpa-hope-stt-batch-temporal >> $O/chain.log 2>&1
fi
setv stt.batch.engine '"temporal"' $O/engine-set.txt || { log "engine write FAILED: no run"; exit 1; }; log "engine $(tail -1 $O/engine-set.txt | cut -c1-120)"; sleep 20
if [ "$MODE" = M -o "$MODE" = S ]; then
  log "submit 5 users x 5 x $(basename $W)"; python3 e17t2r-submit.py submit $O/load.jsonl 5 5 $SLUG $W > $O/submit.txt 2>&1
  log "submitted: $(grep -c '"http": 20' $O/load.jsonl) ok, $(grep -vc '"http": 20' $O/load.jsonl) not ($(grep -o '"http": [0-9]*' $O/load.jsonl | sort | uniq -c | tr '\n' ' '))"
  python3 e17t2r-submit.py poll $O/load.jsonl 3600 > $O/poll.txt 2>&1; log "poll done: $(tail -1 $O/poll.txt)"
  python3 e17t2r-submit.py get $O/load.jsonl > $O/jobs.txt 2>&1
  log "watch after drain ${TAIL_S:-330} s"; sleep ${TAIL_S:-330}
  [ "$MODE" = S ] && { kubectl -n $NS describe hpa keda-hpa-hope-stt-batch-temporal | tail -30 > $O/hpa-describe.txt 2>&1; kubectl -n $NS get scaledobject hope-stt-batch-temporal -o json | jq -c .status > $O/so-status.json; }
else
  log "control job"; python3 e17t2r-submit.py submit $O/control.jsonl 1 1 $SLUG $W > $O/submit-control.txt 2>&1
  python3 e17t2r-submit.py poll $O/control.jsonl 1800 > $O/poll-control.txt 2>&1; python3 e17t2r-submit.py get $O/control.jsonl > $O/jobs-control.txt 2>&1; log "control: $(cut -c1-400 $O/jobs-control.txt)"
  # the worker logs a job as sha256(jobId)[:12] (redact_id), not as the id's first 12 hex (run P: the control lookup missed)
  CJ=$(python3 -c "import json,hashlib;print(hashlib.sha256(json.loads(open('$O/control.jsonl').readline())['id'].encode()).hexdigest()[:12])")
  C=$(grep -h "\"job\":\"$CJ\"" $O/hope-stt-batch-temporal-*.log | grep '"message":"stt.batch.transcribed"' | tail -1 | grep -o '"inferenceS":[0-9.]*' | cut -d: -f2); log "control $CJ inferenceS=${C:-none}"
  KS="1 2 3"; [ "$MODE" = P ] && KS=""   # P = the control job only (413 / punctuation check on a longer file)
  for K in $KS; do
    log "try K=$K"; python3 e17t2r-submit.py submit $O/try$K.jsonl 1 1 $SLUG $W > $O/submit-try$K.txt 2>&1
    J=$(python3 -c "import json;print(json.loads(open('$O/try$K.jsonl').readline())['id'])"); J12=$(python3 -c "import hashlib;print(hashlib.sha256('$J'.encode()).hexdigest()[:12])"); log "job $J ($J12)"
    python3 e17t2r-clean.py --wait $J $K 600 >> $O/memo-try$K.txt 2>&1; n=$(tail -1 $O/memo-try$K.txt | cut -d' ' -f2)
    V=$(grep -l "\"job\":\"$J12\".*stt.batch.started" $O/hope-stt-batch-temporal-*.log 2>/dev/null | tail -1); V=$(basename "${V:-none}" .log)
    log "memo chunks $n >= $K: force-delete $V"; [ "$V" != none ] && kubectl -n $NS delete pod $V --grace-period=0 --force >> $O/chain.log 2>&1
    echo "$(date +%s.%N | cut -c1-14) after-kill $(python3 e17t2r-clean.py --count $J 2>/dev/null)" >> $O/memo-try$K.txt
    sleep 15; follow
    python3 e17t2r-submit.py poll $O/try$K.jsonl 1800 > $O/poll-try$K.txt 2>&1; python3 e17t2r-submit.py get $O/try$K.jsonl > $O/jobs-try$K.txt 2>&1; log "try $K: $(cut -c1-400 $O/jobs-try$K.txt)"
    grep -h "\"job\":\"$J12\"" $O/hope-stt-batch-temporal-*.log | cut -c1-600 > $O/resume-try$K.txt
    # partial resume = the attempt after the kill decoded SOME but not all of the audio: its inferenceS is between 5 % and
    # 85 % of the control's (a full memo read-back is ~0, a full re-decode ~100 %); the verdict is re-scored in the analysis
    I=$(grep '"message":"stt.batch.transcribed"' $O/resume-try$K.txt | tail -1 | grep -o '"inferenceS":[0-9.]*' | cut -d: -f2)
    log "try $K inferenceS last=${I:-none} control=${C:-none} resumed: $(grep -o '"chunk_offset":[0-9]*' $O/resume-try$K.txt | tr '\n' ' ')"
    python3 -c "import sys; c,i=float('${C:-0}' or 0),float('${I:--1}' or -1); sys.exit(0 if c>0 and 0.05*c<i<0.85*c else 1)" && { log "partial resume seen on try $K"; break; }
  done
fi
kubectl -n $NS exec deploy/hope-temporal -c temporal -- temporal workflow list --address hope-temporal:7233 -n default --limit 40 > $O/wf-list.txt 2>&1
kubectl -n keda logs deploy/keda-operator --since=2h 2>/dev/null | grep -i "hope-stt-batch-temporal" | tail -200 > $O/keda-operator.txt
log end

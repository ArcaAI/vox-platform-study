#!/bin/bash
# TASK-1184 E-19 (OD-W7-42, 2026-11-23): client-side transcript integrity across connection drop and restore. Runs on pve-node1.
# Topology as E-18 (gateway x2 + STT x2 pinned to lab-cpu-2/lab-cpu-4, w7/e18/pin.json), trim OFF (verify.py sees every
# audio entry), no text load. Probe e4-probe-e7.mjs (vox-node fe8ecaebc + wire log of every partial/final with seq,
# utteranceIndex, resultType, times; client control messages; finalize timing; --kill-at-s). Every run: N sessions x DUR s
# of speech-0.wav (fixed per-session offsets = same audio as the baseline) + HOLD s hold (verify runs inside it), then
# e19_an.py against the baseline. Fault per run (all through /root/e4-run-e19.sh):
#   base (none) | drop2/drop10/drop30 (iptables DROP lab-load<->VIP at +40 s) | dropfin (12 s DROP from just before finalize)
#   | sockkill (probe closes its own socket at +37 s and +73 s) | gw (gateway pod force) | stt (STT pod force) | node (qm stop 623)
#   | redis (kill -9 valkey). usage: e19-chain.sh [runs...]   env N (16) DUR (120) HOLD (90: verify of 16 sessions must finish inside the hold) TAG
set -euo pipefail
RUNS=${*:-base drop2 drop10 drop30 dropfin sockkill gw stt node redis}; N=${N:-16}; DUR=${DUR:-120}; HOLD=${HOLD:-90}; PR=${PR:-e4-probe-e7.mjs}
K='export KUBECONFIG=/etc/rancher/k3s/k3s.yaml'
log() { echo "$(date -u +%T) $*" | tee -a /root/e19-changes.log; }
kc() { echo "$K; $1" | /root/gx.sh 610 ${2:-120} | grep -v '^\[exit'; }
rc() { kc "kubectl -n hope-v2 exec hope-redis-0 -c redis -- sh -c 'valkey-cli -a \"\$REDIS_PASSWORD\" --no-auth-warning $1'" 40; }
trim() { local T=$1 i v   # as e4-final.sh: write, wait until the gateway SERVES it, restart STT, require STT's applied line
  kc "kubectl -n hope-v2 exec hope-postgres-0 -c postgres -- psql -U postgres -d hope -XAt -c \"update core.\\\"GlobalSetting\\\" set value='$T', \\\"updatedAt\\\"=now() where key='stt.streaming.audioTrimIntervalS' and \\\"tenantId\\\"='00000000-0000-0000-0000-000000000000' returning key, value\"" 60
  for i in $(seq 1 40); do
    v=$(kc "P=\$(kubectl -n hope-v2 get pod -l app=hope-stt -o name | head -1); kubectl -n hope-v2 exec \$P -c stt -- python -c 'import asyncio; from stt.core.effective_config import get_effective_config_client as g; print(\"SERVED\", asyncio.run(g().get()).raw[\"settings\"][\"stt.streaming.audioTrimIntervalS\"][\"value\"])' 2>/dev/null | grep SERVED" 60 | awk '/^SERVED/{print $2}')
    awk -v a="${v:-x}" -v b="$T" 'BEGIN{exit !(a+0==b+0 && a!="x")}' && break; sleep 15; done
  log "trim $T: gateway serves ${v:-?} after $(( (i-1)*15 )) s"
  kc "kubectl -n hope-v2 rollout restart deploy/hope-stt >/dev/null; kubectl -n hope-v2 rollout status deploy/hope-stt --timeout=600s | tail -1; sleep 20; for p in \$(kubectl -n hope-v2 get pod -l app=hope-stt -o go-template=\"{{range .items}}{{if not .metadata.deletionTimestamp}}pod/{{.metadata.name}} {{end}}{{end}}\"); do echo \"\$p applied: \$(kubectl -n hope-v2 logs \$p -c stt | grep stt.control_plane.applied | grep -c audioTrimIntervalS)\"; done" 700 | tee /tmp/e18-trim.txt
  if [ "$T" != 30 ] && grep -q 'applied: 0' /tmp/e18-trim.txt; then log "ERROR STT did not apply audioTrimIntervalS=$T"; exit 1; fi; }
placement() { kc "kubectl -n hope-v2 get pod -l 'app in (hope-api,hope-stt)' -o custom-columns=P:.metadata.name,N:.spec.nodeName,R:.status.containerStatuses[0].ready --no-headers" 30; }
pin() { local app
  for app in hope-api hope-stt; do kc "kubectl -n hope-v2 patch deploy $app --type strategic -p '$(sed "s/APP/$app/" /root/e18/pin.json | tr -d '\n')' >/dev/null && echo $app pinned" 30; done
  kc "kubectl -n hope-v2 patch hpa hope-api --type merge -p '{\"spec\":{\"minReplicas\":2,\"maxReplicas\":2}}' >/dev/null; kubectl -n hope-v2 patch hpa hope-stt --type merge -p '{\"spec\":{\"minReplicas\":2,\"maxReplicas\":2}}' >/dev/null; kubectl -n hope-v2 scale deploy/hope-api --replicas=2 >/dev/null; kubectl -n hope-v2 scale deploy/hope-stt --replicas=2 >/dev/null; kubectl -n hope-v2 rollout status deploy/hope-api --timeout=600s | tail -1; kubectl -n hope-v2 rollout status deploy/hope-stt --timeout=600s | tail -1" 660
  log "pinned hope-api x2 + hope-stt x2 to lab-cpu-2/lab-cpu-4 (w7/e18/pin.json); hpa hope-api 2/2, hope-stt 2/2"; placement | tee -a /root/e18-changes.log; }
unpin() { local app
  for app in hope-api hope-stt; do kc "kubectl -n hope-v2 patch deploy $app --type json -p '$(tr -d '\n' < /root/e18/unpin.json)' >/dev/null && echo $app unpinned" 30; done
  kc "kubectl -n hope-v2 patch hpa hope-api --type merge -p '{\"spec\":{\"minReplicas\":1,\"maxReplicas\":1}}' >/dev/null; kubectl -n hope-v2 rollout status deploy/hope-api --timeout=600s | tail -1; kubectl -n hope-v2 rollout status deploy/hope-stt --timeout=600s | tail -1" 660
  log "unpinned hope-api/hope-stt (w7/e18/unpin.json); hpa hope-api 1/1 (hope-stt stays 2/2, as before E-18)"; placement | tee -a /root/e18-changes.log; }
log "E-19 runs: $RUNS  N=$N DUR=$DUR HOLD=$HOLD probe=$PR"
pin
trim 0
BASE=/root/e4/e19-base${TAG:-}
for run in $RUNS; do
  NAME=e19-$run${TAG:-}; D=/root/e4/$NAME; log "=== $NAME"
  for i in $(seq 1 30); do m=$(rc "info memory" | awk -F: '/^used_memory:/{print int($2/1048576)}'); [ "${m:-999}" -lt 150 ] && break; sleep 30; done; log "redis used ${m} MB"
  A="--log-all"; KT=none; MODE=force; KILLS=1; FIRST=40; DS=10
  case $run in
    base) KILLS=0;;
    drop2) KT=netdrop; DS=2;; drop10) KT=netdrop; DS=10;; drop30) KT=netdrop; DS=30;;
    dropfin) KT=netdrop; DS=12; FIRST=$(( DUR + HOLD - 2 ));;
    sockkill) KILLS=0; A="--log-all --kill-at-s 37,73";;
    gw) KT=gateway;; stt) KT=stt;; node) KT=node;; redis) KT=redis; MODE=kill9;;
    *) log "unknown run $run"; continue;;
  esac
  KILL_TARGET=$KT DROP_S=$DS NODE_VMID=623 DOWN_S=60 AGENT=lab-realtime-transcription-vllm AUDIO=speech/speech-0.wav PROBE=$PR PROBE_ARGS="$A" HOLD=$HOLD \
    /root/e4-run-e19.sh $NAME $MODE $N $DUR $KILLS $FIRST 120 || log "WARN e4-run-e19 exit $?"
  grep -h TOTAL $D/verify.err 2>/dev/null | tail -1 | sed "s/^/$NAME verify: /" || true
  TK=$(awk '/kill-1|netdrop/{print $1; exit}' $D/events.log); [ "$run" = sockkill ] && TK=$(awk '/probe-started/{print $1; exit}' $D/events.log)
  if [ "$run" != base ]; then python3 /root/e19_an.py $D/probe.json $BASE/probe.json ${TK:-0} > $D/e19-an.txt 2>&1 || true; head -2 $D/e19-an.txt | sed "s/^/$NAME: /"; fi
  stt=$(kc "for p in \$(kubectl -n hope-v2 get pod -l app=hope-stt -o name); do echo \"\${p#pod/} \$(kubectl -n hope-v2 logs \$p -c stt --since=$(( DUR + HOLD + 300 ))s 2>/dev/null | grep -cE 'Session recovered|STT_SESSION_UNRECOVERABLE|Background inference failed')\"; done" 120); echo "$stt" > $D/stt-counts.txt
  log "$NAME done"; sleep 20
done
python3 /root/e19_an.py $BASE/probe.json $BASE/probe.json 0 > $BASE/e19-an-self.txt 2>&1 || true
trim 30
unpin
log "E19-DONE"

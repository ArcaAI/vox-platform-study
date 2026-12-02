#!/bin/bash
# TASK-1184 W7 OD-W7-23 (vLLM ASR tier): failover under steady real-ASR load. Same estate as e1-run.sh (STT x1 real engine,
# vLLM gpu0 + gpu1 behind Service hope-vllm-asr, one gateway pod). At load-start+KILL_AT s one vLLM pod is removed:
#   MODE=pod  -> kubectl delete pod of hope-vllm-asr-<TARGET> (Deployment recreates it; model reload ~85 s)
#   MODE=vm   -> qm stop <VMID> (E-7 GPU: the GPU node itself goes away), qm start after DOWN_S s
# A watcher on lab-srv-2 (not lab-srv-1: #58) logs endpoints and pod readiness every 5 s. After the run, per-pod vLLM
# request counts are queried for three windows: before the kill, kill -> back Ready, Ready -> end.
# Runs on pve-node1. usage: e1-failover.sh <run> <n> [duration-s=300] [kill-at-s=90] [MODE=pod|vm] [TARGET=gpu0] [VMID=624] [DOWN_S=60]
set -euo pipefail
R=$1; NS=$2; DUR=${3:-300}; KAT=${4:-90}; MODE=${MODE:-pod}; TARGET=${TARGET:-gpu0}; VMID=${VMID:-624}; DOWN_S=${DOWN_S:-60}; ST=450
D=/root/e1/$R; rm -rf $D; mkdir -p $D; ev() { echo "$(date -u +%s) $*" | tee -a $D/events.log; }
K='export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; N=hope-v2'
ev "run=$R n=$NS duration=$DUR kill-at=$KAT mode=$MODE target=$TARGET vmid=$VMID down=$DOWN_S"
# E1_CLEAN=1 only with the owner's word (deleting stored data, lab test state included, 2026-11-22); default: no deletion,
# the caller waits for Redis < 200 MB instead.
if [ "${E1_CLEAN:-0}" = 1 ]; then /root/gx.sh 610 300 < /root/e4clean.sh | tr '\n' ' ' | sed 's/^/clean: /' | tee -a $D/events.log; echo; else ev "clean: skipped (E1_CLEAN=0)"; fi
echo "$K; kubectl -n \$N patch hpa hope-api --type merge -p '{\"spec\":{\"minReplicas\":1,\"maxReplicas\":1}}' >/dev/null && echo hpa-pinned-1
kubectl -n \$N get deploy hope-stt hope-lmstudio hope-vllm-asr-gpu0 hope-vllm-asr-gpu1 --no-headers | awk '{print \$1, \$2}' | tr '\n' ' '; echo
kubectl -n \$N get deploy hope-stt -o jsonpath='{.spec.template.spec.containers[0].env[*].name}' | tr ' ' '\n' | grep -c STT_SYNTHETIC_ASR | sed 's/^/synthetic-env-count /' || true" | /root/gx.sh 610 120 | tee -a $D/events.log
/root/quiet.sh | tee -a $D/events.log
# watcher: endpoints + readiness every 5 s, on lab-srv-2
W1=$(( DUR + 200 ))
cat > $D/watch.sh <<EOF
$K; end=\$(( \$(date -u +%s) + $W1 ))
while [ \$(date -u +%s) -lt \$end ]; do
  echo "\$(date -u +%s) ep=\$(kubectl -n \$N get endpointslices -l kubernetes.io/service-name=hope-vllm-asr -o jsonpath='{range .items[*].endpoints[*]}{.addresses[0]}:{.conditions.ready} {end}' 2>/dev/null)"
  sleep 5
done
EOF
( /root/gx.sh 611 $(( W1 + 60 )) < $D/watch.sh > $D/watch.txt 2>&1 ) & WPID=$!
ev "load-start"
( sleep $KAT
  if [ "$MODE" = vm ]; then ev "kill qm-stop $VMID"; qm stop $VMID >> $D/events.log 2>&1; ev "killed"; sleep $DOWN_S; ev "qm-start $VMID"; qm start $VMID >> $D/events.log 2>&1; ev "started"
  else ev "kill pod $TARGET"; echo "$K; kubectl -n \$N delete pod -l app=hope-vllm-asr-$TARGET --wait=false" | /root/gx.sh 611 60 >> $D/events.log 2>&1; ev "killed"; fi ) & KPID=$!
echo "cd /opt/loadgen; set -a; . /root/lab-secrets/loadgen.env; set +a; export HOPE_API_URL=http://api.hope.invalid HOPE_STT_AGENT_SLUG=lab-realtime-transcription-vllm; rm -rf results/e1-$R; timeout 1500 /opt/node/bin/node stt-concurrency.mjs --audio-dir speech --n $NS --duration-s $DUR --stagger-ms $ST --cooldown-s 0 --out /opt/loadgen/results/e1-$R 2>&1 | tail -n 8" | /root/gx.sh 630 1600 > $D/driver.txt 2>&1
ev "load-end"; wait $KPID 2>/dev/null || true
echo "cat /opt/loadgen/results/e1-$R/report.json" | /root/gx.sh 630 60 > $D/report.json 2>/dev/null
wait $WPID 2>/dev/null || true
T0=$(awk '/load-start/{print $1}' $D/events.log | tail -n 1); T1=$(awk '/load-end/{print $1}' $D/events.log | tail -n 1); TK=$(awk '/ kill /{print $1}' $D/events.log | tail -n 1)
# back Ready = first watcher sample after the kill at which two endpoints are ready AGAIN, after at least one sample with
# fewer than two (a hard node loss keeps the dead endpoint ready:true for ~40-50 s, so "two ready" right after the kill
# is the dead one still listed, caveat #67). TD = first sample with fewer than two ready.
TD=$(awk -v tk=$TK '$1 ~ /^[0-9]+$/ && $1>=tk { n=gsub(/:true/,":true"); if (n<2) {print $1; exit} }' $D/watch.txt); TD=${TD:-$T1}
TR=$(awk -v td=$TD '$1 ~ /^[0-9]+$/ && $1>td { n=gsub(/:true/,":true"); if (n>=2) {print $1; exit} }' $D/watch.txt); TR=${TR:-$T1}
ev "endpoint not-ready after $(( TD - TK )) s"
ev "windows T0=$T0 TK=$TK TR=$TR T1=$T1 recovery_s=$(( TR - TK ))"
V='service=~"hope-vllm-asr-gpu.*"'
for w in "pre $TK $(( TK - T0 ))" "outage $TR $(( TR - TK ))" "post $T1 $(( T1 - TR ))"; do set -- $w
  [ "$3" -gt 0 ] || continue
  echo "python3 /root/hope-prom.py --at $2 'sum by (service) (increase(vllm:e2e_request_latency_seconds_count{$V}[${3}s]))' 'histogram_quantile(0.95, sum by (le, service) (rate(vllm:e2e_request_latency_seconds_bucket{$V}[${3}s])))' 'histogram_quantile(0.95, sum by (le) (rate(stt_streaming_inference_latency_seconds_bucket[${3}s])))'" | /root/gx.sh 610 120 | sed "s/^/[$1] /" >> $D/prom.txt 2>&1
done
echo "$K; kubectl -n \$N logs deploy/hope-stt -c stt --since=$(( T1 - T0 + 120 ))s 2>/dev/null > /tmp/stt-fo.log; wc -l < /tmp/stt-fo.log | sed 's/^/stt-log-lines /'
grep -iE 'vllm' /tmp/stt-fo.log | grep -iE '\"level\":\"(warn|warning|error)\"' | python3 -c 'import sys,json,collections; c=collections.Counter()
for l in sys.stdin:
  try: c[json.loads(l).get(\"message\",\"?\")]+=1
  except Exception: c[\"unparsed\"]+=1
print(\"stt-vllm-warn/error\", dict(c))'
grep -c 'truncation_suspected' /tmp/stt-fo.log | sed 's/^/truncation_suspected /'; gzip -c /tmp/stt-fo.log > /root/stt-fo-$R.log.gz; echo kept /root/stt-fo-$R.log.gz on lab-srv-2" | /root/gx.sh 611 180 >> $D/events.log 2>&1
(echo "Q_END=$T1 Q_WIN=$(( (T1-T0)/60 + 1 ))m"; cat /root/etcd-control.sh) | /root/gx.sh 611 60 > $D/etcd.txt 2>/dev/null
pvesm status | grep local-lvm > $D/local-lvm.txt
/root/resources-export.sh $D/resources $T0 $T1 | tee -a $D/events.log   # OD-W7-17, after the window
ev "done window=$(( T1 - T0 ))s"

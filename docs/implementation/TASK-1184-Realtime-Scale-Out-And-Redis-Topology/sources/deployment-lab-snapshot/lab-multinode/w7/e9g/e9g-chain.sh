#!/bin/bash
# TASK-1184 3329635 CHECK (2026-11-25, sha-6dee185f): e9stt2-chain.sh with e9g-keda.yaml (gated stt-latency), one load group 48 x 900 s
# that ends all at once (the mass stop), a 900 s post-stop watch, and e9g-qsamp.sh (gated + ungated query, p95, live, spec every 15 s).
# Pass: no scale-up after live sessions reach 0. Informative only if the ungated query reads > 0 after the stop.
# TASK-1184 E-9 STT DRAIN RETEST (pve-node1; orchestrator 2026-11-24 after hope-v2 13a57b65d). Real ASR on the 2 lab GPUs (OD-W7-48).
# Differences from e9stt-chain.sh: ScaledObject e9stt2-keda.yaml (step-up latency trigger, w8c 4794699); STT image pre-pulled on
# lab-cpu-1..4; load gA 32 x 1800 s at T0, then (once 4/4 Ready, at most +600 s) gL 16 x 3600 s, so the long sessions spread over all
# 4 pods and the step 48 -> 16 at ~+1800 s lets slots ask for 2 while gL is live (>= 1500 s). Pass: a pod drains with sessions on it,
# every session resumes, 0 gaps/dups. STOP also on InferenceAtCapacityCeiling firing from step-down + 600 s on (it fires at >= 32 live
# sessions on these pools, measured in e9stt, so before that it is recorded, not a stop: deviation stated in the results).
#  setup : save hope-stt (env STT_SYNTHETIC_ASR, affinity) + its CPU HPA; nvidia-smi on lab-gpu-1/2; fleet cap stt.capacity.maxStreams=56;
#          one JSON patch: drop STT_SYNTHETIC_ASR (real ASR) + widen affinity to lab-cpu-1..4; CPU HPA deleted; e9stt-keda.yaml applied.
#  run   : 300 s idle baseline; T0; g1 16 x 3600 s at T0, g2 16 x 2400 s at +300, g3 16 x 1200 s at +600 (peak 48). fstrim every 600 s.
#          STOP rules: local-lvm >= 88 % or Valkey >= 70 % of maxmemory -> stop the probes, record.
#  after : wait for spec 2 (<= WAIT_S), settle 120 s, collect, restore everything (synthetic engine, affinity, HPA 2/2, cap 0), nvidia-smi.
set -uo pipefail
RUN=${RUN:-e9g}; WAIT_S=${WAIT_S:-3600}; TRIM_EVERY=600;  DIR=/root/e4/$RUN; mkdir -p $DIR; K='export KUBECONFIG=/etc/rancher/k3s/k3s.yaml'
PR=e4-probe-e9.mjs; AGENT=lab-realtime-transcription-vllm; AUDIO=speech/speech-0.wav
log() { echo "$(date -u +%T) $*" | tee -a /root/e9g-changes.log $DIR/run.log; }
kc() { echo "$K; $1" | /root/gx.sh 610 ${2:-120} | grep -v '^\[exit' || true; }
probe() { echo "systemctl reset-failed e4probe-$1 >/dev/null 2>&1; rm -rf /opt/loadgen/results/e4-$1; systemd-run --quiet --collect --unit=e4probe-$1 --working-directory=/opt/loadgen /bin/bash -c 'set -a; . /root/lab-secrets/loadgen.env; set +a; export HOPE_API_URL=http://api.hope.invalid HOPE_STT_AGENT_SLUG=$AGENT; exec /opt/node/bin/node $PR --n $2 --duration-s $3 --hold-s 0 --stagger-ms 6000 --log-all --out /opt/loadgen/results/e4-$1 --audio $AUDIO > /opt/loadgen/results/e4-$1.log 2>&1'" | /root/gx.sh 630 30 >/dev/null; log "probe $1 started: n=$2 duration=$3 s"; }
running() { echo "for u in $*; do systemctl is-active -q e4probe-\$u && echo \$u; done" | /root/gx.sh 630 15 | grep -v '^\[exit' || true; }
spec() { kc "kubectl -n hope-v2 get deploy hope-stt -o jsonpath='{.spec.replicas}'" 30 | tr -d '\n'; }
icc() { kc "kubectl -n hope-v2 exec deploy/prometheus -- wget -qO- 'http://127.0.0.1:9090/api/v1/query?query=count(ALERTS%7Balertname%3D%22InferenceAtCapacityCeiling%22%2Calertstate%3D%22firing%22%7D)' | jq -r '.data.result[0].value[1] // 0'" 30 | tr -d '\n'; }
ready() { kc "kubectl -n hope-v2 get deploy hope-stt -o jsonpath='{.status.readyReplicas}'" 30 | tr -d '\n'; }
valkey() { kc "kubectl -n hope-v2 exec deploy/prometheus -- wget -qO- 'http://127.0.0.1:9090/api/v1/query?query=max(redis_memory_used_bytes)%2Fmax(redis_memory_max_bytes)*100' | jq -r '.data.result[0].value[1]|tonumber|floor'" 30 | tr -d '\n'; }
gpus() { for v in 624 625; do echo "nvidia-smi --query-gpu=name,memory.used,memory.total,utilization.gpu --format=csv,noheader; nvidia-smi --query-compute-apps=pid,process_name,used_memory --format=csv,noheader" | /root/gx.sh $v 30 | grep -v '^\[exit' | sed "s/^/vm$v /"; done; }
LVM_ONLY=1 /root/quiet.sh || { log "STOP local-lvm >= 88 %, not starting"; exit 1; }
log "E-9 STT start RUN=$RUN WAIT_S=$WAIT_S"
( sha256sum /root/e9stt2-chain.sh | sed 's#/root/##'; echo 'sha256sum /root/e9stt2-sampler.sh /root/e9g-keda.yaml' | /root/gx.sh 610 20 | grep -v exit ) > $DIR/setup.txt
IMG=$(kc "kubectl -n hope-v2 get deploy hope-stt -o jsonpath='{.spec.template.spec.containers[0].image}'" 20 | tr -d '\n')
for v in 620 621 622 623; do echo "k3s crictl inspecti -q $IMG >/dev/null 2>&1 && echo present || { k3s crictl pull $IMG >/dev/null 2>&1 && echo pulled || echo PULL-FAILED; }; hostname" | /root/gx.sh $v 900 | grep -v '^\[exit' | tr '\n' ' ' | sed "s/^/prepull vm$v: /" | tee -a $DIR/run.log; echo | tee -a $DIR/run.log; done
grep -q PULL-FAILED $DIR/run.log && { log "STOP pre-pull failed"; exit 1; }
for v in 620 621 622 623; do echo 'fstrim -a >/dev/null 2>&1' | /root/gx.sh $v 300 >/dev/null 2>&1 || true; done
gpus | tee $DIR/gpu-before.txt
kc "kubectl -n hope-v2 get deploy hope-stt -o json > /root/e9g-deploy.saved.json; kubectl -n hope-v2 get hpa hope-stt -o json | jq 'del(.metadata.resourceVersion,.metadata.uid,.metadata.creationTimestamp,.metadata.managedFields,.metadata.generation,.status)' > /root/e9g-hpa.saved.json; jq -c '.spec.template.spec.containers[0].env | to_entries[] | select(.value.name==\"STT_SYNTHETIC_ASR\")' /root/e9g-deploy.saved.json" 30 | tee -a $DIR/run.log
kc "python3 /root/e10-setting.py stt.capacity.maxStreams 56" 90 | tee -a $DIR/run.log
IDX=$(kc "jq '.spec.template.spec.containers[0].env | map(.name) | index(\"STT_SYNTHETIC_ASR\")' /root/e9g-deploy.saved.json" 20 | tr -d '\n')
log "setup: real ASR (remove env[$IDX] STT_SYNTHETIC_ASR) + affinity lab-cpu-1..4 + CPU HPA deleted"
kc "kubectl -n hope-v2 delete hpa hope-stt --ignore-not-found; kubectl -n hope-v2 patch deploy hope-stt --type json -p '[{\"op\":\"test\",\"path\":\"/spec/template/spec/containers/0/env/$IDX/name\",\"value\":\"STT_SYNTHETIC_ASR\"},{\"op\":\"remove\",\"path\":\"/spec/template/spec/containers/0/env/$IDX\"},{\"op\":\"replace\",\"path\":\"/spec/template/spec/affinity/nodeAffinity/requiredDuringSchedulingIgnoredDuringExecution/nodeSelectorTerms/0/matchExpressions/0/values\",\"value\":[\"lab-cpu-1\",\"lab-cpu-2\",\"lab-cpu-3\",\"lab-cpu-4\"]}]'; kubectl -n hope-v2 rollout status deploy/hope-stt --timeout=900s | tail -1; kubectl -n hope-v2 get deploy hope-stt -o json | jq -c '[(.spec.template.spec.containers[0].env|map(.name)|index(\"STT_SYNTHETIC_ASR\")), .spec.template.spec.affinity.nodeAffinity.requiredDuringSchedulingIgnoredDuringExecution.nodeSelectorTerms[0].matchExpressions[0].values, .spec.replicas]'" 960 | tee -a $DIR/run.log
kc "kubectl apply -f /root/e9g-keda.yaml 2>&1 | tail -3" 30 | tee -a $DIR/run.log
for i in $(seq 1 40); do r=$(kc "kubectl -n hope-v2 get scaledobject hope-stt -o jsonpath='{.status.conditions[?(@.type==\"Ready\")].status}'" 20); [ "$r" = True ] && break; sleep 5; done
echo "systemctl reset-failed e9sttsamp >/dev/null 2>&1; rm -rf /root/e9stt2-sampler.txt /root/e9stt2-logs; systemd-run --quiet --collect --unit=e9sttsamp /root/e9stt2-sampler.sh /root/e9stt2-sampler.txt 14400 /root/e9stt2-logs" | /root/gx.sh 610 30 >/dev/null
log "ScaledObject hope-stt Ready=$r spec=$(spec); sampler started; 300 s baseline"; sleep 300
kc "kubectl -n hope-v2 get hpa keda-hpa-hope-stt -o yaml" 30 > $DIR/baseline-hpa.txt
LVM_ONLY=1 /root/quiet.sh || { log "STOP local-lvm >= 88 % before load"; exit 1; }
T0=$(date +%s); echo $T0 > $DIR/t0.txt; log "T0=$T0 valkey=$(valkey)%"
probe $RUN-gA 48 900; TL=$(date +%s)
echo "systemctl reset-failed e9gq >/dev/null 2>&1; systemd-run --quiet --collect --unit=e9gq /root/e9g-qsamp.sh /root/e9g-qsamp.tsv 5400" | /root/gx.sh 610 30 >/dev/null; log "query sampler started"
LT=$(date +%s); STOPPED=0; STEP=$(( T0 + 99999 ))
while [ -n "$(running $RUN-gA)" ]; do
  if [ $(( $(date +%s) - LT )) -ge $TRIM_EVERY ]; then LT=$(date +%s); for v in 610 611 612 620 621 622 623 630; do echo 'fstrim -a >/dev/null 2>&1' | /root/gx.sh $v 300 >/dev/null 2>&1 || true; done; log "fstrim lab VMs: $(pvesm status | awk '$1=="local-lvm"{print $7}') valkey=$(valkey)% spec=$(spec)"; fi
  vk=$(valkey); if [ -n "$vk" ] && [ "$vk" -ge 70 ] 2>/dev/null; then log "STOP Valkey ${vk}% >= 70: stopping probes"; STOPPED=1; echo "systemctl stop e4probe-$RUN-gA e4probe-$RUN-gL" | /root/gx.sh 630 30 >/dev/null; break; fi
  ic=$(icc); if [ "${ic:-0}" != 0 ]; then if [ $(date +%s) -ge $STEP ]; then log "STOP InferenceAtCapacityCeiling firing after the step-down: stopping probes"; STOPPED=1; echo "systemctl stop e4probe-$RUN-gA e4probe-$RUN-gL" | /root/gx.sh 630 30 >/dev/null; break; else [ "${ICL:-0}" = 0 ] && log "InferenceAtCapacityCeiling firing at +$(( $(date +%s) - T0 )) s (before step-down: recorded, not a stop)"; fi; fi; ICL=${ic:-0}
  LVM_ONLY=1 /root/quiet.sh >/dev/null || { log "STOP local-lvm >= 88 %: stopping probes"; STOPPED=1; echo "systemctl stop e4probe-$RUN-gA e4probe-$RUN-gL" | /root/gx.sh 630 30 >/dev/null; break; }
  sleep 60
done
log "probes done (mass stop: all 48 end together) at +$(( $(date +%s) - T0 )) s, spec=$(spec), stopped=$STOPPED"; TS=$(date +%s); echo $TS > $DIR/tstop.txt
log "post-stop watch 900 s (gate check)"; sleep 900; log "post-stop watch done: spec=$(spec)"
for i in $(seq 1 $(( WAIT_S / 30 ))); do [ "$(spec)" = 2 ] && break; sleep 30; done
log "settle: spec=$(spec) at +$(( $(date +%s) - T0 )) s"; sleep 120
echo "systemctl stop e9gq; sleep 1; cat /root/e9g-qsamp.tsv" | /root/gx.sh 610 60 | grep -v '^\[exit' > $DIR/qsamp.tsv
echo "systemctl stop e9sttsamp; sleep 2; cat /root/e9stt2-sampler.txt" | /root/gx.sh 610 60 | grep -v '^\[exit' > $DIR/sampler.txt
echo "cd /root && tar czf - e9stt2-logs | base64 -w0" | /root/gx.sh 610 120 | grep -v '^\[exit' | tr -d '\n' | base64 -d > $DIR/stt-logs.tgz || true
for g in $RUN-gA; do echo "gzip -c /opt/loadgen/results/e4-$g/probe.json | base64 -w0" | /root/gx.sh 630 300 | grep -v '^\[exit' | tr -d '\n' | base64 -d > $DIR/$g-probe.json.gz 2>/dev/null || true; echo "cat /opt/loadgen/results/e4-$g.log" | /root/gx.sh 630 30 | grep -v '^\[exit' > $DIR/$g-probe.log || true; done
kc "kubectl -n hope-v2 get hpa keda-hpa-hope-stt -o yaml; kubectl -n hope-v2 describe hpa keda-hpa-hope-stt | sed -n '/Events/,\$p'; kubectl -n hope-v2 get scaledobject hope-stt -o yaml" 30 > $DIR/hpa-scaledobject.txt || true
kc "kubectl -n hope-v2 get events --sort-by=.lastTimestamp | grep -E 'hope-stt|keda' | tail -200" 30 > $DIR/events.txt || true
for g in $RUN-gA; do log "$g $(tail -1 $DIR/$g-probe.log | cut -c1-140)"; done
# --- restore: synthetic engine + affinity (saved), CPU HPA, fleet cap 0
log "restore"
kc "kubectl -n hope-v2 delete scaledobject hope-stt --wait=true; sleep 10; E=\$(jq -c '.spec.template.spec.containers[0].env[] | select(.name==\"STT_SYNTHETIC_ASR\")' /root/e9g-deploy.saved.json); A=\$(jq -c '.spec.template.spec.affinity.nodeAffinity.requiredDuringSchedulingIgnoredDuringExecution.nodeSelectorTerms[0].matchExpressions[0].values' /root/e9g-deploy.saved.json); kubectl -n hope-v2 patch deploy hope-stt --type json -p \"[{\\\"op\\\":\\\"add\\\",\\\"path\\\":\\\"/spec/template/spec/containers/0/env/-\\\",\\\"value\\\":\$E},{\\\"op\\\":\\\"replace\\\",\\\"path\\\":\\\"/spec/template/spec/affinity/nodeAffinity/requiredDuringSchedulingIgnoredDuringExecution/nodeSelectorTerms/0/matchExpressions/0/values\\\",\\\"value\\\":\$A}]\"; kubectl apply -f /root/e9g-hpa.saved.json 2>&1 | tail -1; kubectl -n hope-v2 scale deploy/hope-stt --replicas=2; kubectl -n hope-v2 rollout status deploy/hope-stt --timeout=900s | tail -1; kubectl -n hope-v2 get deploy hope-stt -o json | jq -c '[(.spec.template.spec.containers[0].env[]|select(.name==\"STT_SYNTHETIC_ASR\")|.value), .spec.template.spec.affinity.nodeAffinity.requiredDuringSchedulingIgnoredDuringExecution.nodeSelectorTerms[0].matchExpressions[0].values, .spec.replicas]'; kubectl -n hope-v2 get hpa hope-stt --no-headers" 960 | tee -a $DIR/run.log
kc "python3 /root/e10-setting.py stt.capacity.maxStreams 0" 90 | tee -a $DIR/run.log
gpus | tee $DIR/gpu-after.txt
log "E9STT-DONE local-lvm $(pvesm status | awk '$1=="local-lvm"{print $7}')"

#!/bin/bash
# TASK-1184 E-9 r3b (orchestrator 2026-11-24): validate the scale-down fix of deployment w8c f811949 — gateway memory
# request 1Gi -> 1536Mi — that r3 needed (idle working set ~573Mi = 56 % of 1Gi held 3 pods: ceil(3 x 56/80) = 3).
# Runs on pve-node1 AFTER e9-chain.sh restored Profile S.
#   1. capacity: node allocatable vs requested memory, with 4 x 1536Mi hope-api in mind (recorded, not enforced)
#   2. hope-api request 1536Mi, 3 replicas, CPU HPA deleted (no autoscaler while warming)
#   3. warm: WARM_N sessions for WARM_S s (synthetic STT), so the heap carries post-load retention like r3's idle
#   4. idle IDLE_S s, then the SHIPPED ScaledObject with ONE change: scaleDown stabilizationWindowSeconds 1800 -> 300
#      (e9-keda-r3b.yaml; shortened for this check only); observe OBS_S s: spec, HPA memory metric, per-pod working set.
#      Pass = HPA memory metric ~37 % and spec 3 -> 2 by the end of the window.
#   5. restore Profile S: ScaledObject deleted, request 512Mi, saved CPU HPA 1/1, PDB minAvailable 0 (lab-w7).
set -euo pipefail
WARM_N=${WARM_N:-60}; WARM_S=${WARM_S:-900}; IDLE_S=${IDLE_S:-180}; OBS_S=${OBS_S:-1200}; RUN=e9r3b; DIR=/root/e4/$RUN; mkdir -p $DIR
PR=e4-probe-e9.mjs; AGENT=lab-realtime-transcription-vllm; AUDIO=speech/speech-0.wav; K='export KUBECONFIG=/etc/rancher/k3s/k3s.yaml'
log() { echo "$(date -u +%T) $*" | tee -a /root/e9-changes.log $DIR/run.log; }
kc() { echo "$K; $1" | /root/gx.sh 610 ${2:-120} | grep -v '^\[exit' || true; }
hpaline() { kc "kubectl -n hope-v2 get deploy hope-api -o jsonpath='{.spec.replicas}'; echo -n ' '; kubectl -n hope-v2 get hpa keda-hpa-hope-api -o json 2>/dev/null | jq -c '[.status.currentReplicas, .status.desiredReplicas, [.status.currentMetrics[]? | (.external.metric.name // .resource.name) + \"=\" + ((.external.current.averageValue // .external.current.value // (.resource.current.averageUtilization|tostring)) // \"?\")]]'; kubectl -n hope-v2 get --raw /apis/metrics.k8s.io/v1beta1/namespaces/hope-v2/pods | jq -r '[.items[] | select(.metadata.name|startswith(\"hope-api-\")) | .metadata.name[-5:] + \"=\" + (.containers[] | select(.name==\"api\") | .usage.memory)] | join(\" \")'" 30 | tr '\n' ' '; }
LVM_ONLY=1 /root/quiet.sh || { log "r3b: local-lvm >= 88 %, not starting"; exit 1; }
log "E-9 r3b start: WARM_N=$WARM_N WARM_S=$WARM_S IDLE_S=$IDLE_S OBS_S=$OBS_S"
( sha256sum /root/e9-r3b.sh | sed 's#/root/##'; echo 'sha256sum /root/e9-keda-r3b.yaml' | /root/gx.sh 610 20 | grep -v exit ) > $DIR/setup.txt
kc "kubectl -n hope-v2 get hpa hope-api -o json | jq 'del(.metadata.resourceVersion, .metadata.uid, .metadata.creationTimestamp, .metadata.managedFields, .metadata.generation, .status)' > /root/e9-hpa-hope-api.saved.json; kubectl describe nodes | grep -E '^Name:|^  memory|Allocated' ; kubectl get nodes -o custom-columns=N:.metadata.name,ALLOC:.status.allocatable.memory --no-headers" 60 > $DIR/capacity-before.txt
# 2
kc "kubectl -n hope-v2 delete hpa hope-api --ignore-not-found; kubectl -n hope-v2 set resources deploy/hope-api -c api --requests=memory=1536Mi; kubectl -n hope-v2 scale deploy/hope-api --replicas=3; kubectl -n hope-v2 rollout status deploy/hope-api --timeout=600s | tail -1; kubectl -n hope-v2 get deploy hope-api -o jsonpath='{.spec.replicas} {.spec.template.spec.containers[0].resources}'; echo; kubectl -n hope-v2 get pod -l app=hope-api -o wide --no-headers | awk '{print \$1, \$3, \$7}'" 700 | tee -a $DIR/run.log
kc "kubectl describe nodes | grep -E '^Name:|^  memory'" 60 > $DIR/capacity-3x1536.txt
echo "systemctl stop e9samp e9mem >/dev/null 2>&1; systemctl reset-failed e9samp e9mem >/dev/null 2>&1; rm -rf /root/e9-sampler.txt /root/e9-logs /root/e9r3b-mem.txt; systemd-run --quiet --collect --unit=e9samp /root/e9-sampler.sh /root/e9-sampler.txt 7200 /root/e9-logs; systemd-run --quiet --collect --unit=e9mem /root/e9-mem-sampler.sh /root/e9r3b-mem.txt 7200" | /root/gx.sh 610 30 >/dev/null
log "r3b: 1536Mi x3 up, samplers started; idle-cold: $(hpaline)"
# 3
echo "systemctl reset-failed e4probe-$RUN >/dev/null 2>&1; rm -rf /opt/loadgen/results/e4-$RUN; systemd-run --quiet --collect --unit=e4probe-$RUN --working-directory=/opt/loadgen /bin/bash -c 'set -a; . /root/lab-secrets/loadgen.env; set +a; export HOPE_API_URL=http://api.hope.invalid HOPE_STT_AGENT_SLUG=$AGENT; exec /opt/node/bin/node $PR --n $WARM_N --duration-s $WARM_S --hold-s 0 --stagger-ms 3000 --log-all --out /opt/loadgen/results/e4-$RUN --audio $AUDIO > /opt/loadgen/results/e4-$RUN.log 2>&1'" | /root/gx.sh 630 30 >/dev/null
log "r3b: warm probe started n=$WARM_N duration=$WARM_S"
while echo "systemctl is-active -q e4probe-$RUN && echo up" | /root/gx.sh 630 15 | grep -q up; do
  LVM_ONLY=1 /root/quiet.sh >/dev/null || { log "STOP local-lvm >= 88 %"; echo "systemctl stop e4probe-$RUN" | /root/gx.sh 630 30 >/dev/null; break; }
  sleep 60; echo "+warm $(hpaline)" >> $DIR/obs.txt
done
log "r3b: warm done: $(echo "tail -1 /opt/loadgen/results/e4-$RUN.log" | /root/gx.sh 630 20 | grep -v exit | cut -c1-160)"
for v in 610 611 612 620 621 622 623 630; do echo 'fstrim -a >/dev/null 2>&1' | /root/gx.sh $v 300 >/dev/null 2>&1 || true; done
sleep $IDLE_S
log "r3b: idle-warm before ScaledObject: $(hpaline)"
# 4
kc "kubectl apply --server-side -f /root/e9-keda-r3b.yaml 2>&1 | grep -v -i -E 'conflict|manager|field|resolve|flag|manifest|value|configuration|kubernetes.io|^\\*|^-|^$|Please|See '" 30 | tee -a $DIR/run.log
for i in $(seq 1 40); do r=$(kc "kubectl -n hope-v2 get scaledobject hope-api -o jsonpath='{.status.conditions[?(@.type==\"Ready\")].status}'" 20); [ "$r" = True ] && break; sleep 5; done
T0=$(date +%s); echo $T0 > $DIR/t0.txt; log "r3b: ScaledObject (window 300 s) Ready=$r, observing $OBS_S s"
while [ $(( $(date +%s) - T0 )) -lt $OBS_S ]; do echo "+$(( $(date +%s) - T0 )) $(hpaline)" >> $DIR/obs.txt; sleep 15; done
kc "kubectl -n hope-v2 get hpa keda-hpa-hope-api -o yaml; kubectl -n hope-v2 describe hpa keda-hpa-hope-api | sed -n '/Events/,\$p'" 30 > $DIR/hpa.txt
log "r3b: end: $(hpaline)"
# collect
echo "systemctl stop e9samp e9mem; sleep 2; cat /root/e9-sampler.txt" | /root/gx.sh 610 60 | grep -v '^\[exit' > $DIR/sampler.txt
echo "cat /root/e9r3b-mem.txt" | /root/gx.sh 610 60 | grep -v '^\[exit' > $DIR/mem.txt || true
echo "cd /root && tar czf - e9-logs | base64 -w0" | /root/gx.sh 610 120 | grep -v '^\[exit' | tr -d '\n' | base64 -d > $DIR/gateway-logs.tgz || true
echo "gzip -c /opt/loadgen/results/e4-$RUN/probe.json | base64 -w0" | /root/gx.sh 630 120 | grep -v '^\[exit' | tr -d '\n' | base64 -d > $DIR/probe.json.gz 2>/dev/null || true
echo "cat /opt/loadgen/results/e4-$RUN.log" | /root/gx.sh 630 30 | grep -v '^\[exit' > $DIR/probe.log || true
# 5
kc "kubectl -n hope-v2 delete scaledobject hope-api --wait=true; sleep 10; kubectl -n hope-v2 set resources deploy/hope-api -c api --requests=memory=512Mi; kubectl apply -f /root/e9-hpa-hope-api.saved.json 2>&1 | tail -1; kubectl -n hope-v2 rollout status deploy/hope-api --timeout=600s | tail -1; kubectl -n hope-v2 patch pdb hope-api --type merge --field-manager=lab-w7 -p '{\"spec\":{\"minAvailable\":0}}'; kubectl -n hope-v2 get hpa hope-api --no-headers; kubectl -n hope-v2 get deploy hope-api -o jsonpath='{.spec.replicas} {.spec.template.spec.containers[0].resources}'" 700 | tee -a $DIR/run.log
log "E9R3B-DONE local-lvm $(pvesm status | awk '$1=="local-lvm"{print $7}')"

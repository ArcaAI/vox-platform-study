#!/bin/bash
# TASK-1184 E-9 autoscale up/down (AC-7, plan row E-9: ramp 0 -> 100 -> 0 sessions, KEDA on), 2026-11-24. Runs on pve-node1.
# AC-7: load past the per-pod session target scales the gateway out on the session/latency signal; scale-down never cuts a
# live session (a removed pod drains: sockets closed 1012, the client resumes on a peer).
# Lab is Profile S; this applies Profile M's gateway KEDA objects by hand (w7/e9-keda-*.yaml, rendered from overlays/profile-m)
# after the keda-operator RBAC fix (OD-W7-36b: the RoleBinding keda-operator in hope-v2 was missing, so its caches never synced).
#   phase 0  (no load): ScaledObject as shipped (memory trigger on) for P0_S s, to measure what the triggers ask for at idle.
#            Then the ScaledObject is deleted, the gateway set back to 2 by hand, and the ramp variant applied.
#   ramp     ScaledObject e9-keda-ramp.yaml (sessions 20/pod, write p95 0.1 s, CPU 75 %; min 2, max 4; up 2 pods/60 s, down
#            30 min window then 1 pod/600 s — the shipped behaviour, unchanged). Probe groups (e4-probe-e9.mjs, speech-0.wav,
#            agent lab-realtime-transcription-vllm, stagger 6 s):
#              G1 n=30 from +0 s, 6 420 s each (ends ~+107-110 min)
#              G2 n=20 from +180 s, 3 720 s each (ends ~+65-67 min)
#              G3 n=50 from +300 s, 1 200 s each (ends ~+25-30 min)
#            -> 0..100 sessions by +10 min, 100 until +25, 50 until +65, 30 until +110, then 0. Expected: 2 -> 4 on the way up;
#            4 -> 3 about 30 min after the drop to 50 (live sessions on the removed pod), 3 -> 2 about 30 min after the drop to 30.
#   after    wait for all probes and spec replicas = 2 (at most WAIT_S), collect, then restore Profile S: ScaledObject deleted,
#            the saved CPU HPA hope-api (1/1) re-applied. RBAC + NetworkPolicy stay (they only let the operator run).
# r2 (2026-11-24): RUN names the evidence dir (/root/e4/$RUN); SKIP_P0=1 skips phase 0 (measured in r1) and goes straight to the
# ramp variant; TRIM_EVERY (s, default 600) runs fstrim on the lab VMs during the ramp, because thin-volume churn (Valkey/Prometheus
# data, image pulls) only returns to local-lvm on fstrim and r1 hit the 88 % guard at +617 s.
# r3 (2026-11-24): AGENT/AUDIO choose the probe agent and audio (r3: realtime-transcription-en + audio/synthetic-0.wav on the
# synthetic STT engine); KEDA_FILE the ScaledObject for the ramp (r3: e9-keda-shipped.yaml, memory trigger ON); MEM_REQ, if set,
# sets hope-api's memory request before the ramp (r3: 1Gi = the deployment fix) and restores 512Mi at the end.
# usage: e9-chain.sh   (env P0_S=180 WAIT_S=2700 RUN=e9 SKIP_P0=0 TRIM_EVERY=600 AGENT AUDIO KEDA_FILE MEM_REQ)
set -euo pipefail
P0_S=${P0_S:-180}; WAIT_S=${WAIT_S:-2700}; PR=e4-probe-e9.mjs; K='export KUBECONFIG=/etc/rancher/k3s/k3s.yaml'
AGENT=${AGENT:-lab-realtime-transcription-vllm}; AUDIO=${AUDIO:-speech/speech-0.wav}; KEDA_FILE=${KEDA_FILE:-e9-keda-ramp.yaml}; MEM_REQ=${MEM_REQ:-}; RUN=${RUN:-e9}; SKIP_P0=${SKIP_P0:-0}; TRIM_EVERY=${TRIM_EVERY:-600}; DIR=/root/e4/$RUN; mkdir -p $DIR
log() { echo "$(date -u +%T) $*" | tee -a /root/e9-changes.log; }
kc() { echo "$K; $1" | /root/gx.sh 610 ${2:-120} | grep -v '^\[exit' || true; }
probe() { # name n duration_s
  echo "systemctl reset-failed e4probe-$1 >/dev/null 2>&1; rm -rf /opt/loadgen/results/e4-$1; systemd-run --quiet --collect --unit=e4probe-$1 --working-directory=/opt/loadgen /bin/bash -c 'set -a; . /root/lab-secrets/loadgen.env; set +a; export HOPE_API_URL=http://api.hope.invalid HOPE_STT_AGENT_SLUG=$AGENT; exec /opt/node/bin/node $PR --n $2 --duration-s $3 --hold-s 0 --stagger-ms 6000 --log-all --out /opt/loadgen/results/e4-$1 --audio $AUDIO > /opt/loadgen/results/e4-$1.log 2>&1'" | /root/gx.sh 630 30 >/dev/null
  log "probe $1 started: n=$2 duration=$3 s"; }
running() { echo "for u in $*; do systemctl is-active -q e4probe-\$u && echo \$u; done" | /root/gx.sh 630 15 | grep -v '^\[exit' || true; }
spec() { kc "kubectl -n hope-v2 get deploy hope-api -o jsonpath='{.spec.replicas}'" 30; }

log "E-9 start: P0_S=$P0_S WAIT_S=$WAIT_S"
LVM_ONLY=1 /root/quiet.sh
( echo "## scripts (sha256)"; sha256sum /root/e9-chain.sh | sed 's#/root/##'; echo 'sha256sum /root/e9-sampler.sh /root/e9-keda-shipped.yaml /root/e9-keda-ramp.yaml' | /root/gx.sh 610 20 | grep -v exit; echo "## host: $(pvesm status | awk '$1=="local-lvm"{print "local-lvm", $7}')" ) > $DIR/setup.txt
kc "kubectl -n hope-v2 get hpa hope-api -o json | jq 'del(.metadata.resourceVersion, .metadata.uid, .metadata.creationTimestamp, .metadata.managedFields, .metadata.generation, .status)' > /root/e9-hpa-hope-api.saved.json; kubectl -n hope-v2 get pod -l 'app in (hope-api,hope-stt,hope-redis)' -o wide --no-headers | awk '{print \$1, \$6, \$7}'" 30 | tee $DIR/pods-before.txt

# --- KEDA operator: RBAC/NetworkPolicy + shipped ScaledObject, operator restarted with its rights
if [ "$SKIP_P0" != 1 ]; then
kc "kubectl -n hope-v2 delete hpa hope-api; kubectl apply --server-side -f /root/e9-keda-shipped.yaml; kubectl -n keda delete pod --field-selector=status.phase!=Running -l app=keda-operator --ignore-not-found; kubectl -n keda delete pod --field-selector=status.phase!=Running -l app=keda-operator-metrics-apiserver --ignore-not-found; kubectl -n keda rollout restart deploy/keda-operator; kubectl -n keda rollout status deploy/keda-operator --timeout=300s | tail -1" 400 | tee -a /root/e9-changes.log
for i in $(seq 1 40); do r=$(kc "kubectl -n hope-v2 get scaledobject hope-api -o jsonpath='{.status.conditions[?(@.type==\"Ready\")].status}'" 20); [ "$r" = True ] && break; sleep 5; done
log "phase0 ScaledObject Ready=$r"
echo "systemctl reset-failed e9samp >/dev/null 2>&1; rm -rf /root/e9-sampler.txt /root/e9-logs; systemd-run --quiet --collect --unit=e9samp /root/e9-sampler.sh /root/e9-sampler.txt 14400 /root/e9-logs" | /root/gx.sh 610 30 >/dev/null
log "phase0: sampler started, observing $P0_S s with no load"
sleep $P0_S
kc "kubectl -n hope-v2 get hpa keda-hpa-hope-api -o yaml; kubectl -n hope-v2 describe hpa keda-hpa-hope-api | sed -n '/Events/,\$p'" 30 > $DIR/phase0-hpa.txt
log "phase0 end: spec=$(spec) hpa: $(grep -E 'desiredReplicas|currentReplicas' $DIR/phase0-hpa.txt | tr -s ' ' | tr '\n' ' ')"

# --- ramp variant, from 2 gateways
kc "kubectl -n hope-v2 delete scaledobject hope-api --wait=true; sleep 10; kubectl -n hope-v2 get hpa keda-hpa-hope-api 2>&1 | tail -1; kubectl -n hope-v2 scale deploy/hope-api --replicas=2; kubectl -n hope-v2 rollout status deploy/hope-api --timeout=300s | tail -1" 400 | tee -a /root/e9-changes.log
sleep 30
else
  [ -n "$MEM_REQ" ] && kc "kubectl -n hope-v2 set resources deploy/hope-api -c api --requests=memory=$MEM_REQ" 30 | tee -a /root/e9-changes.log
  kc "kubectl -n hope-v2 delete hpa hope-api --ignore-not-found; kubectl -n hope-v2 scale deploy/hope-api --replicas=2; kubectl -n hope-v2 rollout status deploy/hope-api --timeout=300s | tail -1" 400 | tee -a /root/e9-changes.log
  echo "systemctl reset-failed e9samp >/dev/null 2>&1; rm -rf /root/e9-sampler.txt /root/e9-logs; systemd-run --quiet --collect --unit=e9samp /root/e9-sampler.sh /root/e9-sampler.txt 14400 /root/e9-logs" | /root/gx.sh 610 30 >/dev/null
  log "phase 0 skipped (SKIP_P0=1); sampler started"
fi
kc "kubectl apply --server-side -f /root/$KEDA_FILE 2>&1 | grep -v -i -E 'conflict|manager|field|resolve|flag|manifest|value|configuration|kubernetes.io|^\\*|^-|^$|Please|See '" 30 | tee -a /root/e9-changes.log
for i in $(seq 1 40); do r=$(kc "kubectl -n hope-v2 get scaledobject hope-api -o jsonpath='{.status.conditions[?(@.type==\"Ready\")].status}'" 20); [ "$r" = True ] && break; sleep 5; done
log "ramp ScaledObject Ready=$r spec=$(spec)"; sleep 60
LVM_ONLY=1 /root/quiet.sh
T0=$(date +%s); echo $T0 > $DIR/t0.txt; log "ramp T0=$T0"
probe $RUN-g1 30 6420; sleep 180
probe $RUN-g2 20 3720; sleep 120
probe $RUN-g3 50 1200
LT=$T0
while [ -n "$(running $RUN-g1 $RUN-g2 $RUN-g3)" ]; do
  if [ $(( $(date +%s) - LT )) -ge $TRIM_EVERY ]; then LT=$(date +%s); for v in 610 611 612 620 621 622 623 630; do echo 'fstrim -a >/dev/null 2>&1' | /root/gx.sh $v 300 >/dev/null 2>&1 || true; done; log "fstrim lab VMs: $(pvesm status | awk '$1=="local-lvm"{print $7}')"; fi
  LVM_ONLY=1 /root/quiet.sh >/dev/null || { log "STOP local-lvm >= 88 %: stopping probes"; echo "systemctl stop e4probe-$RUN-g1 e4probe-$RUN-g2 e4probe-$RUN-g3" | /root/gx.sh 630 30 >/dev/null; break; }
  sleep 60
done
log "probes done at +$(( $(date +%s) - T0 )) s, spec=$(spec)"
for i in $(seq 1 $(( WAIT_S / 30 ))); do [ "$(spec)" = 2 ] && break; sleep 30; done
log "settle: spec=$(spec) at +$(( $(date +%s) - T0 )) s"; sleep 120

# --- collect
echo "systemctl stop e9samp; sleep 2; cat /root/e9-sampler.txt" | /root/gx.sh 610 60 | grep -v '^\[exit' > $DIR/sampler.txt
echo "cd /root && tar czf - e9-logs | base64 -w0" | /root/gx.sh 610 120 | grep -v '^\[exit' | tr -d '\n' | base64 -d > $DIR/gateway-logs.tgz || true
for g in $RUN-g1 $RUN-g2 $RUN-g3; do echo "gzip -c /opt/loadgen/results/e4-$g/probe.json | base64 -w0" | /root/gx.sh 630 120 | grep -v '^\[exit' | tr -d '\n' | base64 -d > $DIR/$g-probe.json.gz 2>/dev/null || true; echo "cat /opt/loadgen/results/e4-$g.log" | /root/gx.sh 630 30 | grep -v '^\[exit' > $DIR/$g-probe.log || true; done
kc "kubectl -n hope-v2 get hpa keda-hpa-hope-api -o yaml; kubectl -n hope-v2 describe hpa keda-hpa-hope-api | sed -n '/Events/,\$p'; kubectl -n hope-v2 get scaledobject hope-api -o yaml" 30 > $DIR/ramp-hpa-scaledobject.txt || true
kc "kubectl -n hope-v2 get events --sort-by=.lastTimestamp | grep -E 'hope-api|keda' | tail -200" 30 > $DIR/events.txt || true
kc "kubectl -n keda logs deploy/keda-operator --since=$(( $(date +%s) - T0 + 900 ))s | grep -v -E '^\s' | grep -E 'ERROR|hope-api' | cut -c1-300 | tail -300" 60 > $DIR/keda-operator.txt || true
log "E-9 main: g1 $(tail -1 $DIR/$RUN-g1-probe.log | cut -c1-140)"; log "g2 $(tail -1 $DIR/$RUN-g2-probe.log | cut -c1-140)"; log "g3 $(tail -1 $DIR/$RUN-g3-probe.log | cut -c1-140)"

# --- restore Profile S (CPU HPA 1/1); RBAC + NetworkPolicy stay
[ -n "$MEM_REQ" ] && kc "kubectl -n hope-v2 set resources deploy/hope-api -c api --requests=memory=512Mi" 30 | tee -a /root/e9-changes.log
kc "kubectl -n hope-v2 delete scaledobject hope-api --wait=true; sleep 10; kubectl apply -f /root/e9-hpa-hope-api.saved.json 2>&1 | tail -1; kubectl -n hope-v2 rollout status deploy/hope-api --timeout=600s | tail -1; kubectl -n hope-v2 get hpa" 700 | tee -a /root/e9-changes.log
log "E9-DONE"

#!/bin/bash
# E-16 F3 + F4 (pve-node1), Chaos Mesh NetworkChaos, each object has its own duration as a safety net and is deleted explicitly.
#  F3: partition prometheus <-> ONE hope-stt pod for 480 s, no load. Expect TargetDown{pod} (5m) for that pod only; resolve after.
#  F4: delay 1500 ms (jitter 100 ms) from both hope-stt pods to hope-redis for 840 s under 10 synthetic sessions x 900 s.
#      Expect SttIngestLagHigh (10m); SttAudioXaddSlow must NOT fire. Then wait 15 min for resolve.
set -uo pipefail; D=/root/e4/e16; mkdir -p $D; K='export KUBECONFIG=/etc/rancher/k3s/k3s.yaml'
log() { echo "$(date -u +%T) $*" | tee -a $D/f34.log /root/e16-changes.log; }
kc() { echo "$K; $1" | /root/gx.sh 610 ${2:-120} | grep -v '^\[exit' || true; }
probe() { echo "systemctl reset-failed e4probe-$1 >/dev/null 2>&1; rm -rf /opt/loadgen/results/e4-$1; systemd-run --quiet --collect --unit=e4probe-$1 --working-directory=/opt/loadgen /bin/bash -c 'set -a; . /root/lab-secrets/loadgen.env; set +a; export HOPE_API_URL=http://api.hope.invalid HOPE_STT_AGENT_SLUG=lab-realtime-transcription-vllm; exec /opt/node/bin/node e4-probe-e9.mjs --n $2 --duration-s $3 --hold-s 0 --stagger-ms 3000 --log-all --out /opt/loadgen/results/e4-$1 --audio speech/speech-0.wav > /opt/loadgen/results/e4-$1.log 2>&1'" | /root/gx.sh 630 30 >/dev/null; log "probe $1 n=$2 duration=$3"; }
waitp() { while echo "systemctl is-active -q e4probe-$1 && echo up" | /root/gx.sh 630 15 | grep -q up; do sleep 15; done; log "probe $1 done: $(echo "tail -1 /opt/loadgen/results/e4-$1.log" | /root/gx.sh 630 20 | grep -v exit | cut -c1-140)"; }
LVM_ONLY=1 /root/quiet.sh || { log "STOP local-lvm >= 88"; exit 1; }
V=$(kc "kubectl -n hope-v2 get pod -l app=hope-stt -o jsonpath='{.items[0].metadata.name}'" 30 | tr -d '\n'); log "F3 victim stt pod: $V"
cat > /root/e16-f3.yaml <<Y
apiVersion: chaos-mesh.org/v1alpha1
kind: NetworkChaos
metadata: {name: e16-f3-scrape, namespace: hope-v2}
spec:
  action: partition
  mode: all
  selector: {pods: {hope-v2: [$V]}}
  direction: both
  target: {mode: all, selector: {namespaces: [hope-v2], labelSelectors: {app: prometheus}}}
  duration: "480s"
Y
/root/push.sh 610 /root/e16-f3.yaml < /root/e16-f3.yaml >/dev/null
log "F3 INJECT partition prometheus <-> $V (480 s)"; kc "kubectl apply -f /root/e16-f3.yaml" 30 | tee -a $D/f34.log
sleep 500; kc "kubectl -n hope-v2 get networkchaos e16-f3-scrape -o jsonpath='{range .status.conditions[*]}{.type}={.status} {end}'" 30 | sed 's/^/F3 chaos after: /' | tee -a $D/f34.log
log "F3 RESTORE delete chaos"; kc "kubectl -n hope-v2 delete networkchaos e16-f3-scrape --ignore-not-found" 30 | tee -a $D/f34.log
sleep 600; log "F3 END (+10 min)"
LVM_ONLY=1 /root/quiet.sh || { log "STOP local-lvm >= 88"; exit 1; }
cat > /root/e16-f4.yaml <<Y
apiVersion: chaos-mesh.org/v1alpha1
kind: NetworkChaos
metadata: {name: e16-f4-lag, namespace: hope-v2}
spec:
  action: delay
  mode: all
  selector: {namespaces: [hope-v2], labelSelectors: {app: hope-stt}}
  direction: to
  target: {mode: all, selector: {namespaces: [hope-v2], labelSelectors: {app: hope-redis}}}
  delay: {latency: "1500ms", jitter: "100ms", correlation: "0"}
  duration: "840s"
Y
/root/push.sh 610 /root/e16-f4.yaml < /root/e16-f4.yaml >/dev/null
probe e16f4 10 900; sleep 60
log "F4 INJECT delay 1500 ms stt -> redis (840 s)"; kc "kubectl apply -f /root/e16-f4.yaml" 30 | tee -a $D/f34.log
sleep 860; kc "kubectl -n hope-v2 get networkchaos e16-f4-lag -o jsonpath='{range .status.conditions[*]}{.type}={.status} {end}'" 30 | sed 's/^/F4 chaos after: /' | tee -a $D/f34.log
log "F4 RESTORE delete chaos"; kc "kubectl -n hope-v2 delete networkchaos e16-f4-lag --ignore-not-found" 30 | tee -a $D/f34.log
waitp e16f4
for f in e4-e16f1 e4-e16f1v e4-e16f4; do echo "gzip -c /opt/loadgen/results/$f/probe.json | base64 -w0" | /root/gx.sh 630 120 | grep -v '^\[exit' | tr -d '\n' | base64 -d > $D/$f-probe.json.gz 2>/dev/null || true; echo "cat /opt/loadgen/results/$f.log" | /root/gx.sh 630 30 | grep -v '^\[exit' > $D/$f-probe.log || true; done
sleep 900; log "F4 END (+15 min)"; log "E16-F34-DONE local-lvm $(pvesm status | awk '$1=="local-lvm"{print $7}')"

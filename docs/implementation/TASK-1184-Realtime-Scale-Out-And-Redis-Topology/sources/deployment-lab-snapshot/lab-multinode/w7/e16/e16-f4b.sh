#!/bin/bash
# E-16 F4b (pve-node1): retry of F4 with direction=both (Valkey's replies to the STT pods are delayed: the tc filter on the
# hope-redis pod matches the STT pod IPs). 10 synthetic sessions x 1260 s; delay 1500 ms +-100 ms for 960 s; then 15 min resolve.
set -uo pipefail; D=/root/e4/e16; K='export KUBECONFIG=/etc/rancher/k3s/k3s.yaml'
log() { echo "$(date -u +%T) $*" | tee -a $D/f34.log /root/e16-changes.log; }
kc() { echo "$K; $1" | /root/gx.sh 610 ${2:-120} | grep -v '^\[exit' || true; }
probe() { echo "systemctl reset-failed e4probe-$1 >/dev/null 2>&1; rm -rf /opt/loadgen/results/e4-$1; systemd-run --quiet --collect --unit=e4probe-$1 --working-directory=/opt/loadgen /bin/bash -c 'set -a; . /root/lab-secrets/loadgen.env; set +a; export HOPE_API_URL=http://api.hope.invalid HOPE_STT_AGENT_SLUG=lab-realtime-transcription-vllm; exec /opt/node/bin/node e4-probe-e9.mjs --n $2 --duration-s $3 --hold-s 0 --stagger-ms 3000 --log-all --out /opt/loadgen/results/e4-$1 --audio speech/speech-0.wav > /opt/loadgen/results/e4-$1.log 2>&1'" | /root/gx.sh 630 30 >/dev/null; log "probe $1 n=$2 duration=$3"; }
waitp() { while echo "systemctl is-active -q e4probe-$1 && echo up" | /root/gx.sh 630 15 | grep -q up; do sleep 15; done; log "probe $1 done: $(echo "tail -1 /opt/loadgen/results/e4-$1.log" | /root/gx.sh 630 20 | grep -v exit | cut -c1-140)"; }
lag() { kc "kubectl -n hope-v2 exec deploy/prometheus -- wget -qO- 'http://127.0.0.1:9090/api/v1/query?query=histogram_quantile(0.95,sum%20by%20(le)(rate(stt_ingest_lag_seconds_bucket%7Bjob%3D%22kubernetes-pods%22%7D%5B5m%5D)))' | jq -r '.data.result[0].value[1]'" 30 | tr -d '\n'; }
LVM_ONLY=1 /root/quiet.sh || { log "STOP local-lvm >= 88"; exit 1; }
sed -e 's/direction: to/direction: both/' -e 's/duration: "840s"/duration: "960s"/' -e 's/name: e16-f4-lag/name: e16-f4b-lag/' /root/e16-f4.yaml > /root/e16-f4b.yaml
/root/push.sh 610 /root/e16-f4b.yaml < /root/e16-f4b.yaml >/dev/null
probe e16f4b 10 1260; sleep 60; log "F4b baseline ingest p95=$(lag)"
log "F4b INJECT delay 1500 ms stt <-> redis, direction both (960 s)"; kc "kubectl apply -f /root/e16-f4b.yaml" 30 | tee -a $D/f34.log
for i in $(seq 1 16); do sleep 60; echo "$(date -u +%T) ingest_p95=$(lag)" >> $D/f4b-lag.txt; done
kc "kubectl -n hope-v2 get networkchaos e16-f4b-lag -o jsonpath='{range .status.conditions[*]}{.type}={.status} {end}'" 30 | sed 's/^/F4b chaos after: /' | tee -a $D/f34.log
log "F4b RESTORE delete chaos"; kc "kubectl -n hope-v2 delete networkchaos e16-f4b-lag --ignore-not-found" 30 | tee -a $D/f34.log
waitp e16f4b
for f in e4-e16f1 e4-e16f1v e4-e16f4 e4-e16f4b; do echo "gzip -c /opt/loadgen/results/$f/probe.json | base64 -w0" | /root/gx.sh 630 120 | grep -v '^\[exit' | tr -d '\n' | base64 -d > $D/$f-probe.json.gz 2>/dev/null || true; echo "cat /opt/loadgen/results/$f.log" | /root/gx.sh 630 30 | grep -v '^\[exit' > $D/$f-probe.log || true; done
for i in $(seq 1 15); do sleep 60; echo "$(date -u +%T) ingest_p95=$(lag)" >> $D/f4b-lag.txt; done
log "F4b END (+15 min)"; log "E16-F34-DONE local-lvm $(pvesm status | awk '$1=="local-lvm"{print $7}')"

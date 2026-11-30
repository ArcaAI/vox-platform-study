#!/bin/bash
# E-16 F1 (pve-node1): store refuses recordings. Quota on hope-recordings-arcaai set BELOW current usage (1 MiB) so every PUT is
# refused at once (no write lands). 2 synthetic sessions x 960 s; quota cleared after they finalize; a 120 s verify session; watch resolve.
set -uo pipefail; D=/root/e4/e16; mkdir -p $D; K='export KUBECONFIG=/etc/rancher/k3s/k3s.yaml'
log() { echo "$(date -u +%T) $*" | tee -a $D/f1.log /root/e16-changes.log; }
kc() { echo "$K; $1" | /root/gx.sh 610 ${2:-120} | grep -v '^\[exit' || true; }
mcq() { kc "kubectl -n hope-v2 exec hope-silo-0 -- sh -c 'C=/tmp/mcx; mc -C \$C --insecure alias set lab https://127.0.0.1:9000 \"\$MINIO_ROOT_USER\" \"\$MINIO_ROOT_PASSWORD\" >/dev/null 2>&1; $1; rm -rf \$C'" 60; }
probe() { echo "systemctl reset-failed e4probe-$1 >/dev/null 2>&1; rm -rf /opt/loadgen/results/e4-$1; systemd-run --quiet --collect --unit=e4probe-$1 --working-directory=/opt/loadgen /bin/bash -c 'set -a; . /root/lab-secrets/loadgen.env; set +a; export HOPE_API_URL=http://api.hope.invalid HOPE_STT_AGENT_SLUG=lab-realtime-transcription-vllm; exec /opt/node/bin/node e4-probe-e9.mjs --n $2 --duration-s $3 --hold-s 0 --stagger-ms 3000 --log-all --out /opt/loadgen/results/e4-$1 --audio speech/speech-0.wav > /opt/loadgen/results/e4-$1.log 2>&1'" | /root/gx.sh 630 30 >/dev/null; log "probe $1 n=$2 duration=$3"; }
waitp() { while echo "systemctl is-active -q e4probe-$1 && echo up" | /root/gx.sh 630 15 | grep -q up; do sleep 15; done; log "probe $1 done: $(echo "tail -1 /opt/loadgen/results/e4-$1.log" | /root/gx.sh 630 20 | grep -v exit | cut -c1-140)"; }
ctr() { kc "kubectl -n hope-v2 exec deploy/prometheus -- wget -qO- 'http://127.0.0.1:9090/api/v1/query?query=sum%20by%20(job,artifact)(stt_streaming_recording_upload_failures_total)' | jq -r '[.data.result[] | .metric.job + \":\" + .metric.artifact + \"=\" + .value[1]] | sort | join(\" \")'" 30; }
LVM_ONLY=1 /root/quiet.sh || { log "STOP local-lvm >= 88"; exit 1; }
echo "systemctl reset-failed e16alerts >/dev/null 2>&1; systemd-run --quiet --collect --unit=e16alerts /root/e16-alerts-sampler.sh /root/e16-alerts.txt 14400" | /root/gx.sh 610 20 >/dev/null
log "F1 start; counters: $(ctr)"
mcq 'mc -C $C --insecure du lab/hope-recordings-arcaai; mc -C $C --insecure quota info lab/hope-recordings-arcaai' | tee -a $D/f1.log
log "F1 INJECT quota 1MiB (below usage)"; mcq 'mc -C $C --insecure quota set lab/hope-recordings-arcaai --size 1MiB; mc -C $C --insecure quota info lab/hope-recordings-arcaai' | tee -a $D/f1.log
sleep 30; probe e16f1 2 960; waitp e16f1
log "F1 sessions finalized; counters: $(ctr)"; sleep 120; log "counters +120 s: $(ctr)"
log "F1 RESTORE quota clear"; mcq 'mc -C $C --insecure quota clear lab/hope-recordings-arcaai; mc -C $C --insecure quota info lab/hope-recordings-arcaai' | tee -a $D/f1.log
sleep 30; probe e16f1v 1 120; waitp e16f1v; log "verify done; counters: $(ctr)"
mcq 'mc -C $C --insecure du lab/hope-recordings-arcaai' | tee -a $D/f1.log
sleep 900; log "F1 END (+15 min after verify); counters: $(ctr)"; log "E16-F1-DONE local-lvm $(pvesm status | awk '$1=="local-lvm"{print $7}')"

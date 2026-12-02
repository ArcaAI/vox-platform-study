#!/bin/bash
# TASK-1184 W9 Linux memory (2026-11-25, sha-6dee185f, pve-node1): does the STT working set return to baseline after load?
# 600 s idle baseline -> 3 x (48 real-ASR sessions x 300 s, no fault: e4-run.sh kills=0) -> 3600 s idle tail. STT is NOT restarted
# (HPA hope-stt 2/2, no ScaledObject; restartCount + uid are sampled). Sampler: lab-srv-1 w9-memsamp.sh every 30 s.
# REAL ASR (as E-9 STT, OD-W7-48 pools as loaded): STT_SYNTHETIC_ASR is removed from hope-stt before the baseline (one rollout,
# deploy saved to /root/w9-deploy.saved.json) and re-added after the tail (a second rollout, after all sampling).
set -uo pipefail; D=/root/e4/w9; mkdir -p $D; log() { echo "$(date -u +%T) $*" | tee -a $D/chain.log; }
LVM_ONLY=1 /root/quiet.sh || { log "STOP local-lvm >= 88 %"; exit 1; }
K='export KUBECONFIG=/etc/rancher/k3s/k3s.yaml'; kc() { echo "$K; $1" | /root/gx.sh 610 ${2:-120} | grep -v '^\[exit' || true; }
kc "kubectl -n hope-v2 get deploy hope-stt -o json > /root/w9-deploy.saved.json; jq -c '.spec.template.spec.containers[0].env[] | select(.name==\"STT_SYNTHETIC_ASR\")' /root/w9-deploy.saved.json" 30 | tee -a $D/chain.log
IDX=$(kc "jq '.spec.template.spec.containers[0].env | map(.name) | index(\"STT_SYNTHETIC_ASR\")' /root/w9-deploy.saved.json" 20 | tr -d '\n')
restore() { E=$(kc "jq -c '.spec.template.spec.containers[0].env[] | select(.name==\"STT_SYNTHETIC_ASR\")' /root/w9-deploy.saved.json" 20 | tr -d '\n')
  kc "kubectl -n hope-v2 patch deploy hope-stt --type json -p '[{\"op\":\"add\",\"path\":\"/spec/template/spec/containers/0/env/-\",\"value\":$E}]' && kubectl -n hope-v2 rollout status deploy/hope-stt --timeout=600s | tail -1; kubectl -n hope-v2 get deploy hope-stt -o json | jq -c '[.spec.template.spec.containers[0].env[] | select(.name==\"STT_SYNTHETIC_ASR\") | .name]'" 660 | tee -a $D/chain.log; log "RESTORED STT_SYNTHETIC_ASR"; }
trap restore EXIT
kc "kubectl -n hope-v2 patch deploy hope-stt --type json -p '[{\"op\":\"test\",\"path\":\"/spec/template/spec/containers/0/env/$IDX/name\",\"value\":\"STT_SYNTHETIC_ASR\"},{\"op\":\"remove\",\"path\":\"/spec/template/spec/containers/0/env/$IDX\"}]' && kubectl -n hope-v2 rollout status deploy/hope-stt --timeout=600s | tail -1" 660 | tee -a $D/chain.log
log "real ASR: STT_SYNTHETIC_ASR removed (env[$IDX]); pods $(kc "kubectl -n hope-v2 get pod -l app=hope-stt --no-headers -o custom-columns=N:.metadata.name,NODE:.spec.nodeName" 30 | tr '\n' ' ')"
TOTAL=$(( 600 + 3*480 + 3600 + 300 ))
echo "systemctl reset-failed w9samp >/dev/null 2>&1; systemd-run --quiet --collect --unit=w9samp /root/w9-memsamp.sh /root/w9-mem.tsv $TOTAL" | /root/gx.sh 610 30 >/dev/null
log "sampler started ($TOTAL s); baseline 600 s"; sleep 600
for i in 1 2 3; do
  LVM_ONLY=1 /root/quiet.sh || { log "STOP local-lvm >= 88 %"; break; }
  log "load $i start"
  KILL_TARGET=redis AGENT=lab-realtime-transcription-vllm AUDIO=speech/speech-0.wav PROBE=e4-probe-e9.mjs HOLD=30 /root/e4-run.sh w9-L$i force 48 300 0 90 120 > $D/load$i.out 2>&1 || log "WARN e4-run exit $?"
  log "load $i end: $(grep -h TOTAL /root/e4/w9-L$i/verify.err 2>/dev/null | tail -1 | cut -c1-160)"
  [ $i -lt 3 ] && sleep 60
done
log "idle tail 3600 s"; sleep 3600
echo "systemctl stop w9samp; sleep 2; gzip -kf /root/w9-mem.tsv; wc -l /root/w9-mem.tsv" | /root/gx.sh 610 60 | tee -a $D/chain.log
log "W9-DONE local-lvm $(pvesm status | awk '$1=="local-lvm"{print $7}')"

#!/bin/bash
# TASK-1184 E-13 chain r3 = re-test of the F-E13-5 fix (dev-2.3 98e9c01d0, api only). User (L-LAB session, 2026-11-27): "Yes, re-test
# the fix" (same procedure and cleanup as E-13). Cases: control, podkill shard idx 0, podkill shard idx 1, NO api restart in between
# (the fix must recover on its own). Run dirs /root/e13/e13r3-<n>-<case>. ---- from e13chain.sh ----
# User (L-LAB session, 2026-11-27): "Yes, run E-13" — deploy the 3+3 Valkey Cluster (6 x 2Gi PVC),
# switch the 10 Redis clients by targeted ConfigMap patch (F-E13-2; vLLM stays on Sentinel, OD-W7-57), stt.batch.engine=temporal,
# audioTrimIntervalS=0 (the verifier needs every entry), primary podkill x5 + live reshard of 1 000 slots, 100 sessions each; then
# restore ConfigMap + settings, restart clients, delete the Cluster objects, its PVCs and the test recordings/keys.
# Entitlement NOT changed: 100 sessions < the ENTERPRISE default 150. Settings before: stt.batch.engine "dramatiq" (v32),
# stt.streaming.audioTrimIntervalS 30 (v26). Gate: local-lvm < 86.5 % before every case; STOP 88 % (quiet.sh).
set -uo pipefail
CASES=${*:-none podkill podkill}; NSESS=${NSESS:-100}
L=/root/e13/e13r3-chain.log; log() { echo "$(date -u +%T) $*" | tee -a $L; }
K='export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; N=hope-v2'
kc() { echo "$K; $1" | /root/gx.sh 610 ${2:-120} | grep -v '^\[exit' || true; }
trim() { for v in 620 621 622 623; do echo "fstrim / ; fstrim /data" | /root/gx.sh $v 300 >/dev/null 2>&1; done; log "local-lvm after trim $(pvesm status | awk '$1=="local-lvm"{print $7}')"; }
gate() { local c i; for i in $(seq 1 30); do c=$(kc "nr=\$(kubectl -n \$N get pod --no-headers | grep -v -E 'Completed|gpu-process-exporter' | awk '{split(\$2,a,\"/\"); if (a[1]!=a[2] || \$3!=\"Running\") print \$1}' | wc -l)
    st=\$(kubectl -n \$N exec hope-valkey-cluster-0 -c valkey -- sh -c 'valkey-cli --no-auth-warning cluster info' </dev/null 2>/dev/null | grep -o 'cluster_state:[a-z]*')
    m=\$(kubectl -n \$N exec hope-valkey-cluster-0 -c valkey -- sh -c 'valkey-cli --no-auth-warning cluster nodes' </dev/null 2>/dev/null | awk '\$3 ~ /master/ && \$3 !~ /fail/ && \$9 != \"\"' | wc -l)
    s=\$(kubectl -n \$N exec hope-valkey-cluster-0 -c valkey -- sh -c 'valkey-cli --no-auth-warning cluster nodes' </dev/null 2>/dev/null | awk '\$3 ~ /slave/ && \$3 !~ /fail/ && \$8==\"connected\"' | wc -l)
    echo \"notready=\$nr \$st masters=\$m replicas=\$s\"" 120 | tail -1)
  echo "$c" | grep -q 'notready=0 cluster_state:ok masters=3 replicas=3' && { log "gate $1: $c (try $i)"; return 0; }; sleep 10; done
  log "gate $1 FAILED: $c"; return 1; }
SWITCHED=0; RESTORED=0
restore() { [ $RESTORED = 1 ] && return; RESTORED=1; log "restore start"
  echo "pkill -f 'e4-probe-r4.mjs.*e13-e13r3' && echo probe-killed" | /root/gx.sh 630 30 | grep -v '^\[exit' | tee -a $L
  kc "systemctl list-units --plain --no-legend 'e13watch-*' | awk '{print \$1}' | xargs -r systemctl stop; echo watch-stopped" 30 | tee -a $L
  if [ $SWITCHED = 1 ]; then kc "bash /root/e13/e13-updown.sh down" 2400 | sed 's/^/down: /' | tee -a $L; fi
  kc "python3 /root/e10-setting.py stt.batch.engine '\"dramatiq\"'; bash /root/lab-settings.sh set stt.streaming.audioTrimIntervalS 30 2>&1 | tail -1; python3 /root/e10-setting.py stt.batch.engine; python3 /root/e10-setting.py stt.streaming.audioTrimIntervalS" 120 | sed 's/^/settings: /' | tee -a $L
  kc "bash /root/e14/e14-check.sh 2>&1 | tail -3" 300 | sed 's/^/check: /' | tee -a $L
  trim; log "restore done"; }
trap restore EXIT
log "E-13 start; cases: $CASES; n=$NSESS; local-lvm $(pvesm status | awk '$1=="local-lvm"{print $7}')"
trim; LVM_ONLY=1 LVM_STOP=86.5 /root/quiet.sh >/dev/null || { log "STOP local-lvm >= 86.5 % (start gate)"; exit 1; }
kc "SHOW=1 bash /root/e13/e13-silo-clean.sh" 120 | sed "s/^/silo before E-13: /" | tee -a $L
log "settings: stt.batch.engine temporal, audioTrimIntervalS 0"
kc "python3 /root/e10-setting.py stt.batch.engine '\"temporal\"'; bash /root/lab-settings.sh set stt.streaming.audioTrimIntervalS 0 2>&1 | tail -1" 120 | sed 's/^/settings: /' | tee -a $L
SWITCHED=1; log "cluster up + client switch"
kc "bash /root/e13/e13-updown.sh up" 2400 | sed 's/^/up: /' | tee -a $L
grep -q 'ERROR cluster not ok' $L && { log "STOP: cluster not ok"; exit 1; }
gate start || { log "STOP: gate failed after switch"; exit 1; }
kc "for d in hope-api hope-stt hope-stt-batch-temporal hope-guardrail hope-harness-worker hope-nlp hope-text hope-tts hope-checkpoint-worker hope-model-publisher hope-vllm-asr-gpu0; do p=\$(kubectl -n \$N get pod -l app=\$d -o name | head -1); echo \"\$d \$(kubectl -n \$N exec \${p#pod/} -c \$(kubectl -n \$N get \$p -o jsonpath='{.spec.containers[0].name}') -- printenv REDIS_MODE 2>/dev/null) restarts=\$(kubectl -n \$N get \$p -o jsonpath='{.status.containerStatuses[0].restartCount}')\"; done; for p in \$(kubectl -n \$N get pod -l app=hope-stt -o name); do kubectl -n \$N logs \$p -c stt | grep -m1 -o 'stt.broker.skipped[^}]*'; kubectl -n \$N logs \$p -c stt | grep -c -iE 'error|exception' | sed 's/^/stt-error-lines /'; done" 300 | sed 's/^/clients: /' | tee -a $L
VI=0
for c in $CASES; do i=$(( ${i:-0} + 1 )); R=e13r3-$i-$c
  trim; LVM_ONLY=1 LVM_STOP=86.5 /root/quiet.sh >/dev/null || { log "HOLD local-lvm >= 86.5 % before $R: ending"; exit 1; }
  gate "before $R" || { log "STOP: gate failed before $R"; exit 1; }
  log "run $R victim_idx=$VI"
  VICTIM=$VI bash /root/e13/e13-case.sh $R $c $NSESS 200 90 120 >> $L 2>&1 || log "run $R exit $?"
  [ $c = none ] || VI=$(( (VI + 1) % 3 ))
  t0=$(awk '/probe-started/{print int($1)}' /root/e13/$R/events.log | tail -1); t1=$(awk '/ done$/{print int($1)}' /root/e13/$R/events.log | tail -1)
  kc "bash /root/e13/e13-keyclean.sh $((t0-300))-$((t1+60)) --delete" 900 | sed "s/^/valkey keys $R: /" | tee -a $L
  kc "bash /root/e13/e13-silo-clean.sh 2>&1 | tail -3" 300 | sed "s/^/recordings $R: /" | tee -a $L
  grep -q 'cluster-check ready=6/6 cluster_state:ok masters=3 replicas=3 pods_notready=0' /root/e13/$R/events.log || log "cluster check after $R not clean: $(grep cluster-check /root/e13/$R/events.log | tail -1)"
done
log "durability after r3 cases: $(kc "python3 /root/hope-prom.py 'sum by (reason) (increase(stt_gateway_audio_ack_durability_unmet_total[2m]))'" 60 | tr '\n' ' ')"
log "E13R3-CASES-DONE"

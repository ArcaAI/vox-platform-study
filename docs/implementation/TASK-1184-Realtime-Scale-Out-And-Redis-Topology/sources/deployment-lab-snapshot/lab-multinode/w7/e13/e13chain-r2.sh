#!/bin/bash
# TASK-1184 E-13 chain r2 (same user approval "Yes, run E-13"). r1 stopped by the operator at e13-3: after the e13-2 primary pod
# restart the gateway's Cluster durability wait came back unmet (topology) on EVERY interval, so no session was acked again until
# hope-api was restarted (e13-4-none-after-api-restart: 0 unmet, 0 acked lost). r2 reproduces it on another shard and runs the live
# reshard, each from a freshly restarted hope-api (restart after every case), then the same restore (EXIT trap). The Cluster and
# the client switch from r1 stay in place (SWITCHED=1). Cases: e13-5-podkill (victim idx 1), e13-6-reshard (1 000 slots idx 2 -> 0).
set -uo pipefail
CASES=${*:-podkill reshard}; NSESS=${NSESS:-100}
L=/root/e13/e13-chain.log; log() { echo "$(date -u +%T) $*" | tee -a $L; }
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
SWITCHED=1; RESTORED=0
restore() { [ $RESTORED = 1 ] && return; RESTORED=1; log "restore start"
  echo "pkill -f 'e4-probe-r4.mjs.*e13-' && echo probe-killed" | /root/gx.sh 630 30 | grep -v '^\[exit' | tee -a $L
  kc "systemctl list-units --plain --no-legend 'e13watch-*' | awk '{print \$1}' | xargs -r systemctl stop; echo watch-stopped" 30 | tee -a $L
  if [ $SWITCHED = 1 ]; then kc "bash /root/e13/e13-updown.sh down" 2400 | sed 's/^/down: /' | tee -a $L; fi
  kc "python3 /root/e10-setting.py stt.batch.engine '\"dramatiq\"'; bash /root/lab-settings.sh set stt.streaming.audioTrimIntervalS 30 2>&1 | tail -1; python3 /root/e10-setting.py stt.batch.engine; python3 /root/e10-setting.py stt.streaming.audioTrimIntervalS" 120 | sed 's/^/settings: /' | tee -a $L
  kc "bash /root/e14/e14-check.sh 2>&1 | tail -3" 300 | sed 's/^/check: /' | tee -a $L
  trim; log "restore done"; }
trap restore EXIT
log "E-13 r2 start; cases: $CASES; local-lvm $(pvesm status | awk '$1=="local-lvm"{print $7}')"
apirestart() { kc "kubectl -n \$N rollout restart deploy/hope-api >/dev/null; kubectl -n \$N rollout status deploy/hope-api --timeout=600s | tail -1" 700 | sed "s/^/api restart $1: /" | tee -a $L; }
unmet() { kc "python3 /root/hope-prom.py 'sum by (reason) (increase(stt_gateway_audio_ack_durability_unmet_total[2m]))'; python3 /root/hope-prom.py 'sum(increase(stt_gateway_audio_ack_durability_wait_seconds_count{outcome=\"met\"}[2m]))'" 60 | tr '\n' ' ' | sed "s/^/durability last 2m $1: /" | tee -a $L; echo >> $L; }
i=4
for c in $CASES; do i=$(( i + 1 )); R=e13-$i-$c; VI=$([ $c = podkill ] && echo 1 || echo 2)
  trim; LVM_ONLY=1 LVM_STOP=86.5 /root/quiet.sh >/dev/null || { log "HOLD local-lvm >= 86.5 % before $R: ending"; exit 1; }
  gate "before $R" || { log "STOP: gate failed before $R"; exit 1; }
  log "run $R victim_idx=$VI"
  VICTIM=$VI bash /root/e13/e13-case.sh $R $c $NSESS 200 90 120 >> $L 2>&1 || log "run $R exit $?"
  unmet "after $R (before api restart)"
  t0=$(awk '/probe-started/{print int($1)}' /root/e13/$R/events.log | tail -1); t1=$(awk '/ done$/{print int($1)}' /root/e13/$R/events.log | tail -1)
  kc "bash /root/e13/e13-keyclean.sh $((t0-300))-$((t1+60)) --delete" 900 | sed "s/^/valkey keys $R: /" | tee -a $L
  kc "bash /root/e13/e13-silo-clean.sh 2>&1 | tail -3" 300 | sed "s/^/recordings $R: /" | tee -a $L
  apirestart $R; sleep 30; unmet "after $R api restart"
done
log "E13-R2-CASES-DONE"

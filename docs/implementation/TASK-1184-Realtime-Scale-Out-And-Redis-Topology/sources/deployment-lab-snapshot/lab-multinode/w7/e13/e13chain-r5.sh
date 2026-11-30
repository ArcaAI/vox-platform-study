#!/bin/bash
# TASK-1184 E-13 chain r5 = re-test of the F-E13-8 fix (dev-2.3 37242d1f5: RedisCacheService 'error' no longer latches the cache
# unavailable; the health client is kept after a failed first connect). User (L-LAB session, 2026-11-27): "Yes, trim and re-test".
# Bring-up race x3, each as in r3: fresh Cluster (apply, 6/6 Ready, create Job) -> ConfigMap switched -> all 10 clients restarted at
# once (hope-api included) -> quick control n20 x 30 s on THAT api process (no restart). Full down between iterations (ConfigMap
# restore, client restart, Cluster + PVCs deleted). After the 3rd bring-up, on the same api process: control n20 x 60 s, then
# podkill n100 (F-E13-5 regression). EXIT trap: same restore as E-13. Bar per bring-up: 0 x "binding store unavailable",
# 0 x "Stream session store is unavailable", all handshakes succeed, 0 acked lost.
# Full api logs from pod start: one kubectl logs -f follower per api pod (unit e13apilog-<pod>) -> VM 610 /root/e13/apilogs/.
set -uo pipefail
ITER=${ITER:-3}; START=${START:-1}
L=/root/e13/e13b-chain.log; log() { echo "$(date -u +%T) $*" | tee -a $L; }
K='export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; N=hope-v2'
kc() { echo "$K; $1" | /root/gx.sh 610 ${2:-120} | grep -v '^\[exit' || true; }
trim() { for v in 620 621 622 623; do echo "k3s crictl rmi --prune >/dev/null 2>&1; fstrim / ; fstrim /data" | /root/gx.sh $v 300 >/dev/null 2>&1; done; log "local-lvm after trim $(pvesm status | awk '$1=="local-lvm"{print $7}')"; }
gate() { local c i; for i in $(seq 1 30); do c=$(kc "nr=\$(kubectl -n \$N get pod --no-headers | grep -v -E 'Completed|gpu-process-exporter' | awk '{split(\$2,a,\"/\"); if (a[1]!=a[2] || \$3!=\"Running\") print \$1}' | wc -l)
    st=\$(kubectl -n \$N exec hope-valkey-cluster-0 -c valkey -- sh -c 'valkey-cli --no-auth-warning cluster info' </dev/null 2>/dev/null | grep -o 'cluster_state:[a-z]*')
    m=\$(kubectl -n \$N exec hope-valkey-cluster-0 -c valkey -- sh -c 'valkey-cli --no-auth-warning cluster nodes' </dev/null 2>/dev/null | awk '\$3 ~ /master/ && \$3 !~ /fail/ && \$9 != \"\"' | wc -l)
    s=\$(kubectl -n \$N exec hope-valkey-cluster-0 -c valkey -- sh -c 'valkey-cli --no-auth-warning cluster nodes' </dev/null 2>/dev/null | awk '\$3 ~ /slave/ && \$3 !~ /fail/ && \$8==\"connected\"' | wc -l)
    echo \"notready=\$nr \$st masters=\$m replicas=\$s\"" 120 | tail -1)
  echo "$c" | grep -q 'notready=0 cluster_state:ok masters=3 replicas=3' && { log "gate $1: $c (try $i)"; return 0; }; sleep 10; done
  log "gate $1 FAILED: $c"; return 1; }
SWITCHED=0; RESTORED=0
restore() { [ $RESTORED = 1 ] && return; RESTORED=1; log "restore start"
  echo "pkill -f 'e4-probe-r4.mjs.*e13b' && echo probe-killed" | /root/gx.sh 630 30 | grep -v '^\[exit' | tee -a $L
  kc "systemctl list-units --plain --no-legend 'e13watch-*' | awk '{print \$1}' | xargs -r systemctl stop; echo watch-stopped" 30 | tee -a $L
  if [ $SWITCHED = 1 ]; then kc "bash /root/e13/e13-updown.sh down" 2400 | sed 's/^/down: /' | tee -a $L; fi
  apifollow "after restore down"
  kc "python3 /root/e10-setting.py stt.batch.engine '\"dramatiq\"'; bash /root/lab-settings.sh set stt.streaming.audioTrimIntervalS 30 2>&1 | tail -1; python3 /root/e10-setting.py stt.batch.engine; python3 /root/e10-setting.py stt.streaming.audioTrimIntervalS" 120 | sed 's/^/settings: /' | tee -a $L
  kc "bash /root/e14/e14-check.sh 2>&1 | tail -3" 300 | sed 's/^/check: /' | tee -a $L
  trim; log "restore done"; }
trap restore EXIT
clean() { local t0 t1; t0=$(awk '/probe-started/{print int($1)}' /root/e13/$1/events.log | tail -1); t1=$(awk '/ done$/{print int($1)}' /root/e13/$1/events.log | tail -1)
  kc "bash /root/e13/e13-keyclean.sh $((t0-300))-$((t1+60)) --delete" 900 | sed "s/^/valkey keys $1: /" | tee -a $L
  kc "bash /root/e13/e13-silo-clean.sh 2>&1 | tail -3" 300 | sed "s/^/recordings $1: /" | tee -a $L; }
apiscan() { kc "for p in \$(kubectl -n \$N get pod -l app=hope-api -o name); do echo \"\${p#pod/} start=\$(kubectl -n \$N get \$p -o jsonpath='{.status.startTime}') restarts=\$(kubectl -n \$N get \$p -o jsonpath='{.status.containerStatuses[0].restartCount}') binding_unavailable=\$(kubectl -n \$N logs \$p -c api | grep -c 'binding store unavailable') store_503=\$(kubectl -n \$N logs \$p -c api | grep -c 'Stream session store is unavailable') timed_out=\$(kubectl -n \$N logs \$p -c api | grep -c 'Command timed out') cache_err=\$(kubectl -n \$N logs \$p -c api | grep -ciE 'RedisCacheService.*(error|disconnect)') heartbeat_skipped=\$(kubectl -n \$N logs \$p -c api | grep -c 'Heartbeat storage skipped') redis_error=\$(kubectl -n \$N logs \$p -c api | grep -ci 'redis error') lines=\$(kubectl -n \$N logs \$p -c api | wc -l) first=\$(kubectl -n \$N logs --timestamps \$p -c api | head -1 | cut -c1-30)\"; done" 120 | sed "s/^/api $1: /" | tee -a $L; }
apifollow() { kc "mkdir -p /root/e13/apilogs; for p in \$(kubectl -n \$N get pod -l app=hope-api -o name); do n=\${p#pod/}; systemctl is-active -q e13apilog-\$n || systemd-run --collect --quiet --unit=e13apilog-\$n sh -c \"export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; for i in \\\$(seq 1 120); do if kubectl -n hope-v2 logs --tail=1 \$p -c api >/dev/null 2>&1; then break; fi; sleep 1; done; kubectl -n hope-v2 logs -f --timestamps \$p -c api > /root/e13/apilogs/\$n.log 2>&1\"; echo \"follow \$n start=\$(kubectl -n \$N get \$p -o jsonpath='{.status.startTime}') api_started=\$(kubectl -n \$N get \$p -o jsonpath='{.status.containerStatuses[?(@.name==\"api\")].state.running.startedAt}')\"; done" 60 | sed "s/^/apilog $1: /" | tee -a $L; }
lvmgate() { local i; for i in 1 2 3; do trim; LVM_ONLY=1 LVM_STOP=86.5 /root/quiet.sh >/dev/null && return 0; log "local-lvm >= 86.5 % ($1, try $i): wait 90 s, prune + trim again"; sleep 90; done; return 1; }
log "E-13 r5 start; bring-ups $ITER; local-lvm $(pvesm status | awk '$1=="local-lvm"{print $7}')"
apifollow "chain start"
lvmgate "start" || { log "STOP local-lvm >= 86.5 % (start gate)"; exit 1; }
kc "SHOW=1 bash /root/e13/e13-silo-clean.sh" 120 | sed "s/^/silo before r5: /" | tee -a $L
kc "python3 /root/e10-setting.py stt.batch.engine '\"temporal\"'; bash /root/lab-settings.sh set stt.streaming.audioTrimIntervalS 0 2>&1 | tail -1" 120 | sed 's/^/settings: /' | tee -a $L
for it in $(seq $START $ITER); do
  lvmgate "before bring-up $it" || { log "HOLD local-lvm >= 86.5 % before bring-up $it: ending"; exit 1; }
  SWITCHED=1; log "bring-up $it: cluster up + client switch"
  kc "bash /root/e13/e13-updown.sh up" 2400 | sed "s/^/up$it: /" | tee -a $L
  apifollow "bring-up $it"
  grep -q "^up$it: .*ERROR cluster not ok" $L && { log "STOP: cluster not ok in bring-up $it"; exit 1; }
  gate "bring-up $it" || { log "STOP: gate failed after bring-up $it"; exit 1; }
  R=e13b-$it-bringup; log "run $R"
  bash /root/e13/e13-case.sh $R none 20 30 20 20 >> $L 2>&1 || log "run $R exit $?"
  apiscan "after $R"; clean $R
  if [ $it -lt $ITER ]; then log "bring-up $it: full down"; kc "bash /root/e13/e13-updown.sh down" 2400 | sed "s/^/down$it: /" | tee -a $L; SWITCHED=0; apifollow "after down $it"; fi
done
R=e13b-4-control; log "run $R (same api process as bring-up $ITER)"; bash /root/e13/e13-case.sh $R none 20 60 30 30 >> $L 2>&1 || log "run $R exit $?"; clean $R
lvmgate "before podkill" || { log "HOLD local-lvm >= 86.5 % before podkill: ending"; exit 1; }
gate "before podkill" || { log "STOP: gate failed before podkill"; exit 1; }
R=e13b-5-podkill; log "run $R (same api process)"; VICTIM=0 bash /root/e13/e13-case.sh $R podkill 100 200 90 120 >> $L 2>&1 || log "run $R exit $?"
kc "python3 /root/hope-prom.py 'sum by (reason) (increase(stt_gateway_audio_ack_durability_unmet_total[2m]))'" 60 | tr '\n' ' ' | sed 's/^/durability last 2m after podkill: /' | tee -a $L; echo >> $L
apiscan "after $R"; clean $R
log "E13B-DONE"

#!/bin/bash
# TASK-1184 E-14 r4 = r3 on the W12 build sha-da09747b (dev-2.3 ad8e272ca: F-E14-8 teardown timeout setting + retry closes the job
# row, F-E14-9 create 500 -> 503). Same procedure; after the case, wait 180 s (past the 120 s teardown timeout), then list this run's
# STREAMING rows read-only (e14-streamrows.sh) and stt_stream_job_closed_without_summary_total. Approval for r4 in the L-LAB session.
# --- r3 header ---
# TASK-1184 E-14 r3: r2 again with hope-api kept OFF the stopped node. In r2 the single hope-api pod was on lab-cpu-1, the VM the case
# stopped, so the API outage measured the pod's own node loss, not the W11 DB-pool fix. Here hope-api gets a temporary REQUIRED
# nodeAffinity In [lab-cpu-2, lab-cpu-3] (621 Traefik and 622 probe pod are never stopped), restored from the saved affinity by the
# EXIT trap. Same user approvals as r2 ("Yes, create and drop": probe role/db/Secret/pod + this run's test data).
set -uo pipefail
CASES=${*:-pg:vmstop}
L=/root/e14/e14r4-chain.log; mkdir -p /root/e14; log() { echo "$(date -u +%T) $*" | tee -a $L; }
K='export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; N=hope-v2'
kc() { echo "$K; $1" | /root/gx.sh 610 ${2:-120} | grep -v '^\[exit' || true; }
trim() { for v in 620 621 622 623; do echo "fstrim -v /; fstrim -v /data" | /root/gx.sh $v 300 | grep -v '^\[exit' | tr '\n' ' ' | sed "s/^/trim $v: /"; echo; done | tee -a $L; log "local-lvm after trim $(lvs --noheadings -o data_percent pve/data | tr -d ' ')%"; }
RESTORED=0
restore() { [ $RESTORED = 1 ] && return; RESTORED=1; log "restore start"
  for v in 620 621 622 623; do qm status $v | grep -q running || { log "restore: VM $v not running -> qm start"; qm start $v; }; done
  echo "pkill -f 'e4-probe-e9.mjs.*e14' && echo probe-killed" | /root/gx.sh 630 30 | grep -v '^\[exit' | tee -a $L
  kc "for u in \$(systemctl list-units --no-legend 'e14*' | awk '{print \$1}'); do systemctl stop \$u; done; echo units-stopped
    bash /root/e14/e14-pg-setup.sh down; python3 /root/e10-setting.py stt.batch.engine '\"dramatiq\"' 2>&1 | tail -1
    bash /root/lab-entitlement.sh clear 2>&1 | tail -1; bash /root/e14/e14-silo-clean.sh" 600 | tee -a $L
  kc "kubectl -n \$N patch deploy hope-api --type json -p \"[{\\\"op\\\":\\\"replace\\\",\\\"path\\\":\\\"/spec/template/spec/affinity\\\",\\\"value\\\":\$(cat /root/e14r4-api-affinity.saved.json)}]\" >/dev/null && kubectl -n \$N rollout status deploy/hope-api --timeout=600s | tail -1 && echo api-affinity-restored" 660 | tee -a $L
  trim; for i in $(seq 1 60); do c=$(kc "bash /root/e14/e14-check.sh" 180 | tail -1); echo "$c" | grep -q 'pods_notready=0 nodes_notready=0' && break; sleep 10; done
  log "restore check: $c"; log "restore done"; }
trap restore EXIT
log "E-14 r4 start; cases: $CASES; local-lvm $(pvesm status | awk '$1=="local-lvm"{print $7}')"
trim; LVM_ONLY=1 LVM_STOP=86.5 /root/quiet.sh >/dev/null || { log "STOP local-lvm >= 86.5 % (start gate)"; exit 1; }
kc "kubectl -n \$N get deploy hope-api -o json | jq -c .spec.template.spec.affinity > /root/e14r4-api-affinity.saved.json; cat /root/e14r4-api-affinity.saved.json
  kubectl -n \$N patch deploy hope-api --type json -p '[{\"op\":\"replace\",\"path\":\"/spec/template/spec/affinity\",\"value\":{\"nodeAffinity\":{\"requiredDuringSchedulingIgnoredDuringExecution\":{\"nodeSelectorTerms\":[{\"matchExpressions\":[{\"key\":\"kubernetes.io/hostname\",\"operator\":\"In\",\"values\":[\"lab-cpu-2\",\"lab-cpu-3\"]}]}]}}}}]' >/dev/null
  kubectl -n \$N rollout status deploy/hope-api --timeout=600s | tail -1; sleep 5; kubectl -n \$N get pod -l app=hope-api -o go-template='{{range .items}}{{if not .metadata.deletionTimestamp}}{{.metadata.name}} {{.status.phase}} {{.spec.nodeName}}{{\"\\n\"}}{{end}}{{end}}'" 700 | sed 's/^/api-pin: /' | tee -a $L
grep -E 'api-pin: hope-api-.* Running lab-cpu-[23]$' $L | grep -q . || { log "ERROR hope-api not on lab-cpu-2/3: restoring"; exit 1; }
kc "bash /root/lab-entitlement.sh set 600 2>&1 | tail -1 | cut -c1-120; python3 /root/e10-setting.py stt.batch.engine '\"temporal\"' 2>&1 | tail -1; bash /root/e14/e14-pg-setup.sh up" 400 | sed 's/^/prep: /' | tee -a $L
grep -q 'e14-pgprobe up' $L || { log "ERROR probe not up: restoring"; exit 1; }
sleep 20
for c in $CASES; do SVC=${c%%:*}; MODE=${c##*:}; R=e14r4-$SVC-$MODE
  trim; LVM_ONLY=1 LVM_STOP=86.5 /root/quiet.sh >/dev/null || { log "HOLD local-lvm >= 86.5 % before $R: ending"; exit 1; }
  log "run $R"; bash /root/e14/e14-case.sh $R $SVC $MODE >> $L 2>&1 || log "run $R exit $?"
  t0=$(cut -d' ' -f1 /root/e14/$R/t0 2>/dev/null); t1=$(cat /root/e14/$R/t1 2>/dev/null || date +%s)
  [ -n "$t0" ] && kc "bash /root/e2d/e2d-keyclean.sh $((t0-300))-$((t1+60)) --delete" 900 | sed "s/^/valkey keys $R: /" | tee -a $L
  sleep 180; kc "bash /root/e14/e14-streamrows.sh $t0" 120 | sed "s/^/rows $R: /" | tee -a $L
  kc "python3 /root/hope-prom.py 'sum(increase(stt_stream_job_closed_without_summary_total[$(( $(date +%s) - t0 + 60 ))s]))' 'sum by (pod) (stt_stream_job_closed_without_summary_total)'" 120 | sed "s/^/metric $R: /" | tee -a $L
  kc "bash /root/e14/e14-silo-clean.sh $R" 300 | sed "s/^/silo $R: /" | tee -a $L
  for v in 620 621 622 623; do qm status $v | grep -q running || { log "ERROR VM $v not running after $R: ending"; exit 1; }; done
done
log "E14-CASES-DONE"

#!/bin/bash
# TASK-1184 E-14 (OD-20) one case, pve-node1: data-tier failure under modest load.
# usage: e14-case.sh <run> <pg|vault|silo> <podkill|vmstop>     env N_STREAMS (80) DUR (200) KAT (90) DOWN_S (60) LOAD_S (330)
# Load: at T0 e4-probe-e9 N_STREAMS x DUR s synthetic STT, 450 ms stagger; from T0+40 (after the ramp; the tenant throttle is
# 150 req/min for both) e17-driver 1 worker, 1.5 s apart (API writes, each with
# an AuditLog row in Postgres); a SILO object writer (silo-ha-0, e14-probe/<run>/, ~2/s); the Postgres probe pod runs throughout;
# 2 batch STT jobs (Temporal engine, 10-min WAV) at T0+60. Failure at +KAT:
#   podkill: kubectl delete pod --grace-period=0 --force of the leader (pg primary / vault active / silo-ha-2)
#   vmstop : qm stop the VM of that pod (620 or 623 only: 621 = Traefik, 622 = the probe pod), qm start after DOWN_S
# Before a vmstop the other services' leaders are moved off the node (e14-isolate.sh) so one service fails at a time.
set -uo pipefail
R=$1; SVC=$2; MODE=$3; NS=${N_STREAMS:-80}; DUR=${DUR:-200}; KAT=${KAT:-90}; DOWN_S=${DOWN_S:-60}; LOAD_S=${LOAD_S:-330}
D=/root/e14/$R; mkdir -p $D; ev() { echo "$(date -u +%s.%N | cut -c1-14) $*" | tee -a $D/events.log; }
K='export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; N=hope-v2'
kc() { echo "$K; $1" | /root/gx.sh 610 ${2:-120} | grep -v '^\[exit' || true; }
vmof() { case $1 in lab-cpu-1) echo 620;; lab-cpu-2) echo 621;; lab-cpu-3) echo 622;; lab-cpu-4) echo 623;; esac; }
victim() { case $SVC in
  pg|vault) kc "bash /root/e14/e14-lead.sh" 90 | awk -v s=$SVC '$1==s{print $2, $3}' ;;
  silo) kc "kubectl -n \$N get pod hope-silo-ha-2 -o jsonpath='{.metadata.name} {.spec.nodeName}'" 30 ;; esac; }
ev "run=$R svc=$SVC mode=$MODE n=$NS dur=$DUR kill_at=$KAT down_s=$DOWN_S load_s=$LOAD_S"
kc "bash /root/e14/e14-lead.sh; bash /root/e14/e14-check.sh" 180 | sed 's/^/before: /' >> $D/events.log
set -- $(victim); VP=${1:-}; VN=${2:-}; ev "victim-candidate $VP on $VN"
if [ "$MODE" = vmstop ]; then
  for t in 1 2 3; do case $VN in lab-cpu-1|lab-cpu-4) break;; esac
    ev "victim node $VN not stoppable (621 Traefik / 622 probe pod): moving the $SVC leader"
    case $SVC in
      pg) tgt=$(kc "kubectl -n \$N get pod -l cnpg.io/cluster=hope-pg,cnpg.io/instanceRole=replica -o jsonpath='{range .items[*]}{.metadata.name} {.spec.nodeName}{\"\\n\"}{end}'" 30 | awk '$2=="lab-cpu-1"||$2=="lab-cpu-4"{print $1; exit}')
          ev "pg switchover to $tgt"; kc "kubectl -n \$N patch cluster.postgresql.cnpg.io hope-pg --subresource=status --type=merge -p '{\"status\":{\"targetPrimary\":\"$tgt\",\"targetPrimaryTimestamp\":\"$(date -u +%Y-%m-%dT%H:%M:%SZ)\",\"phase\":\"Switchover in progress\",\"phaseReason\":\"E-14 move off $VN\"}}'" 30 >> $D/events.log
          for j in $(seq 1 60); do c=$(kc "kubectl -n \$N get cluster.postgresql.cnpg.io hope-pg -o jsonpath='{.status.currentPrimary} {.status.phase}'" 20); [ "${c%% *}" = "$tgt" ] && echo "$c" | grep -q healthy && break; sleep 5; done; ev "pg now $c" ;;
      vault) ev "vault: graceful delete of active $VP"; kc "kubectl -n \$N delete pod $VP --wait=false" 30 >> $D/events.log; sleep 40; kc "kubectl -n \$N wait --for=condition=Ready pod/$VP --timeout=300s" 330 >> $D/events.log ;;
      silo) ev "ERROR silo victim fixed to hope-silo-ha-2"; exit 2 ;;
    esac
    set -- $(victim); VP=${1:-}; VN=${2:-}; ev "victim-candidate $VP on $VN"; done
  case $VN in lab-cpu-1|lab-cpu-4) ;; *) ev "ERROR no stoppable victim node ($VN): case skipped"; exit 2;; esac
  kc "bash /root/e14/e14-isolate.sh $VN $SVC" 900 | sed 's/^/isolate: /' | tee -a $D/events.log
  sleep 20; kc "bash /root/e14/e14-check.sh" 120 | sed 's/^/pre-check: /' >> $D/events.log
fi
T0=$(date +%s); TS=$(date -u +%Y-%m-%dT%H:%M:%SZ); echo "$T0 $TS" > $D/t0
kc "python3 /root/hope-prom.py 'ALERTS{alertstate=\"firing\"}' | grep \"{'\"" 60 > $D/alerts-baseline.txt
kc "for u in e14watch e14api e14silo; do systemctl stop \$u-$R >/dev/null 2>&1; systemctl reset-failed \$u-$R >/dev/null 2>&1; done
  mkdir -p /root/e14/$R; systemd-run --quiet --collect --unit=e14watch-$R bash /root/e14/e14-watch.sh /root/e14/$R/watch.txt $(( LOAD_S + 900 ))
  systemd-run --quiet --collect --unit=e14api-$R bash -c 'sleep 40; exec python3 /root/e17/e17-driver.py /root/e14/$R/api.jsonl ${R//-/_} 1 $(( LOAD_S - 40 )) 1.5'
  systemd-run --quiet --collect --unit=e14silo-$R bash /root/e14/e14-silo-writer.sh $R $LOAD_S /root/e14/$R/silo-writer.txt
  echo load-started" 60 >> $D/events.log
echo "systemctl reset-failed e14probe-$R >/dev/null 2>&1; rm -rf /opt/loadgen/results/e14-$R; systemd-run --quiet --collect --unit=e14probe-$R --working-directory=/opt/loadgen /bin/bash -c 'set -a; . /root/lab-secrets/loadgen.env; set +a; export HOPE_API_URL=http://api.hope.invalid HOPE_STT_AGENT_SLUG=realtime-transcription-en; exec /opt/node/bin/node e4-probe-e9.mjs --n $NS --duration-s $DUR --hold-s 0 --stagger-ms 450 --out /opt/loadgen/results/e14-$R --audio audio/synthetic-0.wav > /opt/loadgen/results/e14-$R.log 2>&1'" | /root/gx.sh 630 30 >/dev/null 2>&1
ev "load-started (probe, api driver, silo writer, watcher)"
sleep 60; kc "systemd-run --quiet --collect --working-directory=/root/e17 --unit=e14batch-$R bash -c 'python3 /root/e17/e17t-submit.py submit /root/e14/$R/batch.jsonl 2 0 lab-realtime-transcription-vllm /root/e17/e17t-10min.wav > /root/e14/$R/batch-submit.txt 2>&1'; echo batch-submitted" 30 >> $D/events.log; ev "batch-submit"
sleep $(( T0 + KAT - $(date +%s) > 0 ? T0 + KAT - $(date +%s) : 0 ))
set -- $(victim); VP=${1:-}; VN=${2:-}; ev "victim $VP on $VN"
case $MODE in
  podkill) ev "kill podkill $VP"; kc "kubectl -n \$N delete pod $VP --grace-period=0 --force >/dev/null 2>&1; echo deleted" 60 >/dev/null ;;
  vmstop) VM=$(vmof $VN); case $VM in 620|623) ;; *) ev "ERROR vmstop refused for $VN"; exit 2;; esac
    ev "kill vmstop qm-stop $VM ($VN) holding $VP"; qm stop $VM >/dev/null 2>&1; ev "node-stopped $VM"
    ( sleep $DOWN_S; ev "qm-start $VM"; qm start $VM >/dev/null 2>&1; ev "node-started $VM" ) & ;;
esac
sleep $(( T0 + LOAD_S + 20 - $(date +%s) > 0 ? T0 + LOAD_S + 20 - $(date +%s) : 0 ))
[ "$MODE" = vmstop ] && { wait; for i in $(seq 1 120); do r=$(kc "kubectl get node $VN --no-headers | awk '{print \$2}'" 20 | head -1); [ "$r" = Ready ] && break; sleep 5; done; ev "node-ready $VN=$r"; }
for i in $(seq 1 60); do echo "systemctl is-active -q e14probe-$R && echo run || echo done" | /root/gx.sh 630 15 2>/dev/null | grep -q done && break; sleep 10; done; ev "probe-done"
echo "gzip -c /opt/loadgen/results/e14-$R/probe.json | base64 -w0" | /root/gx.sh 630 300 2>/dev/null | grep -v '^\[exit' | tr -d '\n' | base64 -d 2>/dev/null | gunzip > $D/probe.json
echo "grep -vE '^session [0-9]+ (resumed|closed|ack)' /opt/loadgen/results/e14-$R.log | sed -E 's/session [0-9]+/session N/' | sort | uniq -c | sort -rn | head -12" | /root/gx.sh 630 30 | grep -v '^\[exit' > $D/probe-errors.txt
kc "cd /root/e17 && timeout 1500 python3 e17t-submit.py poll /root/e14/$R/batch.jsonl 1400 > /root/e14/$R/batch-poll.txt 2>&1; tail -3 /root/e14/$R/batch-poll.txt; cat /root/e14/$R/batch.jsonl.final.json 2>/dev/null | head -c 1500" 1560 > $D/batch.txt; ev "batch-polled $(tail -c 300 $D/batch.txt | tr '\n' ' ')"
R0=$(date +%s); for i in $(seq 1 90); do c=$(kc "bash /root/e14/e14-check.sh" 180 | tail -1)
  echo "$c" | grep -qE 'pg=3/3 .*sync_standbys=2 vault_unsealed=3 vault_leaders=1 vault_raft_spread=[0-9] .*silo_servers=4 silo_drives_ok=4 valkey_replicas=2 pods_notready=0 nodes_notready=0' && break; sleep 10; done
ev "cluster-check after $(( $(date +%s) - R0 )) s: $c"
T1=$(date +%s); echo $T1 > $D/t1
kc "systemctl stop e14watch-$R >/dev/null 2>&1; kubectl -n \$N logs e14-pgprobe --since-time=$TS > /root/e14/$R/pgprobe.log 2>/dev/null; python3 /root/e14/e14-rpo.py /root/e14/$R/pgprobe.log $T0 $T1" 300 > $D/rpo.json; ev "rpo $(head -c 400 $D/rpo.json)"
kc "python3 /root/e14/e14-audit.py /root/e14/$R/api.jsonl /root/e14/$R/audit.txt >/dev/null 2>&1; cat /root/e14/$R/audit.txt | head -12" 300 > $D/audit.txt; ev "audit $(head -2 $D/audit.txt | tr '\n' ' ' | cut -c1-300)"
kc "bash /root/e14/e14-alerts.sh $T0 $T1" 120 > $D/alerts.txt
kc "bash /root/e14/e14-logs.sh $TS /root/e14/$R/logs" 600 > $D/logs-summary.txt
kc "kubectl -n \$N exec hope-silo-ha-0 -- mc --insecure ls n/hope-recordings-arcaai/e14-probe/$R/ 2>/dev/null | wc -l" 60 > $D/silo-present.txt
kc "kubectl -n \$N get pod -l cnpg.io/cluster=hope-pg -o wide --no-headers; kubectl -n \$N get pod -l app.kubernetes.io/name=vault -o wide --no-headers 2>/dev/null; kubectl -n \$N get pod -o wide --no-headers | grep -E '^hope-(vault|silo-ha)-'; bash /root/e14/e14-lead.sh" 120 > $D/members-after.txt
for f in watch.txt pgprobe.log api.jsonl silo-writer.txt batch.jsonl batch-poll.txt batch-submit.txt; do echo "gzip -c /root/e14/$R/$f 2>/dev/null | base64 -w0" | /root/gx.sh 610 300 2>/dev/null | grep -v '^\[exit' | tr -d '\n' | base64 -d 2>/dev/null > $D/$f.gz; done
echo "cd /root/e14/$R && tar czf - logs 2>/dev/null | base64 -w0" | /root/gx.sh 610 300 2>/dev/null | grep -v '^\[exit' | tr -d '\n' | base64 -d 2>/dev/null > $D/logs.tgz
pvesm status | grep local-lvm > $D/local-lvm.txt
ev "done"

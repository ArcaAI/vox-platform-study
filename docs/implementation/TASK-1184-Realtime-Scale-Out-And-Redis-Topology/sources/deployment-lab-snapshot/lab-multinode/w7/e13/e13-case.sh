#!/bin/bash
# TASK-1184 E-13 one case, pve-node1: N live synthetic STT sessions (e4-probe-r4.mjs) through hope-api on the Valkey CLUSTER, a
# fault at +KAT s, acked frames verified through the cluster (e13-verify.py) while the sessions hold.
# usage: e13-case.sh <run> <podkill|reshard|none> [n=100] [dur=200] [kill-at=90] [hold=120]
#   podkill  kubectl delete pod --grace-period=0 --force of the VICTIM-th primary (env VICTIM, 0-2, in CLUSTER NODES order)
#   reshard  valkey-cli --cluster reshard: SLOTS (1000) slots from that primary to the next one, live (MIGRATE of the keys,
#            stream consumer groups included); README §8.3 "consumer groups across a slot migration"
set -uo pipefail
R=$1; C=$2; NS=${3:-100}; DUR=${4:-200}; KAT=${5:-90}; HOLD=${6:-120}; STAGGER=${STAGGER:-450}; RAMP=$(( NS * STAGGER / 1000 )); VI=${VICTIM:-0}; SLOTS=${SLOTS:-1000}
D=/root/e13/$R; mkdir -p $D; ev() { echo "$(date -u +%s.%N | cut -c1-14) $*" | tee -a $D/events.log; }
K='export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; N=hope-v2'
kc() { echo "$K; $1" | /root/gx.sh 610 ${2:-120} | grep -v '^\[exit' || true; }
nodes() { kc "for p in 0 1 2 3 4 5; do n=\$(timeout 5 kubectl -n \$N exec hope-valkey-cluster-\$p -c valkey -- sh -c 'valkey-cli --no-auth-warning cluster nodes' </dev/null 2>/dev/null) && [ -n \"\$n\" ] && { echo \"\$n\" | awk '{split(\$2,a,\",\"); h=a[2]; sub(/\\..*/,\"\",h); print \$1, h, \$3, \$4, \$9}'; break; }; done" 60; }
ev "run=$R case=$C n=$NS duration=$DUR kill_at=$KAT hold=$HOLD stagger_ms=$STAGGER ramp_s=$RAMP victim_idx=$VI slots=$SLOTS"
kc "kubectl -n \$N get pod -o wide --no-headers | grep -E '^hope-(valkey-cluster|api|stt-[0-9a-f])' | awk '{print \$1, \$3, \$7}'" 60 | sed 's/^/pods-before: /' >> $D/events.log
nodes | sed 's/^/nodes-before: /' >> $D/events.log
kc "systemctl stop e13watch-$R >/dev/null 2>&1; systemctl reset-failed e13watch-$R >/dev/null 2>&1; rm -f /root/e13/$R-watch.txt; systemd-run --quiet --collect --unit=e13watch-$R bash /root/e13/e13-watch.sh /root/e13/$R-watch.txt $(( RAMP + DUR + HOLD + 300 )); echo watch-started" 30 >> $D/events.log
echo "systemctl reset-failed e13probe-$R >/dev/null 2>&1; rm -rf /opt/loadgen/results/e13-$R; systemd-run --quiet --collect --unit=e13probe-$R --working-directory=/opt/loadgen /bin/bash -c 'set -a; . /root/lab-secrets/loadgen.env; set +a; export HOPE_API_URL=http://api.hope.invalid HOPE_STT_AGENT_SLUG=realtime-transcription-en; exec /opt/node/bin/node e4-probe-r4.mjs --n $NS --duration-s $DUR --hold-s $HOLD --stagger-ms $STAGGER --out /opt/loadgen/results/e13-$R --audio audio/synthetic-0.wav > /opt/loadgen/results/e13-$R.log 2>&1'" | /root/gx.sh 630 30 >/dev/null 2>&1
T0=$(date +%s); ev "probe-started"; sleep $KAT
M=$(nodes | awk '$3 ~ /master/ && $3 !~ /fail/ && $5 != ""' | sort -k2); echo "$M" | sed 's/^/masters: /' >> $D/events.log
VLINE=$(echo "$M" | sed -n "$((VI + 1))p"); set -- $VLINE; VID=${1:-}; VP=${2:-}
TLINE=$(echo "$M" | sed -n "$(( (VI + 1) % 3 + 1 ))p"); set -- $TLINE; TID=${1:-}; TP=${2:-}
VN=$(kc "kubectl -n \$N get pod $VP -o jsonpath='{.spec.nodeName}'" 30 | tail -1)
REP=$(nodes | awk -v v=$VID '$4==v{print $2}' | head -1); ev "victim $VP ($VID) on $VN, replica $REP"
case $C in
  podkill) ev "kill podkill $VP"; kc "kubectl -n \$N delete pod $VP --grace-period=0 --force >/dev/null 2>&1; echo deleted" 60 >/dev/null
    TK=$(date +%s.%N)
    # r2 (after e13-2-podkill): also ends when the KILLED pod is back as master with cluster_state:ok (the StatefulSet recreated
    # it before the replica was promoted, so no failover happened); r1 waited for a promotion only (~11 min) and verified late.
    for i in $(seq 1 120); do s=$(nodes); r=$(echo "$s" | awk -v h=$REP '$2==h{print $3}'); vf=$(echo "$s" | awk -v h=$VP '$2==h{print $3}'); st=$(kc "kubectl -n \$N exec $REP -c valkey -- sh -c 'valkey-cli --no-auth-warning cluster info' | grep -o 'cluster_state:[a-z]*'" 20 | tail -1)
      echo "$(date +%s.%N | cut -c1-14) replica $REP flags=$r victim $VP flags=$vf $st" >> $D/failover.log
      echo "$r" | grep -q master && [ "$st" = cluster_state:ok ] && { ev "switch-observed $REP master, $st after $(echo "$(date +%s.%N) - $TK" | bc | cut -c1-5) s"; break; }
      [ $i -gt 1 ] && echo "$vf" | grep -q master && ! echo "$vf" | grep -q fail && [ "$st" = cluster_state:ok ] && { ev "no-failover: $VP back as master, $st after $(echo "$(date +%s.%N) - $TK" | bc | cut -c1-5) s"; break; }
      sleep 1; done ;;
  reshard) ev "kill reshard $SLOTS slots $VP -> $TP"
    kc "kubectl -n \$N exec hope-valkey-cluster-0 -c valkey -- sh -c 'valkey-cli --no-auth-warning --cluster reshard hope-valkey-cluster-0.hope-valkey-cluster-hl:6379 --cluster-from $VID --cluster-to $TID --cluster-slots $SLOTS --cluster-yes --cluster-timeout 60000 --cluster-pipeline 10' 2>&1 | grep -vE '^Moving slot [0-9]+ from' | tail -15; echo reshard-rc \$?" 1200 | sed 's/^/reshard: /' >> $D/events.log
    ev "reshard-done"; kc "kubectl -n \$N exec hope-valkey-cluster-0 -c valkey -- sh -c 'valkey-cli --no-auth-warning --cluster check hope-valkey-cluster-0.hope-valkey-cluster-hl:6379' 2>&1 | tail -12" 120 | sed 's/^/check: /' >> $D/events.log ;;
  none) ev "kill none (control)" ;;
esac
sleep $(( T0 + DUR + RAMP + 30 - $(date +%s) > 0 ? T0 + DUR + RAMP + 30 - $(date +%s) : 0 ))
ev "verify-start (sessions holding)"
pget() { echo "gzip -c /opt/loadgen/results/e13-$R/probe.json | base64 -w0" | /root/gx.sh 630 300 2>/dev/null | grep -v '^\[exit' | tr -d '\n' | base64 -d 2>/dev/null | gunzip > $1; }
pget $D/probe-pre.json; ev "probe-pre $(wc -c < $D/probe-pre.json) bytes"
/root/push.sh 610 /root/e13/$R-probe.json < $D/probe-pre.json >/dev/null
echo "$K; python3 /root/e13/e13-verify.py /root/e13/$R-probe.json" | /root/gx.sh 610 900 > $D/verify.json 2>$D/verify.err || true
ev "verify-end $(grep -o 'TOTAL.*' $D/verify.json $D/verify.err | head -1)"
if [ "$C" = reshard ]; then kc "for s in \$(python3 -c \"import json;print(' '.join(x['sessionId'] for x in json.load(open('/root/e13/$R-probe.json'))['sessions'][:100]))\"); do echo \"\$s \$(kubectl -n \$N exec hope-valkey-cluster-0 -c valkey -- sh -c \"valkey-cli --no-auth-warning cluster keyslot stt:{\$s}:audio; valkey-cli -c --no-auth-warning xinfo groups stt:{\$s}:audio\" </dev/null 2>&1 | tr '\n' ' ')\"; done" 900 > $D/groups-after.txt; fi
for i in $(seq 1 120); do echo "systemctl is-active -q e13probe-$R && echo run || echo done" | /root/gx.sh 630 15 2>/dev/null | grep -q done && break; sleep 10; done
sleep 15; ev "probe-done"; pget $D/probe.json
echo "tail -n 5 /opt/loadgen/results/e13-$R.log" | /root/gx.sh 630 30 > $D/probe-tail.txt 2>/dev/null
for i in $(seq 1 60); do c=$(kc "r=\$(kubectl -n \$N get pod -l app=hope-valkey-cluster --no-headers | grep -c ' 1/1 '); st=\$(kubectl -n \$N exec hope-valkey-cluster-0 -c valkey -- sh -c 'valkey-cli --no-auth-warning cluster info' </dev/null 2>/dev/null | grep -o 'cluster_state:[a-z]*'); m=\$(kubectl -n \$N exec hope-valkey-cluster-0 -c valkey -- sh -c 'valkey-cli --no-auth-warning cluster nodes' </dev/null 2>/dev/null | awk '\$3 ~ /master/ && \$3 !~ /fail/ && \$9 != \"\"' | wc -l); s=\$(kubectl -n \$N exec hope-valkey-cluster-0 -c valkey -- sh -c 'valkey-cli --no-auth-warning cluster nodes' </dev/null 2>/dev/null | awk '\$3 ~ /slave/ && \$8==\"connected\"' | wc -l); nr=\$(kubectl -n \$N get pod --no-headers | grep -v -E 'Completed|gpu-process-exporter' | awk '{split(\$2,a,\"/\"); if (a[1]!=a[2] || \$3!=\"Running\") print \$1}' | wc -l); echo \"ready=\$r/6 \$st masters=\$m replicas=\$s pods_notready=\$nr\"" 120 | tail -1)
  echo "$c" | grep -q 'ready=6/6 cluster_state:ok masters=3 replicas=3 pods_notready=0' && break; sleep 10; done
ev "cluster-check $c"
T1=$(date +%s); S=$(( T1 - T0 + 120 ))
nodes | sed 's/^/nodes-after: /' >> $D/events.log
kc "for p in 0 1 2 3 4 5; do for x in '' --previous; do kubectl -n \$N logs hope-valkey-cluster-\$p -c valkey \$x --since=${S}s 2>/dev/null | sed \"s/^/C\$p\${x:+-prev} /\"; done; done" 120 > $D/valkey.log
P='CROSSSLOT|MOVED|ASK |CLUSTERDOWN|TRYAGAIN|NOREPLICAS|READONLY|ClusterAllFailed|MaxRetriesPerRequest|ECONNREFUSED|ETIMEDOUT|Connection is closed|ClusterError|RedisClusterException|SlotNotCovered'
kc "for p in \$(kubectl -n \$N get pod -l app=hope-api -o name); do kubectl -n \$N logs \$p -c api --since=${S}s 2>/dev/null | sed \"s#^#\${p#pod/} #\"; done | gzip > /root/e13/$R-api.log.gz; for p in \$(kubectl -n \$N get pod -l app=hope-stt -o name); do kubectl -n \$N logs \$p -c stt --since=${S}s 2>/dev/null | sed \"s#^#\${p#pod/} #\"; done | gzip > /root/e13/$R-stt.log.gz; echo ok" 300 >/dev/null
for f in api stt; do echo "gzip -dc /root/e13/$R-$f.log.gz | gzip | base64 -w0" | /root/gx.sh 610 300 2>/dev/null | grep -v '^\[exit' | tr -d '\n' | base64 -d > $D/$f.log.gz 2>/dev/null; done
for f in api stt; do echo "$f $(gzip -dc $D/$f.log.gz | grep -cE "$P") lines matching; $(for k in CROSSSLOT MOVED CLUSTERDOWN TRYAGAIN NOREPLICAS READONLY; do printf '%s=%s ' $k $(gzip -dc $D/$f.log.gz | grep -c $k); done)"; done | sed 's/^/errors /' | tee -a $D/events.log >/dev/null
echo "gzip -c /root/e13/$R-watch.txt | base64 -w0" | /root/gx.sh 610 300 2>/dev/null | grep -v '^\[exit' | tr -d '\n' | base64 -d 2>/dev/null | gunzip > $D/watch.txt
W=$(( $(date +%s) - T0 + 60 ))
kc "for q in 'sum by (pod) (increase(stt_gateway_audio_resume_unwritten_seqs_total[${W}s]))' 'sum by (reason) (increase(stt_gateway_audio_ack_durability_unmet_total[${W}s]))' 'histogram_quantile(0.99, sum by (le) (rate(stt_gateway_audio_xadd_seconds_bucket[${W}s])))' 'histogram_quantile(0.99, sum by (le) (rate(stt_gateway_audio_ack_durability_wait_seconds_bucket[${W}s])))'; do python3 /root/hope-prom.py \"\$q\"; done" 120 > $D/metrics.txt
echo "$(date -u +%s) T0=$T0 T1=$T1" >> $D/events.log; pvesm status | grep local-lvm > $D/local-lvm.txt
ev "done"

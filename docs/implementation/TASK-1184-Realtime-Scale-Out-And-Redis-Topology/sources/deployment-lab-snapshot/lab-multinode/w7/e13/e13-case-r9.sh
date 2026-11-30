#!/bin/bash
# TASK-1184 E-13 one case, pve-node1: N live synthetic STT sessions (e4-probe-r4.mjs) through hope-api on the Valkey CLUSTER, a
# fault at +KAT s, acked frames verified through the cluster (e13-verify.py) while the sessions hold.
# r7 (E-13 §19, 2026-11-29; user's own word in the L-LAB session: "Yes, run r7 (Recommended)"): = e13-case-r6.sh plus EARLY_S:
#   a first verifier pass EARLY_S s after the fault (background, own pid, waited by pid only), while every session is held
#   (verify-early.json / probe-early.json); the normal pass is unchanged.
# r9 (E-13 §23, 2026-11-29; user's own word: "Yes, change and run r9 (Recommended)"): = e13-case-r7.sh for a 9-pod Cluster
#   (3 primaries x 2 replicas): every pod loop 0..8; the failover is any replica of the victim becoming master; the
#   cluster check wants 9/9 ready and 6 replicas; END_VERIFY=1 adds a verifier pass right after every session has ended
#   (verify-end.json), before the case's other collection steps.
# usage: e13-case-r9.sh <run> <podkill|reshard|none|vmstop|partition> [n=100] [dur=200] [kill-at=90] [hold=120]
# r6 (E-13 §16, 2026-11-29; user's own word in the L-LAB session: "Yes, run E-13 r6 (Recommended)"): = e13-case.sh plus
#   vmstop     qm stop the VM of the chosen primary (VICTIM_POD), qm start after DOWN_S (240) s. Waits only on that VM (no bare
#              `wait`, D-9); then the boot gate (findmnt /data /data-medisk, k3s-agent after the mounts) and the node's pods
#   partition  Chaos Mesh NetworkChaos partition, both ways, VICTIM_POD <-> every other pod in hope-v2, PART_S (60) s, then deleted
#              (finalizers forced as in E-6 r10)
#   VICTIM_POD picks the primary by pod name (the chain chooses it); otherwise VICTIM (index) as before. PROBE (default
#   e4-probe-r4.mjs). F-E13-9: CLUSTER SLOTS endpoints (items[j][0]) and every node's `myself` line before/after; acktl.txt:
#   30 s windows of acks by kind and durability unmet by reason from T0-30 to T0+420 every 15 s (Prometheus).
#   podkill  kubectl delete pod --grace-period=0 --force of the VICTIM-th primary (env VICTIM, 0-2, in CLUSTER NODES order)
#   reshard  valkey-cli --cluster reshard: SLOTS (1000) slots from that primary to the next one, live (MIGRATE of the keys,
#            stream consumer groups included); README §8.3 "consumer groups across a slot migration"
set -uo pipefail
R=$1; C=$2; NS=${3:-100}; DUR=${4:-200}; KAT=${5:-90}; HOLD=${6:-120}; STAGGER=${STAGGER:-450}; RAMP=$(( NS * STAGGER / 1000 )); VI=${VICTIM:-0}; SLOTS=${SLOTS:-1000}
D=/root/e13/$R; mkdir -p $D; ev() { echo "$(date -u +%s.%N | cut -c1-14) $*" | tee -a $D/events.log; }
K='export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; N=hope-v2'
kc() { echo "$K; $1" | /root/gx.sh 610 ${2:-120} | grep -v '^\[exit' || true; }
nodes() { kc "for p in 0 1 2 3 4 5 6 7 8; do n=\$(timeout 5 kubectl -n \$N exec hope-valkey-cluster-\$p -c valkey -- sh -c 'valkey-cli --no-auth-warning cluster nodes' </dev/null 2>/dev/null) && [ -n \"\$n\" ] && { echo \"\$n\" | awk '{split(\$2,a,\",\"); h=a[2]; sub(/\\..*/,\"\",h); print \$1, h, \$3, \$4, \$9}'; break; }; done" 60; }
slots9() {  # CLUSTER SLOTS endpoints: every range's items[j][0] per node entry; IP-looking ones are flagged
  kc "for p in 0 1 2 3 4 5 6 7 8; do j=\$(timeout 5 kubectl -n \$N exec hope-valkey-cluster-\$p -c valkey -- sh -c 'valkey-cli --no-auth-warning --json cluster slots' </dev/null 2>/dev/null) && [ -n \"\$j\" ] && { echo \"\$j\" | python3 -c \"import json,re,sys; d=json.load(sys.stdin); ip=0
for r in d:
  e=[str(n[0]) for n in r[2:]]; ip+=sum(1 for x in e if re.fullmatch(r'[0-9.]+',x)); print(r[0],'-',r[1],' '.join(e))
print('ip_endpoints',ip)\"; break; }; done" 60; }
myself9() { kc "for p in 0 1 2 3 4 5 6 7 8; do echo \"hope-valkey-cluster-\$p ip=\$(kubectl -n \$N get pod hope-valkey-cluster-\$p -o jsonpath='{.status.podIP}') \$(timeout 5 kubectl -n \$N exec hope-valkey-cluster-\$p -c valkey -- sh -c 'valkey-cli --no-auth-warning cluster nodes' </dev/null 2>/dev/null | grep myself | cut -d' ' -f1-3)\"; done" 90; }
ev "run=$R case=$C n=$NS duration=$DUR kill_at=$KAT hold=$HOLD stagger_ms=$STAGGER ramp_s=$RAMP victim_idx=$VI slots=$SLOTS"
kc "kubectl -n \$N get pod -o wide --no-headers | grep -E '^hope-(valkey-cluster|api|stt-[0-9a-f])' | awk '{print \$1, \$3, \$7}'" 60 | sed 's/^/pods-before: /' >> $D/events.log
nodes | sed 's/^/nodes-before: /' >> $D/events.log
slots9 | sed 's/^/slots-before: /' >> $D/events.log; myself9 | sed 's/^/myself-before: /' >> $D/events.log
kc "systemctl stop e13watch-$R >/dev/null 2>&1; systemctl reset-failed e13watch-$R >/dev/null 2>&1; rm -f /root/e13/$R-watch.txt; systemd-run --quiet --collect --unit=e13watch-$R bash /root/e13/e13-watch.sh /root/e13/$R-watch.txt $(( RAMP + DUR + HOLD + 300 )); echo watch-started" 30 >> $D/events.log
echo "systemctl reset-failed e13probe-$R >/dev/null 2>&1; rm -rf /opt/loadgen/results/e13-$R; systemd-run --quiet --collect --unit=e13probe-$R --working-directory=/opt/loadgen /bin/bash -c 'set -a; . /root/lab-secrets/loadgen.env; set +a; export HOPE_API_URL=http://api.hope.invalid HOPE_STT_AGENT_SLUG=realtime-transcription-en; exec /opt/node/bin/node ${PROBE:-e4-probe-r4.mjs} --n $NS --duration-s $DUR --hold-s $HOLD --stagger-ms $STAGGER --out /opt/loadgen/results/e13-$R --audio audio/synthetic-0.wav > /opt/loadgen/results/e13-$R.log 2>&1'" | /root/gx.sh 630 30 >/dev/null 2>&1
T0=$(date +%s); ev "probe-started"; sleep $KAT
M=$(nodes | awk '$3 ~ /master/ && $3 !~ /fail/ && $5 != ""' | sort -k2); echo "$M" | sed 's/^/masters: /' >> $D/events.log
if [ -n "${VICTIM_POD:-}" ]; then VLINE=$(echo "$M" | awk -v p=$VICTIM_POD '$2==p'); else VLINE=$(echo "$M" | sed -n "$((VI + 1))p"); fi; set -- $VLINE; VID=${1:-}; VP=${2:-}
[ -n "$VP" ] || { ev "ERROR victim ${VICTIM_POD:-idx $VI} is not a primary now"; }
TLINE=$(echo "$M" | sed -n "$(( (VI + 1) % 3 + 1 ))p"); set -- $TLINE; TID=${1:-}; TP=${2:-}
VN=$(kc "kubectl -n \$N get pod $VP -o jsonpath='{.spec.nodeName}'" 30 | tail -1)
REPS=$(nodes | awk -v v=$VID '$4==v{print $2}' | tr '\n' ' '); REP=${REPS%% *}; ev "victim $VP ($VID) on $VN, replicas $REPS"
pget() { echo "gzip -c /opt/loadgen/results/e13-$R/probe.json | base64 -w0" | /root/gx.sh 630 300 2>/dev/null | grep -v '^\[exit' | tr -d '\n' | base64 -d 2>/dev/null | gunzip > $1; }
EPID=; if [ -n "${EARLY_S:-}" ]; then ( sleep $EARLY_S; ev "verify-early-start (T+~$EARLY_S s, every session held)"; pget $D/probe-early.json
    /root/push.sh 610 /root/e13/$R-probe-early.json < $D/probe-early.json >/dev/null
    echo "$K; python3 /root/e13/e13-verify.py /root/e13/$R-probe-early.json" | /root/gx.sh 610 900 > $D/verify-early.json 2>$D/verify-early.err
    ev "verify-early-end $(grep -o 'TOTAL.*' $D/verify-early.json $D/verify-early.err | head -1)" ) & EPID=$!; fi
case $C in
  podkill) ev "kill podkill $VP"; kc "kubectl -n \$N delete pod $VP --grace-period=0 --force >/dev/null 2>&1; echo deleted" 60 >/dev/null
    TK=$(date +%s.%N)
    # r2 (after e13-2-podkill): also ends when the KILLED pod is back as master with cluster_state:ok (the StatefulSet recreated
    # it before the replica was promoted, so no failover happened); r1 waited for a promotion only (~11 min) and verified late.
    for i in $(seq 1 120); do s=$(nodes); r=""; for x in $REPS; do f=$(echo "$s" | awk -v h=$x '$2==h{print $3}'); echo "$f" | grep -q master && { REP=$x; r=$f; }; done; [ -n "$r" ] || r=$(echo "$s" | awk -v h=$REP '$2==h{print $3}'); vf=$(echo "$s" | awk -v h=$VP '$2==h{print $3}'); st=$(kc "kubectl -n \$N exec $REP -c valkey -- sh -c 'valkey-cli --no-auth-warning cluster info' | grep -o 'cluster_state:[a-z]*'" 20 | tail -1)
      echo "$(date +%s.%N | cut -c1-14) replica $REP flags=$r victim $VP flags=$vf $st" >> $D/failover.log
      echo "$r" | grep -q master && [ "$st" = cluster_state:ok ] && { ev "switch-observed $REP master, $st after $(echo "$(date +%s.%N) - $TK" | bc | cut -c1-5) s"; break; }
      [ $i -gt 1 ] && echo "$vf" | grep -q master && ! echo "$vf" | grep -q fail && [ "$st" = cluster_state:ok ] && { ev "no-failover: $VP back as master, $st after $(echo "$(date +%s.%N) - $TK" | bc | cut -c1-5) s"; break; }
      sleep 1; done ;;
  reshard) ev "kill reshard $SLOTS slots $VP -> $TP"
    kc "kubectl -n \$N exec hope-valkey-cluster-0 -c valkey -- sh -c 'valkey-cli --no-auth-warning --cluster reshard hope-valkey-cluster-0.hope-valkey-cluster-hl:6379 --cluster-from $VID --cluster-to $TID --cluster-slots $SLOTS --cluster-yes --cluster-timeout 60000 --cluster-pipeline 10' 2>&1 | grep -vE '^Moving slot [0-9]+ from' | tail -15; echo reshard-rc \$?" 1200 | sed 's/^/reshard: /' >> $D/events.log
    ev "reshard-done"; kc "kubectl -n \$N exec hope-valkey-cluster-0 -c valkey -- sh -c 'valkey-cli --no-auth-warning --cluster check hope-valkey-cluster-0.hope-valkey-cluster-hl:6379' 2>&1 | tail -12" 120 | sed 's/^/check: /' >> $D/events.log ;;
  none) ev "kill none (control)" ;;
  vmstop) VM=$((619 + ${VN##lab-cpu-})); case $VN in lab-cpu-[1-4]) ;; *) ev "ERROR victim node $VN is not lab-cpu-1..4"; VM=;; esac
    if [ -n "$VM" ]; then ev "kill vmstop qm-stop $VM ($VN) for ${DOWN_S:-240} s"; TK=$(date +%s.%N); qm stop $VM; ev "node-stopped $VM rc=$?"
      SW=0; while [ $(echo "$(date +%s.%N) < $TK + ${DOWN_S:-240}" | bc) = 1 ]; do
        if [ $SW = 0 ]; then s=$(nodes); r=""; for x in $REPS; do f=$(echo "$s" | awk -v h=$x '$2==h{print $3}'); echo "$f" | grep -q master && { REP=$x; r=$f; }; done; [ -n "$r" ] || r=$(echo "$s" | awk -v h=$REP '$2==h{print $3}'); vf=$(echo "$s" | awk -v h=$VP '$2==h{print $3}'); st=$(kc "kubectl -n \$N exec $REP -c valkey -- sh -c 'valkey-cli --no-auth-warning cluster info' | grep -o 'cluster_state:[a-z]*'" 20 | tail -1)
          echo "$(date +%s.%N | cut -c1-14) replica $REP flags=$r victim $VP flags=$vf $st" >> $D/failover.log
          echo "$r" | grep -q master && [ "$st" = cluster_state:ok ] && { ev "switch-observed $REP master, $st after $(echo "$(date +%s.%N) - $TK" | bc | cut -c1-5) s"; SW=1; }; fi
        sleep 1; done
      [ $SW = 0 ] && ev "NO-SWITCH observed in ${DOWN_S:-240} s"
      qm start $VM; ev "node-started $VM rc=$? after $(echo "$(date +%s.%N) - $TK" | bc | cut -c1-5) s"
      for i in $(seq 1 60); do sleep 10; u=$(echo 'printf "%s %s" "$(cut -d. -f1 /proc/uptime)" "$(systemctl is-system-running 2>/dev/null)"' | /root/gx.sh $VM 20 2>/dev/null | grep -v '^\[exit' | tail -1); set -- $u; [ -n "${1:-}" ] && [ "$1" -lt 900 ] && case "${2:-}" in running|degraded) break;; esac; done
      echo 'for m in /data /data-medisk; do findmnt -n -o TARGET,SOURCE --mountpoint $m || echo "$m NOT-mounted"; done; echo "k3s-agent=$(systemctl is-active k3s-agent)"; for x in $(systemd-escape -p --suffix=mount /data /data-medisk) k3s-agent.service; do echo "$x $(systemctl show -p ActiveState,ActiveEnterTimestamp,ActiveEnterTimestampMonotonic $x | tr "\n" " ")"; done; systemctl show -p RequiresMountsFor k3s-agent; ls /etc/systemd/system/k3s-agent.service.d/; sha256sum /etc/systemd/system/k3s-agent.service.d/10-wait-data-mounts.conf' | /root/gx.sh $VM 60 | grep -v '^\[exit' | sed 's/^/bootgate: /' >> $D/events.log
      grep -q 'bootgate: .*NOT-mounted' $D/events.log && ev "BOOTGATE: a data disk is NOT mounted on $VN (k3s-agent should hold)"
      # r9: user's word "Yes, if fsck was clean (Recommended)" (MEDISK_FIX=1): a held boot gate with a clean fsck is cleared here,
      # so the rejoin below can happen; an unclean fsck ends the case (no mount).
      if [ "${MEDISK_FIX:-0}" = 1 ] && grep -q 'bootgate: .*NOT-mounted' $D/events.log; then
        f=$(echo 'journalctl -b --no-pager | grep -E "systemd-fsck\[[0-9]+\]: lab-(medisk|data)" | tail -4' | /root/gx.sh $VM 30 | grep -v '^\[exit')
        echo "$f" | sed 's/^/medisk fsck: /' >> $D/events.log
        if echo "$f" | grep -q 'lab-medisk: clean,' && ! echo "$f" | grep -qiE 'error|unexpected|inconsisten|UNEXPECTED'; then
          ev "medisk-fix: fsck clean, mounting /data-medisk and starting k3s-agent on $VN"
          printf '%s\n' 'systemctl start "data\x2dmedisk.mount"; echo mount-rc=$?; findmnt -n -o TARGET,SOURCE /data; findmnt -n -o TARGET,SOURCE /data-medisk; systemctl start k3s-agent; echo k3s-rc=$?; sleep 5; echo k3s-agent=$(systemctl is-active k3s-agent)' | /root/gx.sh $VM 180 | grep -v '^\[exit' | sed 's/^/medisk fix: /' >> $D/events.log
          ev "medisk-fix-done $(grep -c '^medisk fix: /data-medisk' $D/events.log) mount line(s)"
        else ev "MEDISK-UNCLEAN: fsck not clean on $VN: not mounting (ask the user)"; fi; fi
      for i in $(seq 1 60); do f=$(nodes | awk -v h=$VP '$2==h{print $3}'); echo "$f" | grep -q slave && ! echo "$f" | grep -q fail && { ev "rejoined $VP flags=$f after $(echo "$(date +%s.%N) - $TK" | bc | cut -c1-6) s"; break; }; sleep 5; done
      myself9 | sed 's/^/myself-after-restart: /' >> $D/events.log; fi ;;
  partition) printf 'apiVersion: chaos-mesh.org/v1alpha1\nkind: NetworkChaos\nmetadata: {name: e13-%s, namespace: hope-v2}\nspec:\n  action: partition\n  mode: all\n  selector: {pods: {hope-v2: [%s]}}\n  direction: both\n  target:\n    mode: all\n    selector: {namespaces: [hope-v2]}\n' $R $VP > $D/chaos.yaml
    /root/push.sh 610 /root/e13/$R-chaos.yaml < $D/chaos.yaml >/dev/null
    ev "kill partition $VP <-> all hope-v2 pods for ${PART_S:-60} s"; TK=$(date +%s.%N); kc "kubectl apply -f /root/e13/$R-chaos.yaml" 30 >> $D/events.log; ev "chaos-applied"
    SW=0; while [ $(echo "$(date +%s.%N) < $TK + ${PART_S:-60}" | bc) = 1 ]; do
      if [ $SW = 0 ]; then s=$(nodes); r=""; for x in $REPS; do f=$(echo "$s" | awk -v h=$x '$2==h{print $3}'); echo "$f" | grep -q master && { REP=$x; r=$f; }; done; [ -n "$r" ] || r=$(echo "$s" | awk -v h=$REP '$2==h{print $3}'); st=$(kc "kubectl -n \$N exec $REP -c valkey -- sh -c 'valkey-cli --no-auth-warning cluster info' | grep -o 'cluster_state:[a-z]*'" 20 | tail -1)
        echo "$(date +%s.%N | cut -c1-14) replica $REP flags=$r $st" >> $D/failover.log
        echo "$r" | grep -q master && [ "$st" = cluster_state:ok ] && { ev "switch-observed $REP master, $st after $(echo "$(date +%s.%N) - $TK" | bc | cut -c1-5) s"; SW=1; }; fi
      sleep 1; done
    [ $SW = 0 ] && ev "NO-SWITCH observed in ${PART_S:-60} s"
    kc "kubectl -n \$N delete networkchaos e13-$R --ignore-not-found --wait=false" 30 >> $D/events.log; ev "chaos-delete-requested"
    for i in $(seq 1 25); do g=$(kc "kubectl -n \$N get networkchaos e13-$R --no-headers 2>/dev/null | wc -l" 20 | tail -1); [ "$g" = 0 ] && break
      [ $i = 5 ] && { kc "kubectl -n \$N annotate networkchaos e13-$R chaos-mesh.org/cleanFinalizer=forced --overwrite" 20 >> $D/events.log; ev "chaos-finalizer-forced"; }
      [ $i = 10 ] && { kc "kubectl -n \$N patch networkchaos e13-$R --type=merge -p '{\"metadata\":{\"finalizers\":[]}}'" 20 >> $D/events.log; ev "chaos-finalizers-cleared"; }; sleep 2; done
    ev "chaos-gone=$([ "$g" = 0 ] && echo yes || echo NO) networkchaos-left=$(kc "kubectl get networkchaos -A --no-headers 2>/dev/null | wc -l" 20 | tail -1)"
    for i in $(seq 1 60); do f=$(nodes | awk -v h=$VP '$2==h{print $3}'); echo "$f" | grep -q slave && ! echo "$f" | grep -q fail && { ev "rejoined $VP flags=$f after $(echo "$(date +%s.%N) - $TK" | bc | cut -c1-6) s"; break; }; sleep 5; done
    myself9 | sed 's/^/myself-after-heal: /' >> $D/events.log ;;
esac
sleep $(( T0 + DUR + RAMP + 30 - $(date +%s) > 0 ? T0 + DUR + RAMP + 30 - $(date +%s) : 0 ))
[ -n "$EPID" ] && wait $EPID
ev "verify-start (sessions holding)"
pget $D/probe-pre.json; ev "probe-pre $(wc -c < $D/probe-pre.json) bytes"
/root/push.sh 610 /root/e13/$R-probe.json < $D/probe-pre.json >/dev/null
echo "$K; python3 /root/e13/e13-verify.py /root/e13/$R-probe.json" | /root/gx.sh 610 900 > $D/verify.json 2>$D/verify.err || true
ev "verify-end $(grep -o 'TOTAL.*' $D/verify.json $D/verify.err | head -1)"
if [ "$C" = reshard ]; then kc "for s in \$(python3 -c \"import json;print(' '.join(x['sessionId'] for x in json.load(open('/root/e13/$R-probe.json'))['sessions'][:100]))\"); do echo \"\$s \$(kubectl -n \$N exec hope-valkey-cluster-0 -c valkey -- sh -c \"valkey-cli --no-auth-warning cluster keyslot stt:{\$s}:audio; valkey-cli -c --no-auth-warning xinfo groups stt:{\$s}:audio\" </dev/null 2>&1 | tr '\n' ' ')\"; done" 900 > $D/groups-after.txt; fi
for i in $(seq 1 120); do echo "systemctl is-active -q e13probe-$R && echo run || echo done" | /root/gx.sh 630 15 2>/dev/null | grep -q done && break; sleep 10; done
sleep 15; ev "probe-done"; pget $D/probe.json
if [ "${END_VERIFY:-0}" = 1 ]; then ev "verify-end-of-sessions-start"; /root/push.sh 610 /root/e13/$R-probe-final.json < $D/probe.json >/dev/null
  echo "$K; python3 /root/e13/e13-verify.py /root/e13/$R-probe-final.json" | /root/gx.sh 610 900 > $D/verify-end.json 2>$D/verify-end.err || true
  ev "verify-end-of-sessions $(grep -o 'TOTAL.*' $D/verify-end.json $D/verify-end.err | head -1)"; fi
echo "tail -n 5 /opt/loadgen/results/e13-$R.log" | /root/gx.sh 630 30 > $D/probe-tail.txt 2>/dev/null
for i in $(seq 1 60); do c=$(kc "r=\$(kubectl -n \$N get pod -l app=hope-valkey-cluster --no-headers | grep -c ' 1/1 '); st=\$(kubectl -n \$N exec hope-valkey-cluster-0 -c valkey -- sh -c 'valkey-cli --no-auth-warning cluster info' </dev/null 2>/dev/null | grep -o 'cluster_state:[a-z]*'); m=\$(kubectl -n \$N exec hope-valkey-cluster-0 -c valkey -- sh -c 'valkey-cli --no-auth-warning cluster nodes' </dev/null 2>/dev/null | awk '\$3 ~ /master/ && \$3 !~ /fail/ && \$9 != \"\"' | wc -l); s=\$(kubectl -n \$N exec hope-valkey-cluster-0 -c valkey -- sh -c 'valkey-cli --no-auth-warning cluster nodes' </dev/null 2>/dev/null | awk '\$3 ~ /slave/ && \$8==\"connected\"' | wc -l); nr=\$(kubectl -n \$N get pod --no-headers | grep -v -E 'Completed|gpu-process-exporter' | awk '{split(\$2,a,\"/\"); if (a[1]!=a[2] || \$3!=\"Running\") print \$1}' | wc -l); echo \"ready=\$r/9 \$st masters=\$m replicas=\$s pods_notready=\$nr\"" 120 | tail -1)
  echo "$c" | grep -q 'ready=9/9 cluster_state:ok masters=3 replicas=6 pods_notready=0' && break; sleep 10; done
ev "cluster-check $c"
T1=$(date +%s); S=$(( T1 - T0 + 120 ))
nodes | sed 's/^/nodes-after: /' >> $D/events.log
kc "for p in 0 1 2 3 4 5 6 7 8; do for x in '' --previous; do kubectl -n \$N logs hope-valkey-cluster-\$p -c valkey \$x --since=${S}s 2>/dev/null | sed \"s/^/C\$p\${x:+-prev} /\"; done; done" 120 > $D/valkey.log
P='CROSSSLOT|MOVED|ASK |CLUSTERDOWN|TRYAGAIN|NOREPLICAS|READONLY|ClusterAllFailed|MaxRetriesPerRequest|ECONNREFUSED|ETIMEDOUT|Connection is closed|ClusterError|RedisClusterException|SlotNotCovered'
kc "for p in \$(kubectl -n \$N get pod -l app=hope-api -o name); do kubectl -n \$N logs \$p -c api --since=${S}s 2>/dev/null | sed \"s#^#\${p#pod/} #\"; done | gzip > /root/e13/$R-api.log.gz; for p in \$(kubectl -n \$N get pod -l app=hope-stt -o name); do kubectl -n \$N logs \$p -c stt --since=${S}s 2>/dev/null | sed \"s#^#\${p#pod/} #\"; done | gzip > /root/e13/$R-stt.log.gz; echo ok" 300 >/dev/null
for f in api stt; do echo "gzip -dc /root/e13/$R-$f.log.gz | gzip | base64 -w0" | /root/gx.sh 610 300 2>/dev/null | grep -v '^\[exit' | tr -d '\n' | base64 -d > $D/$f.log.gz 2>/dev/null; done
for f in api stt; do echo "$f $(gzip -dc $D/$f.log.gz | grep -cE "$P") lines matching; $(for k in CROSSSLOT MOVED 'ASK ' CLUSTERDOWN TRYAGAIN NOREPLICAS READONLY; do printf '%s=%s ' "${k% }" $(gzip -dc $D/$f.log.gz | grep -c "$k"); done)"; done | sed 's/^/errors /' | tee -a $D/events.log >/dev/null
echo "gzip -c /root/e13/$R-watch.txt | base64 -w0" | /root/gx.sh 610 300 2>/dev/null | grep -v '^\[exit' | tr -d '\n' | base64 -d 2>/dev/null | gunzip > $D/watch.txt
W=$(( $(date +%s) - T0 + 60 ))
kc "for q in 'sum by (pod) (increase(stt_gateway_audio_resume_unwritten_seqs_total[${W}s]))' 'sum by (reason) (increase(stt_gateway_audio_ack_durability_unmet_total[${W}s]))' 'histogram_quantile(0.99, sum by (le) (rate(stt_gateway_audio_xadd_seconds_bucket[${W}s])))' 'histogram_quantile(0.99, sum by (le) (rate(stt_gateway_audio_ack_durability_wait_seconds_bucket[${W}s])))'; do python3 /root/hope-prom.py \"\$q\"; done" 120 > $D/metrics.txt
echo "$(date -u +%s) T0=$T0 T1=$T1" >> $D/events.log
slots9 | sed 's/^/slots-after: /' >> $D/events.log; myself9 | sed 's/^/myself-after: /' >> $D/events.log
TKI=${TK%.*}; if [ -n "$TKI" ]; then for o in $(seq -30 15 420); do echo "@@ $R $o"; kc "python3 /root/hope-prom.py --at $((TKI + o)) 'sum by (kind) (increase(stt_gateway_audio_ack_sent_total[30s]))' 'sum by (reason) (increase(stt_gateway_audio_ack_durability_unmet_total[30s]))' 'sum by (outcome) (increase(stt_gateway_audio_ack_durability_wait_seconds_count[30s]))'" 60; done > $D/acktl.txt; fi; pvesm status | grep local-lvm > $D/local-lvm.txt
ev "done"

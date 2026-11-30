#!/bin/bash
# TASK-1184 E-6 (AC-4) one case, pve-node1: N live synthetic STT sessions (e4-probe-e9.mjs, autoResume) over 3 gateways, Valkey
# primary failure at +KILL_AT s, then verify acked frames on the new primary while sessions hold.
# usage: e6-case.sh <run> <podkill|vmstop|partition|rolling> [n=300] [dur=100] [kill-at=45] [hold=150]
#   rolling   r4: kubectl rollout restart sts/hope-valkey (graceful, OrderedReady, preStop coordinated failover)
#   env PROBE (default e4-probe-e9.mjs) PROBE_ARGS (default --log-all); r4: PROBE=e4-probe-r4.mjs PROBE_ARGS= (vox-node @ 603010dd9)   env STAGGER (ms between creates,
# default 450: the tenant throttle is 150 requests/min; r1 used 100 and 149 of 300 creates got 429)
#   podkill   kubectl delete pod <primary> --grace-period=0 --force
#   vmstop    qm stop the lab VM that hosts the primary (620/622/623 only; never 621 = lab-cpu-2, Traefik); qm start after DOWN_S (60)
#   partition Chaos Mesh NetworkChaos: primary <-> the other two Valkey pods and the three Sentinels, both ways, PART_S (60) s;
#             the gateways can still reach the old primary (split-brain check)
#   vmstop-lag r10 (E-6 §18): vmstop, plus a Chaos Mesh NetworkChaos delay LAG_MS (300) on the primary -> LAG_POD (hope-valkey-2)
#             packets from +LAG_AT (85) s; LAG_PRIO (unset = leave 100; case B: 10) set on LAG_POD at the same time. After the stop the
#             chaos is deleted (forced finalizer clean-up after 20 s) and LAG_POD's priority set back to 100, BEFORE qm start.
set -uo pipefail
R=$1; C=$2; NS=${3:-300}; DUR=${4:-100}; KAT=${5:-45}; HOLD=${6:-150}; DOWN_S=${DOWN_S:-60}; PART_S=${PART_S:-60}; PROBE=${PROBE:-e4-probe-e9.mjs}; PROBE_ARGS=${PROBE_ARGS---log-all}; STAGGER=${STAGGER:-450}; RAMP=$(( NS * STAGGER / 1000 ))
LAG=0; LAG_POD=${LAG_POD:-hope-valkey-2}; LAG_MS=${LAG_MS:-300}; LAG_AT=${LAG_AT:-85}; LAG_PRIO=${LAG_PRIO:-}; [ "$C" = vmstop-lag ] && { LAG=1; C=vmstop; }; [ $LAG = 1 ] && [ -s /root/e6/lag_ms.override ] && LAG_MS=$(cat /root/e6/lag_ms.override)   # r10 §18.3: 500 ms for b1-b3 if a1 lagged < 100 KB
D=/root/e6/$R; mkdir -p $D; ev() { echo "$(date -u +%s.%N | cut -c1-14) $*" | tee -a $D/events.log; }
K='export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; N=hope-v2'
kc() { echo "$K; $1" | /root/gx.sh 610 ${2:-120} | grep -v '^\[exit' || true; }
prim() { kc "bash /root/e6/e6-prim.sh" 60 | tail -1; }
vmof() { case $1 in lab-cpu-1) echo 620;; lab-cpu-2) echo 621;; lab-cpu-3) echo 622;; lab-cpu-4) echo 623;; esac; }
[ $LAG = 1 ] && ev "lag-case lag_pod=$LAG_POD lag_ms=$LAG_MS lag_at=$LAG_AT lag_prio=${LAG_PRIO:-none}"
ev "run=$R case=$C probe=$PROBE args=$PROBE_ARGS n=$NS duration=$DUR kill_at=$KAT hold=$HOLD stagger_ms=$STAGGER ramp_s=$RAMP down_s=$DOWN_S part_s=$PART_S"
kc "kubectl -n \$N get pod -o wide --no-headers | grep -E '^hope-(valkey|api|stt-[0-9a-f]|silo-ha|vault)' | awk '{print \$1, \$3, \$7}'" 60 | sed 's/^/pods-before: /' >> $D/events.log
P0=$(prim); ev "primary-before $P0"
if [ "$C" = vmstop ]; then
  for t in 1 2 3; do set -- $P0; [ "$2" != lab-cpu-2 ] && break
    ev "primary on lab-cpu-2 (Traefik): SENTINEL FAILOVER try $t"
    kc "kubectl -n \$N exec hope-valkey-sentinel-0 -c sentinel -- sh -c 'REDISCLI_AUTH=\"\$(cat /valkey-users-secret/sentinel)\" valkey-cli --user sentinel -p 26379 SENTINEL FAILOVER hope'" 30 >> $D/events.log
    sleep 30; P0=$(prim); ev "primary now $P0"; done
  set -- $P0; [ "$2" = lab-cpu-2 ] && { ev "ERROR primary still on lab-cpu-2: case skipped"; exit 2; }
  sleep 20   # let the new replicas finish their sync before load
fi
kc "systemctl stop e6watch-$R >/dev/null 2>&1; systemctl reset-failed e6watch-$R >/dev/null 2>&1; rm -f /root/e6/$R-watch.txt; systemd-run --quiet --collect --unit=e6watch-$R bash /root/e6/e6-watch.sh /root/e6/$R-watch.txt $(( RAMP + DUR + HOLD + 300 )); echo watch-started" 30 >> $D/events.log
echo "systemctl reset-failed e6probe-$R >/dev/null 2>&1; rm -rf /opt/loadgen/results/e6-$R; systemd-run --quiet --collect --unit=e6probe-$R --working-directory=/opt/loadgen /bin/bash -c 'set -a; . /root/lab-secrets/loadgen.env; set +a; export HOPE_API_URL=http://api.hope.invalid HOPE_STT_AGENT_SLUG=realtime-transcription-en; exec /opt/node/bin/node $PROBE --n $NS --duration-s $DUR --hold-s $HOLD --stagger-ms $STAGGER $PROBE_ARGS --out /opt/loadgen/results/e6-$R --audio audio/synthetic-0.wav > /opt/loadgen/results/e6-$R.log 2>&1'" | /root/gx.sh 630 30 >/dev/null 2>&1
T0=$(date +%s); ev "probe-started"
if [ $LAG = 1 ]; then
  sleep $LAG_AT; LP=$(prim); set -- $LP; LVP=$1; ev "lag primary $LP"
  if [ "$LVP" = "$LAG_POD" ]; then ev "ERROR lag pod $LAG_POD is the primary: no lag applied (run invalid)"; else
    printf 'apiVersion: chaos-mesh.org/v1alpha1\nkind: NetworkChaos\nmetadata: {name: e6-%s, namespace: hope-v2}\nspec:\n  action: delay\n  mode: all\n  selector: {pods: {hope-v2: [%s]}}\n  direction: to\n  target:\n    mode: all\n    selector: {pods: {hope-v2: [%s]}}\n  delay: {latency: %sms, correlation: "0", jitter: 0ms}\n' "$R" "$LVP" "$LAG_POD" "$LAG_MS" > $D/chaos.yaml
    /root/push.sh 610 /root/e6/$R-chaos.yaml < $D/chaos.yaml >/dev/null
    kc "kubectl apply -f /root/e6/$R-chaos.yaml" 30 >> $D/events.log; ev "lag-applied $LVP -> $LAG_POD ${LAG_MS}ms"
    [ -n "$LAG_PRIO" ] && { kc "kubectl -n \$N exec $LAG_POD -c valkey -- sh -c 'REDISCLI_AUTH=\$(cat /valkey-users-secret/default) valkey-cli --no-auth-warning config set replica-priority $LAG_PRIO; REDISCLI_AUTH=\$(cat /valkey-users-secret/default) valkey-cli --no-auth-warning config get replica-priority' </dev/null | tr '\n' ' '" 30 | sed "s/^/lag-prio $LAG_POD: /" >> $D/events.log; ev "lag-prio-set $LAG_POD $LAG_PRIO"; }
  fi
  sleep $(( T0 + KAT - $(date +%s) > 0 ? T0 + KAT - $(date +%s) : 0 ))
else sleep $KAT; fi
P=$(prim); set -- $P; VP=$1; VN=$2; ev "victim $VP on $VN"
case $C in
  podkill) ev "kill podkill $VP"; kc "kubectl -n \$N delete pod $VP --grace-period=0 --force >/dev/null 2>&1; echo deleted" 60 >/dev/null ;;
  vmstop) VM=$(vmof $VN); case $VM in 620|622|623) ;; *) ev "ERROR vmstop refused for $VN ($VM)"; exit 2;; esac
    ev "kill vmstop qm-stop $VM ($VN)"; qm stop $VM >/dev/null 2>&1; ev "node-stopped $VM"
    ( TS=$(date +%s)
      if [ $LAG = 1 ]; then
        kc "kubectl -n \$N delete networkchaos e6-$R --ignore-not-found --wait=false" 30 >> $D/events.log; ev "lag-delete-requested"
        for i in $(seq 1 25); do g=$(kc "kubectl -n \$N get networkchaos e6-$R --no-headers 2>/dev/null | wc -l" 20 | tail -1); [ "$g" = 0 ] && break
          [ $i = 5 ] && { kc "kubectl -n \$N annotate networkchaos e6-$R chaos-mesh.org/cleanFinalizer=forced --overwrite" 20 >> $D/events.log; ev "lag-finalizer-forced"; }
          [ $i = 10 ] && { kc "kubectl -n \$N patch networkchaos e6-$R --type=merge -p '{\"metadata\":{\"finalizers\":[]}}'" 20 >> $D/events.log; ev "lag-finalizers-cleared"; }; sleep 2; done   # r10 a1: the daemon on the stopped VM never answers, so the forced annotation alone did not finish the delete
        ev "lag-gone=$([ "$g" = 0 ] && echo yes || echo NO) after $(( $(date +%s) - TS )) s"
        [ -n "$LAG_PRIO" ] && { kc "kubectl -n \$N exec $LAG_POD -c valkey -- sh -c 'REDISCLI_AUTH=\$(cat /valkey-users-secret/default) valkey-cli --no-auth-warning config set replica-priority 100' </dev/null" 30 >/dev/null; ev "lag-prio-reset $LAG_POD 100"; }
        for j in $(seq 1 60); do [ "$g" = 0 ] && break; sleep 5; g=$(kc "kubectl -n \$N get networkchaos e6-$R --no-headers 2>/dev/null | wc -l" 20 | tail -1); done
        [ "$g" = 0 ] || ev "ERROR lag chaos still present 5 min after the stop: starting the VM anyway"
      fi
      sleep $(( TS + DOWN_S - $(date +%s) > 0 ? TS + DOWN_S - $(date +%s) : 0 )); ev "qm-start $VM"; qm start $VM >/dev/null 2>&1; ev "node-started $VM" ) & ;;
  partition) OTH=$(for p in hope-valkey-0 hope-valkey-1 hope-valkey-2; do [ $p != $VP ] && printf '%s, ' $p; done)
    printf 'apiVersion: chaos-mesh.org/v1alpha1\nkind: NetworkChaos\nmetadata: {name: e6-%s, namespace: hope-v2}\nspec:\n  action: partition\n  mode: all\n  selector: {pods: {hope-v2: [%s]}}\n  direction: both\n  target:\n    mode: all\n    selector: {pods: {hope-v2: [%shope-valkey-sentinel-0, hope-valkey-sentinel-1, hope-valkey-sentinel-2]}}\n  duration: %ss\n' "$R" "$VP" "$OTH" "$PART_S" > $D/chaos.yaml
    /root/push.sh 610 /root/e6/$R-chaos.yaml < $D/chaos.yaml >/dev/null
    ev "kill partition $VP from {$OTH sentinels} for ${PART_S}s"; kc "kubectl apply -f /root/e6/$R-chaos.yaml" 30 >> $D/events.log ;;
  rolling) ev "kill rolling rollout-restart sts/hope-valkey (primary $VP)"; kc "kubectl -n \$N rollout restart sts/hope-valkey; echo restarted" 30 >> $D/events.log
    ( kc "kubectl -n \$N rollout status sts/hope-valkey --timeout=900s | tail -1" 960 | sed 's/^/rollout: /' >> $D/events.log; ev "rollout-done" ) & ;;
esac
TK=$(date +%s)
for i in $(seq 1 180); do n=$(prim); [ -n "$n" ] && [ "${n%% *}" != "$VP" ] && { ev "switch-observed $n after $(( $(date +%s) - TK )) s"; break; }; sleep 1; done
sleep $(( T0 + DUR + RAMP + 30 - $(date +%s) > 0 ? T0 + DUR + RAMP + 30 - $(date +%s) : 0 ))
ev "verify-start (sessions holding)"
pget() { echo "gzip -c /opt/loadgen/results/e6-$R/probe.json | base64 -w0" | /root/gx.sh 630 300 2>/dev/null | grep -v '^\[exit' | tr -d '\n' | base64 -d 2>/dev/null | gunzip > $1; }   # 300 sessions --log-all = ~3.5 MB: a plain cat times out the guest agent (r2 podkill)
pget $D/probe-pre.json; ev "probe-pre $(wc -c < $D/probe-pre.json) bytes"
/root/push.sh 610 /root/e6/$R-probe.json < $D/probe-pre.json >/dev/null
echo "$K; python3 /root/e6/e6-verify.py /root/e6/$R-probe.json" | /root/gx.sh 610 900 > $D/verify.json 2>$D/verify.err || true
ev "verify-end $(grep -o 'TOTAL.*' $D/verify.json $D/verify.err | head -1)"
for i in $(seq 1 120); do echo "systemctl is-active -q e6probe-$R && echo run || echo done" | /root/gx.sh 630 15 2>/dev/null | grep -q done && break; sleep 10; done
ev "probe-done"
pget $D/probe.json
echo "tail -n 5 /opt/loadgen/results/e6-$R.log" | /root/gx.sh 630 30 > $D/probe-tail.txt 2>/dev/null
[ "$C" = partition ] && { kc "kubectl -n hope-v2 delete networkchaos e6-$R --ignore-not-found" 60 >> $D/events.log; ev "chaos-deleted"; }
if [ "$C" = vmstop ]; then wait; for i in $(seq 1 120); do r=$(kc "kubectl get node $VN --no-headers | awk '{print \$2}'" 20 | head -1); [ "$r" = Ready ] && break; sleep 5; done; ev "node-ready $VN=$r"; fi
[ $LAG = 1 ] && ev "lag-residue networkchaos=$(kc "kubectl get networkchaos -A --no-headers 2>/dev/null | wc -l" 20 | tail -1) podnetworkchaos=$(kc "kubectl -n \$N get podnetworkchaos --no-headers 2>/dev/null | wc -l" 20 | tail -1) $(kc "kubectl -n \$N get podnetworkchaos -o jsonpath='{range .items[*]}{.metadata.name}:{.spec.tcs}{\" \"}{end}'" 20 | tail -1)"
# cluster check: all hope-v2 pods Ready (exporters with ImagePullBackOff excepted), primary has 2 online replicas, all Sentinels agree
for i in $(seq 1 90); do
  c=$(kc "nr=\$(kubectl -n \$N get pod --no-headers | grep -v -E 'Completed|gpu-process-exporter' | awk '{split(\$2,a,\"/\"); if (a[1]!=a[2] || \$3!=\"Running\") print \$1}' | wc -l)
    p=\$(bash /root/e6/e6-prim.sh | cut -d' ' -f1); rs=\$(kubectl -n \$N exec \$p -c valkey -- sh -c 'REDISCLI_AUTH=\$(cat /valkey-users-secret/default) valkey-cli --no-auth-warning info replication' </dev/null | grep -c 'state=online')
    ag=\$(for s in 0 1 2; do timeout 10 kubectl -n \$N exec hope-valkey-sentinel-\$s -c sentinel -- sh -c 'REDISCLI_AUTH=\"\$(cat /valkey-users-secret/sentinel)\" valkey-cli --user sentinel -p 26379 SENTINEL get-master-addr-by-name hope' </dev/null 2>/dev/null | head -1; done | sort -u | wc -l)
    echo \"notready=\$nr primary=\$p online_replicas=\$rs sentinel_views=\$ag\"" 120 | tail -1)
  echo "$c" | grep -q 'notready=0 .*online_replicas=2 sentinel_views=1' && break; sleep 10; done
ev "cluster-check $c"
T1=$(date +%s); S=$(( T1 - T0 + 120 ))
kc "for p in 0 1 2; do for x in '' --previous; do kubectl -n \$N logs hope-valkey-\$p -c valkey \$x --since=${S}s 2>/dev/null | sed \"s/^/V\$p\${x:+-prev} /\"; done; done" 120 > $D/valkey.log   # r6: Valkey's own log (PSYNC / full resync / AOF load)
kc "for s in 0 1 2; do kubectl -n \$N logs hope-valkey-sentinel-\$s -c sentinel --since=${S}s 2>/dev/null | sed \"s/^/S\$s /\"; done" 120 > $D/sentinel.log
kc "for p in \$(kubectl -n \$N get pod -l app=hope-api -o name); do kubectl -n \$N logs \$p -c api --since=${S}s 2>/dev/null | grep -iE 'redis|valkey|sentinel|shed|resum|grace|READONLY|NOREPLICAS|ECONN|ticket|ready|unwritten|ttl|durability|ack lag' | sed \"s#^#\${p#pod/} #\"; done | gzip > /root/e6/$R-api-trail.txt.gz; echo ok" 300 >/dev/null
echo "gzip -dc /root/e6/$R-api-trail.txt.gz | gzip | base64 -w0" | /root/gx.sh 610 300 2>/dev/null | grep -v '^\[exit' | tr -d '\n' | base64 -d > $D/api-trail.txt.gz 2>/dev/null
kc "for p in \$(kubectl -n \$N get pod -l app=hope-stt -o name); do kubectl -n \$N logs \$p -c stt --since=${S}s 2>/dev/null | grep -iE 'redis|valkey|redeliver|recover|claim|READONLY|NOREPLICAS|ConnectionError' | sed \"s#^#\${p#pod/} #\"; done" 300 | gzip > $D/stt-trail.txt.gz
echo "gzip -c /root/e6/$R-watch.txt | base64 -w0" | /root/gx.sh 610 300 2>/dev/null | grep -v '^\[exit' | tr -d '\n' | base64 -d 2>/dev/null | gunzip > $D/watch.txt
W=$(( $(date +%s) - T0 + 60 ))
kc "for q in 'sum by (pod) (increase(stt_gateway_audio_resume_unwritten_seqs_total[${W}s]))' 'sum by (pod) (increase(stt_gateway_audio_stream_ttl_refresh_failures_total[${W}s]))' 'sum by (reason) (increase(stt_gateway_audio_ack_durability_unmet_total[${W}s]))' 'sum by (outcome) (increase(stt_gateway_audio_ack_durability_seconds_count[${W}s]))'; do python3 /root/hope-prom.py \"\$q\"; done" 120 > $D/metrics.txt
pvesm status | grep local-lvm > $D/local-lvm.txt
ev "done"

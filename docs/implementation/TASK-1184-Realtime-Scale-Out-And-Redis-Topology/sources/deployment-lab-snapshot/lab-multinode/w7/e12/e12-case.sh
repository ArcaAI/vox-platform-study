#!/bin/bash
# TASK-1184 E-12 one case, pve-node1: N live synthetic STT sessions (e4-probe-r4.mjs) over 3 gateways; at +INJ_AT s a disk
# write throttle (cgroup v2 io.max, wiops=<W>) on the target for INJ_S s, then cleared; acked frames verified while sessions hold.
# IOChaos was the plan; it cannot inject into these pods (readOnlyRootFilesystem: toda "Read-only file system", pilot 2026-11-27).
# usage: e12-case.sh <run> <target> <wiops> [n=100] [dur=200] [inj_at=90] [inj_s=60] [hold=60]
#   target vk-primary | vk-replicas  container valkey of the Sentinel primary / of both replicas (device of its /data PV)
#          pg-primary                container postgres of the CNPG primary (device of its PGDATA PV)
#          etcd-leader | etcd-quorum k3s.service (embedded etcd) on the leader / on the leader + one follower, device of /
#   W=0: no throttle (control case)
set -uo pipefail
R=$1; TGT=$2; W=$3; NS=${4:-100}; DUR=${5:-200}; IAT=${6:-90}; IS=${7:-60}; HOLD=${8:-60}; STAGGER=${STAGGER:-450}; RAMP=$(( NS * STAGGER / 1000 ))
D=/root/e12/$R; mkdir -p $D; ev() { echo "$(date -u +%s.%N | cut -c1-14) $*" | tee -a $D/events.log; }
K='export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; N=hope-v2'
kc() { echo "$K; $1" | /root/gx.sh 610 ${2:-120} | grep -v '^\[exit' || true; }
vmof() { case $1 in lab-cpu-1) echo 620;; lab-cpu-2) echo 621;; lab-cpu-3) echo 622;; lab-cpu-4) echo 623;; lab-srv-1) echo 610;; lab-srv-2) echo 611;; lab-srv-3) echo 612;; esac; }
VC='REDISCLI_AUTH=$(cat /valkey-users-secret/default) valkey-cli --no-auth-warning'
vall() { kc "for p in 0 1 2; do echo \"hope-valkey-\$p \$(kubectl -n \$N exec hope-valkey-\$p -c valkey -- sh -c '$1' </dev/null 2>&1 | tr -d '\r' | tr '\n' ' ')\"; done" 120; }
ev "run=$R target=$TGT wiops=$W n=$NS duration=$DUR inj_at=$IAT inj_s=$IS hold=$HOLD stagger_ms=$STAGGER ramp_s=$RAMP"
kc "kubectl -n \$N get pod -o wide --no-headers | grep -E '^hope-(valkey|api|stt-[0-9a-f]|pg|vault)' | awk '{print \$1, \$3, \$7}'" 60 | sed 's/^/pods-before: /' >> $D/events.log
P0=$(kc "bash /root/e6/e6-prim.sh" 60 | tail -1); PG=$(kc "kubectl -n \$N get cluster hope-pg -o jsonpath='{.status.currentPrimary}'" 30 | tail -1)
EL=$(kc "kubectl get --raw '/api/v1/namespaces/monitoring/services/monitoring-kube-prometheus-prometheus:9090/proxy/api/v1/query?query=etcd_server_is_leader' | jq -r '.data.result[]|select(.value[1]==\"1\")|.metric.instance' | cut -d: -f1" 30 | tail -1)
ev "primary-before $P0; pg-primary $PG; etcd-leader $EL"
# targets: list of "<vm> cg <container-id> <maj:min>" or "<vm> unit k3s.service <dev>"
T=""; case $TGT in
  vk-primary|vk-replicas) set -- $P0; PP=$1
    PODS=$(for p in hope-valkey-0 hope-valkey-1 hope-valkey-2; do if [ $TGT = vk-primary ]; then [ $p = $PP ] && echo $p; else [ $p != $PP ] && echo $p; fi; done); CN=valkey; PVC=valkey-data ;;
  pg-primary) PODS=$PG; CN=postgres; PVC= ;;
  etcd-leader|etcd-quorum) PODS= ;;
  *) ev "ERROR unknown target $TGT"; exit 2 ;;
esac
for p in $PODS; do
  x=$(kc "nd=\$(kubectl -n \$N get pod $p -o jsonpath='{.spec.nodeName}'); cid=\$(kubectl -n \$N get pod $p -o jsonpath='{.status.containerStatuses[?(@.name==\"$CN\")].containerID}' | sed 's#.*//##')
     pvc=${PVC:+$PVC-$p}; [ -z \"\$pvc\" ] && pvc=$p; pv=\$(kubectl -n \$N get pvc \$pvc -o jsonpath='{.spec.volumeName}'); path=\$(kubectl get pv \$pv -o jsonpath='{.spec.hostPath.path}{.spec.local.path}'); echo \$nd \$cid \$path" 60 | tail -1)
  set -- $x; vm=$(vmof $1); mm=$(echo "findmnt -no MAJ:MIN -T $3" | /root/gx.sh $vm 30 | grep -v '^\[exit' | head -1 | tr -d ' ')
  T="$T$vm cg $2 $mm $p;"; ev "target $p node=$1 vm=$vm container=$2 path=$3 dev=$mm"; done
if [ ${TGT%%-*} = etcd ]; then L=$(( 549 + ${EL##*.} ))   # 10.10.1.61-63 = VM 610-612
  F=$(for v in 610 611 612; do [ $v != $L ] && echo $v; done | head -1)
  for v in $L $([ $TGT = etcd-quorum ] && echo $F); do mm=$(echo "findmnt -no MAJ:MIN -T /var/lib/rancher/k3s/server/db" | /root/gx.sh $v 30 | grep -v '^\[exit' | head -1 | tr -d ' ')
    dev=$(echo "lsblk -no PATH,MAJ:MIN | awk -v m=$mm '\$2==m{print \$1}'" | /root/gx.sh $v 30 | grep -v '^\[exit' | head -1); T="$T$v unit k3s.service $dev;"; ev "target etcd vm=$v dev=$dev ($mm)"; done; fi
dsync() { local vm kind c mm p; IFS=';'; for t in $T; do IFS=' '; set -- $t; [ -z "${1:-}" ] && continue
    if [ $2 = cg ]; then echo "$(date -u +%s) $5 $(kc "kubectl -n \$N exec -i $5 -c $CN -- sh -s /$( [ $CN = valkey ] && echo data || echo var/lib/postgresql/data )/e12-dsync.tmp 15 < /root/e12/e12-dsync.sh" 120 | tail -1)"
    else echo "$(date -u +%s) vm$1 $(echo "systemd-run --quiet --wait --pipe -p \"\$(systemctl show -p IOWriteIOPSMax k3s.service)\" bash /root/e12/e12-dsync.sh /var/lib/rancher/k3s/server/e12-dsync.tmp 15" | /root/gx.sh $1 120 | grep -v '^\[exit' | tail -1)"; fi; done; IFS=' '; }
throttle() { local a=$1; IFS=';'; for t in $T; do IFS=' '; set -- $t; [ -z "${1:-}" ] && continue
    if [ $2 = cg ]; then if [ $a = set ]; then echo "bash /root/e12/e12-io.sh set $3 $4 'rbps=max wbps=max riops=max wiops=$W'"; else echo "bash /root/e12/e12-io.sh clear $3 $4"; fi | /root/gx.sh $1 30 | grep -v '^\[exit' | sed "s/^/$a vm$1: /" | cut -c1-260
    else if [ $a = set ]; then echo "systemctl set-property --runtime k3s.service 'IOWriteIOPSMax=$4 $W'; systemctl show -p IOWriteIOPSMax k3s.service; cat /sys/fs/cgroup/system.slice/k3s.service/io.max"; else echo "systemctl set-property --runtime k3s.service 'IOWriteIOPSMax='; systemctl show -p IOWriteIOPSMax k3s.service; cat /sys/fs/cgroup/system.slice/k3s.service/io.max 2>&1"; fi | /root/gx.sh $1 30 | grep -v '^\[exit' | tr '\n' ' ' | sed "s/^/$a vm$1: /"; echo; fi; done; IFS=' '; }
echo "$T" | tr ';' '\n' | grep . > $D/targets.txt
vall "$VC config set latency-monitor-threshold 20; $VC latency reset; $VC info persistence | grep -E \"^aof_delayed_fsync|^aof_last_write_status\"" | sed 's/^/valkey-pre: /' >> $D/events.log
kc "systemctl stop e6watch-$R >/dev/null 2>&1; systemctl reset-failed e6watch-$R >/dev/null 2>&1; rm -f /root/e6/$R-watch.txt; systemd-run --quiet --collect --unit=e6watch-$R bash /root/e6/e6-watch.sh /root/e6/$R-watch.txt $(( RAMP + DUR + HOLD + 300 )); systemctl stop e12k8s-$R >/dev/null 2>&1; systemctl reset-failed e12k8s-$R >/dev/null 2>&1; systemd-run --quiet --collect --unit=e12k8s-$R bash /root/e12/e12-k8swatch.sh /root/e12/$R-k8s.txt $(( RAMP + DUR + HOLD + 300 )); echo watch-started" 30 >> $D/events.log
echo "systemctl reset-failed e6probe-$R >/dev/null 2>&1; rm -rf /opt/loadgen/results/e6-$R; systemd-run --quiet --collect --unit=e6probe-$R --working-directory=/opt/loadgen /bin/bash -c 'set -a; . /root/lab-secrets/loadgen.env; set +a; export HOPE_API_URL=http://api.hope.invalid HOPE_STT_AGENT_SLUG=realtime-transcription-en; exec /opt/node/bin/node e4-probe-r4.mjs --n $NS --duration-s $DUR --hold-s $HOLD --stagger-ms $STAGGER --out /opt/loadgen/results/e6-$R --audio audio/synthetic-0.wav > /opt/loadgen/results/e6-$R.log 2>&1'" | /root/gx.sh 630 30 >/dev/null 2>&1
T0=$(date +%s); ev "probe-started"
sleep $(( T0 + IAT - 25 - $(date +%s) > 0 ? T0 + IAT - 25 - $(date +%s) : 0 )); dsync | sed 's/^/dsync-pre /' | tee -a $D/dsync.txt >/dev/null
sleep $(( T0 + IAT - $(date +%s) > 0 ? T0 + IAT - $(date +%s) : 0 ))
if [ "$W" != 0 ]; then ev "inject wiops=$W"; throttle set >> $D/events.log; else ev "inject none (control)"; fi; TI=$(date +%s)
sleep 15; dsync | sed 's/^/dsync-during /' | tee -a $D/dsync.txt >/dev/null
sleep $(( TI + IS - $(date +%s) > 0 ? TI + IS - $(date +%s) : 0 ))
[ "$W" != 0 ] && { throttle clear >> $D/events.log; }; TE=$(date +%s); ev "inject-end after $(( TE - TI )) s"
sleep 10; dsync | sed 's/^/dsync-post /' | tee -a $D/dsync.txt >/dev/null
sleep $(( T0 + DUR + RAMP + 30 - $(date +%s) > 0 ? T0 + DUR + RAMP + 30 - $(date +%s) : 0 ))
ev "verify-start (sessions holding)"
pget() { echo "gzip -c /opt/loadgen/results/e6-$R/probe.json | base64 -w0" | /root/gx.sh 630 300 2>/dev/null | grep -v '^\[exit' | tr -d '\n' | base64 -d 2>/dev/null | gunzip > $1; }
pget $D/probe-pre.json; ev "probe-pre $(wc -c < $D/probe-pre.json) bytes"
/root/push.sh 610 /root/e6/$R-probe.json < $D/probe-pre.json >/dev/null
echo "$K; python3 /root/e6/e6-verify.py /root/e6/$R-probe.json" | /root/gx.sh 610 900 > $D/verify.json 2>$D/verify.err || true
ev "verify-end $(grep -o 'TOTAL.*' $D/verify.json $D/verify.err | head -1)"
for i in $(seq 1 120); do echo "systemctl is-active -q e6probe-$R && echo run || echo done" | /root/gx.sh 630 15 2>/dev/null | grep -q done && break; sleep 10; done
ev "probe-done"; pget $D/probe.json
echo "tail -n 5 /opt/loadgen/results/e6-$R.log" | /root/gx.sh 630 30 > $D/probe-tail.txt 2>/dev/null
throttle clear > $D/throttle-final.txt   # idempotent: make sure nothing is left throttled
vall "$VC latency latest; echo HIST; $VC latency history aof-write; $VC latency history aof-fsync-always; $VC latency history command; $VC info persistence | grep -E \"^aof_delayed_fsync|^aof_last_write_status|^aof_last_bgrewrite_status\"; $VC info latencystats | grep -E \"xadd|waitaof\"; $VC config set latency-monitor-threshold 0" > $D/valkey-latency.txt
for i in $(seq 1 60); do c=$(kc "bash /root/e14/e14-check.sh" 180 | tail -1); echo "$c" | grep -q 'pg=3/3 .*sync_standbys=2 vault_unsealed=3 vault_leaders=1 .*silo_servers=4 .*valkey_replicas=2 pods_notready=0 nodes_notready=0' && break; sleep 10; done
ev "cluster-check $c"
T1=$(date +%s); S=$(( T1 - T0 + 120 ))
kc "for p in 0 1 2; do for x in '' --previous; do kubectl -n \$N logs hope-valkey-\$p -c valkey \$x --since=${S}s 2>/dev/null | sed \"s/^/V\$p\${x:+-prev} /\"; done; done" 120 > $D/valkey.log
kc "for s in 0 1 2; do kubectl -n \$N logs hope-valkey-sentinel-\$s -c sentinel --since=${S}s 2>/dev/null | sed \"s/^/S\$s /\"; done" 120 > $D/sentinel.log
kc "for p in \$(kubectl -n \$N get pod -l cnpg.io/cluster=hope-pg -o name); do kubectl -n \$N logs \$p -c postgres --since=${S}s 2>/dev/null | grep -iE 'error|fatal|panic|checkpoint|slow|timeout|terminat|switchover|failover|promot|demot' | sed \"s#^#\${p#pod/} #\"; done" 180 | gzip > $D/pg-trail.txt.gz
kc "for p in \$(kubectl -n \$N get pod -l app=hope-api -o name); do kubectl -n \$N logs \$p -c api --since=${S}s 2>/dev/null | grep -iE 'redis|valkey|sentinel|shed|resum|READONLY|NOREPLICAS|ECONN|ticket|ready|unwritten|ttl|durab|prisma|timeout|\"level\":\"(error|warn)\"' | sed \"s#^#\${p#pod/} #\"; done | gzip > /root/e12/$R-api-trail.txt.gz; echo ok" 300 >/dev/null
echo "gzip -dc /root/e12/$R-api-trail.txt.gz | gzip | base64 -w0" | /root/gx.sh 610 300 2>/dev/null | grep -v '^\[exit' | tr -d '\n' | base64 -d > $D/api-trail.txt.gz 2>/dev/null
for f in /root/e6/$R-watch.txt /root/e12/$R-k8s.txt; do echo "gzip -c $f | base64 -w0" | /root/gx.sh 610 300 2>/dev/null | grep -v '^\[exit' | tr -d '\n' | base64 -d 2>/dev/null | gunzip > $D/$(basename $f | sed "s/^$R-//"); done
for v in 610 611 612; do echo "journalctl -u k3s --since=@$((T0-30)) --until=@$((T1)) --no-pager -o short-iso 2>/dev/null | grep -iE 'took too long|elect|leader|slow|timeout|lost|heartbeat|raft|apply request' | tail -400" | /root/gx.sh $v 120 | grep -v '^\[exit' | sed "s/^/vm$v /"; done | gzip > $D/k3s-trail.txt.gz
# windowed metrics: pre = [IAT-40, IAT), during = inject window, post = [end, end+40)
PRE=$((TI-40)); W1=$((TE-TI)); POST=$((TE+40))
for w in "pre $TI 40" "during $TE $W1" "post $POST 40"; do set -- $w
  kc "python3 /root/hope-prom.py --at $2 'histogram_quantile(0.5, sum by (le) (rate(stt_gateway_audio_xadd_seconds_bucket[$3s])))' 'histogram_quantile(0.99, sum by (le) (rate(stt_gateway_audio_xadd_seconds_bucket[$3s])))' 'histogram_quantile(0.99, sum by (le) (rate(stt_gateway_audio_ack_durability_wait_seconds_bucket[$3s])))' 'sum by (reason) (increase(stt_gateway_audio_ack_durability_unmet_total[$3s]))' 'sum(increase(stt_gateway_audio_xadd_seconds_count[$3s]))' 'sum(increase(stt_gateway_audio_xadd_seconds_bucket{le=\"0.05\"}[$3s]))' 'sum(increase(stt_gateway_audio_xadd_seconds_bucket{le=\"0.25\"}[$3s]))' 'sum(increase(stt_gateway_audio_xadd_seconds_bucket{le=\"1\"}[$3s]))'; Q_END=$2 Q_WIN=$3s bash /root/etcd-control.sh; P=/api/v1/namespaces/monitoring/services/monitoring-kube-prometheus-prometheus:9090/proxy/api/v1/query; for q in 'histogram_quantile(0.99, sum by (le) (rate(apiserver_request_duration_seconds_bucket{verb=~\"PUT|PATCH|POST|DELETE\"}[$3s])))' 'sum(increase(etcd_server_heartbeat_send_failures_total[$3s]))' 'sum(increase(etcd_server_slow_apply_total[$3s]))'; do echo \"--- \$q\"; kubectl get --raw \"\$P?query=\$(python3 -c 'import urllib.parse,sys;print(urllib.parse.quote(sys.argv[1]))' \"\$q\")&time=$2\" | jq -c '[.data.result[].value[1]]'; done" 180 | sed "s/^/$1 /" >> $D/metrics.txt; done
W=$(( $(date +%s) - T0 + 60 ))
kc "for q in 'sum by (pod) (increase(stt_gateway_audio_resume_unwritten_seqs_total[${W}s]))' 'sum by (reason) (increase(stt_gateway_audio_ack_durability_unmet_total[${W}s]))' 'sum by (outcome) (increase(stt_gateway_audio_ack_durability_seconds_count[${W}s]))'; do python3 /root/hope-prom.py \"\$q\"; done" 120 | sed 's/^/run /' >> $D/metrics.txt
echo "$(date -u +%s) TI=$TI TE=$TE T0=$T0 T1=$T1" >> $D/events.log
pvesm status | grep local-lvm > $D/local-lvm.txt
ev "done"

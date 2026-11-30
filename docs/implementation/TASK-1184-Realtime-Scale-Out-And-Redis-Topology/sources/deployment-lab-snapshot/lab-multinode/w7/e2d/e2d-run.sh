#!/bin/bash
# TASK-1184 W7 E-2d: one Valkey-ceiling run on Profile M (hope-valkey x3, Sentinel, durability=replica), from e2-run.sh (E-2c).
# Differences from E-2c: every Valkey call goes to the Sentinel-resolved PRIMARY (hope-redis is gone); the sampler reads all
# three Valkey pods (main-thread CPU, used_memory) and the primary's replication offsets (replica lag); CONFIG RESETSTAT on the
# primary at load start, so INFO latencystats (server-side XADD p50/p99/p99.9) covers the run; Prometheus adds cAdvisor throttle
# and CPU per Valkey pod, and STT working-set memory. appendfsync is not changed (everysec as deployed).
# usage: e2d-run.sh <run> <n> [duration-s=360]   env GW (gateways, default 3), STAGGER (ms, default 450)
set -euo pipefail
LVM_ONLY=1 /root/quiet.sh
R=$1; NS=$2; DUR=${3:-360}; GW=${GW:-3}
D=/root/e2/$R; rm -rf $D; mkdir -p $D; ev() { echo "$(date -u +%s) $*" | tee -a $D/events.log; }
VP=$(echo 'export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; kubectl -n hope-v2 exec hope-valkey-sentinel-0 -c sentinel -- sh -c '"'"'REDISCLI_AUTH="$(cat /valkey-users-secret/sentinel)" valkey-cli --user sentinel -p 26379 SENTINEL get-master-addr-by-name hope'"'" | /root/gx.sh 610 30 | grep -o 'hope-valkey-[0-9]' | head -1)
[ -n "$VP" ] || { echo "no Valkey primary"; exit 1; }
K="export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; N=hope-v2; VP=$VP"
RC='kubectl -n $N exec $VP -c valkey -- sh -c "REDISCLI_AUTH=\$(cat /valkey-users-secret/default) valkey-cli --no-auth-warning'
RP='kubectl -n $N exec $p -c valkey -- sh -c "REDISCLI_AUTH=\$(cat /valkey-users-secret/default) valkey-cli --no-auth-warning'
ev "run=$R n=$NS duration=$DUR stagger=${STAGGER:-450} gw=$GW primary=$VP"
bash /root/gx.sh 610 300 < /root/e2d/e2d-clean.sh | tr '\n' ' ' | sed 's/^/clean: /' | tee -a $D/events.log; echo
echo "$K; for p in hope-valkey-0 hope-valkey-1 hope-valkey-2; do echo \$p \$($RP config get io-threads\" | tail -1) \$(kubectl -n \$N get pod \$p -o jsonpath='{.spec.containers[0].resources.limits.cpu}'); done
kubectl -n \$N patch hpa hope-api --type merge -p '{\"spec\":{\"minReplicas\":$GW,\"maxReplicas\":$GW}}' >/dev/null && echo hpa-pinned-$GW
kubectl -n \$N rollout restart deploy/hope-api >/dev/null; kubectl -n \$N rollout status deploy/hope-api --timeout=300s >/dev/null 2>&1; kubectl -n \$N get deploy hope-api --no-headers | awk '{print \"hope-api\",\$2}'" | /root/gx.sh 610 600 | tee -a $D/events.log
sleep 30
echo "$K; python3 /root/hope-prom.py 'stt_gateway_audio_writer_connections'; $RC client list\" | grep -o 'name=hope-audio-[a-z0-9-]*' | sort | uniq -c" | /root/gx.sh 610 120 > $D/writers.txt 2>&1
snap() { echo "$K; $RC info persistence\"; $RC info commandstats\"; $RC info latencystats\"; $RC info cpu\"; $RC info memory\"; $RC info replication\"; $RC config get io-threads\" | grep -E 'aof_|cmdstat_(xadd|waitaof|xread|eval)|latency_percentiles_usec_(xadd|waitaof|xreadgroup|evalsha)|used_cpu_(sys|user)(_main_thread)?:|used_memory:|maxmemory:|used_memory_human|connected_slaves|slave[0-9]|master_repl_offset|io-threads|^[0-9]+'" | /root/gx.sh 610 60 2>/dev/null; }
snap > $D/redis-before.txt
echo "$K; $RC config resetstat\"" | /root/gx.sh 610 30 >/dev/null
ev "load-start"
# every ~5 s: per Valkey pod main-thread CPU (cumulative s) and used_memory; primary: master offset and each replica's offset/lag
( while true; do echo "$K; t=\$(date -u +%s.%N); for p in hope-valkey-0 hope-valkey-1 hope-valkey-2; do echo \$t \$p \$($RP info cpu\" | tr -d '\\r' | awk -F: '/used_cpu_(sys|user)_main_thread/{s+=\$2} END{print s}') \$($RP info memory\" | tr -d '\\r' | awk -F: '/^used_memory:/{print \$2}'); done; echo \$t repl \$($RC info replication\" | tr -d '\\r' | grep -E '^(master_repl_offset|slave[0-9])' | tr '\\n' ' ')" | /root/gx.sh 610 30 2>/dev/null | grep -v '^\[exit' >> $D/valkey-main.txt; sleep 4; done ) & VKPID=$!
echo "$K; kubectl -n \$N get pod -l app=hope-api -o wide --no-headers | awk '{print \$1,\$2,\$7}'; kubectl -n \$N get pod -l app=hope-stt -o wide --no-headers | awk '{print \$1,\$2,\$7}'; kubectl -n \$N get pod -o wide --no-headers | awk '/^hope-valkey-[0-9]/{print \$1,\$2,\$7}'" | /root/gx.sh 610 30 > $D/gateways.txt 2>&1
( while true; do echo "$K; echo \$(date -u +%s) \$(kubectl -n \$N top pod --containers --no-headers 2>/dev/null | grep -E '^(hope-api-|hope-valkey-[0-9]|hope-stt-)' | awk '{printf \"%s/%s=%s,%s \", \$1, \$2, \$3, \$4}')" | /root/gx.sh 610 30 2>/dev/null | grep -v '^\[exit' >> $D/cpu.txt; sleep 15; done ) & CPUPID=$!
echo "cd /opt/loadgen; set -a; . /root/lab-secrets/loadgen.env; set +a; export HOPE_API_URL=http://api.hope.invalid HOPE_STT_AGENT_SLUG=realtime-transcription-en; rm -rf results/e2-$R; timeout 1200 /opt/node/bin/node stt-concurrency.mjs --audio-dir audio --n $NS --duration-s $DUR --stagger-ms ${STAGGER:-450} --cooldown-s 0 --out /opt/loadgen/results/e2-$R 2>&1 | tail -n 8" | /root/gx.sh 630 1300 > $D/driver.txt 2>&1
ev "load-end"
kill $CPUPID $VKPID 2>/dev/null || true
echo "cat /opt/loadgen/results/e2-$R/report.json" | /root/gx.sh 630 60 > $D/report.json 2>/dev/null
snap > $D/redis-after.txt
T0=$(awk '/load-start/{print $1}' $D/events.log | tail -n 1); T1=$(awk '/load-end/{print $1}' $D/events.log | tail -n 1); W=$(( T1 - T0 ))s
F='job="kubernetes-pods",service="hope-api"'; V='pod=~"hope-valkey-[0-9]",container="valkey"'
echo "python3 /root/hope-prom.py --at $T1 \
 'histogram_quantile(0.5, sum by (le) (rate(stt_gateway_audio_xadd_seconds_bucket{$F}[$W])))' \
 'histogram_quantile(0.95, sum by (le) (rate(stt_gateway_audio_xadd_seconds_bucket{$F}[$W])))' \
 'histogram_quantile(0.99, sum by (le) (rate(stt_gateway_audio_xadd_seconds_bucket{$F}[$W])))' \
 'sum by (writer) (increase(stt_gateway_audio_xadd_seconds_count{$F}[$W]))' \
 'histogram_quantile(0.5, sum by (le) (rate(stt_gateway_audio_ack_durability_wait_seconds_bucket{$F}[$W])))' \
 'histogram_quantile(0.99, sum by (le) (rate(stt_gateway_audio_ack_durability_wait_seconds_bucket{$F}[$W])))' \
 'sum by (outcome) (increase(stt_gateway_audio_ack_durability_wait_seconds_count{$F}[$W]))' \
 'sum by (reason) (increase(stt_gateway_audio_ack_durability_unmet_total{$F}[$W]))' \
 'sum(increase(stt_gateway_audio_ingest_dropped_total{$F}[$W]))' \
 'max_over_time(hope_gateway_sessions_active{$F,state=\"live\"}[$W])' \
 'rate(process_cpu_seconds_total{$F}[$W])' \
 'max_over_time(stt_gateway_audio_writer_connections{$F}[$W])' \
 'histogram_quantile(0.99, sum by (le, pod) (rate(stt_gateway_audio_xadd_seconds_bucket{$F}[$W])))' \
 'sum by (pod) (increase(container_cpu_cfs_throttled_periods_total{$V}[$W])) / sum by (pod) (increase(container_cpu_cfs_periods_total{$V}[$W]))' \
 'sum by (pod) (rate(container_cpu_usage_seconds_total{$V}[$W]))' \
 'max by (pod) (max_over_time(container_memory_working_set_bytes{pod=~\"hope-stt-.*\",container=\"stt\"}[$W]))' \
 'sum by (pod) (increase(container_oom_events_total{pod=~\"hope-stt-.*|hope-valkey-[0-9]\"}[$W]))' \
 'sum by (pod) (increase(container_cpu_cfs_throttled_periods_total{pod=~\"hope-api-.*\",container=\"api\"}[$W])) / sum by (pod) (increase(container_cpu_cfs_periods_total{pod=~\"hope-api-.*\",container=\"api\"}[$W]))'" | /root/gx.sh 610 120 > $D/prom.txt 2>&1
(echo "Q_END=$T1 Q_WIN=$(( (T1-T0)/60 + 1 ))m"; cat /root/etcd-control.sh) | /root/gx.sh 611 60 > $D/etcd.txt 2>/dev/null
pvesm status | grep local-lvm > $D/local-lvm.txt
/root/resources-export.sh $D/resources $T0 $T1 | tee -a $D/events.log
ev "done window=$W"

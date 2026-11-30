#!/bin/bash
# TASK-1184 W7 E-2: audio-writer topology (W2c `sttStreaming.audioWriter.mode`) at N synthetic streams, Profile S.
# Runs on pve-node1 as root; drives lab-srv-1 (610: kubectl, settings) and lab-load (630: load driver) through gx.sh.
# usage: e2-run.sh <run> <single|autopipeline|pool> <poolSize|-> <everysec|always> <n> [duration-s=180]
# env STAGGER (ms between session starts, default 100). The tenant `default` throttle tier (150/min in the lab) also
# counts session creation: above 150 starts a minute the driver gets HTTP 429, so N>150 needs STAGGER >= 400.
# Needs: hope-api on an image with W2c (sha-d695cf1d or later); durability level as left by E-3 (`local`, recorded).
# The writer mode is read once when the bridge connects, so every run restarts hope-api (HPA pinned 1/1).
# Output: /root/e2/<run>/{events.log,cpu.txt,writers.txt,redis-before.txt,redis-after.txt,driver.txt,report.json,prom.txt,stt-order.txt,etcd.txt,local-lvm.txt}
set -euo pipefail
LVM_ONLY=1 /root/quiet.sh   # local-lvm stop rule (caveat #64): exits 3 at >= 88 %, before anything is touched
R=$1; MODE=$2; POOL=$3; FSYNC=$4; NS=$5; DUR=${6:-180}; GW=${GW:-1}   # E-2c: GW = gateway pods (HPA pinned GW/GW)
D=/root/e2/$R; rm -rf $D; mkdir -p $D; ev() { echo "$(date -u +%s) $*" | tee -a $D/events.log; }
K='export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; N=hope-v2'
RC='kubectl -n $N exec hope-redis-0 -- sh -c "redis-cli -a \"\$REDIS_PASSWORD\" --no-auth-warning'
ev "run=$R mode=$MODE pool=$POOL appendfsync=$FSYNC n=$NS duration=$DUR stagger=${STAGGER:-100}"
# 0. free the closed sessions' audio streams of earlier runs (synthetic; they keep their TTL for about an hour)
/root/gx.sh 610 300 < /root/e4clean.sh | tr '\n' ' ' | sed 's/^/clean: /' | tee -a $D/events.log; echo
# 1. configuration for this run (experiment change; restored by the E-2 restore step in the runbook)
POOLSET=""; [ "$MODE" = pool ] && POOLSET="bash /root/lab-settings.sh set sttStreaming.audioWriter.poolSize $POOL 2>&1 | tail -n 1;"
echo "$K; $RC config set appendfsync $FSYNC\"; $RC config get appendfsync\" | tr '\n' ' '; echo
kubectl -n \$N patch hpa hope-api --type merge -p '{\"spec\":{\"minReplicas\":$GW,\"maxReplicas\":$GW}}' >/dev/null && echo hpa-pinned-$GW
bash /root/lab-settings.sh set sttStreaming.audioWriter.mode '\"$MODE\"' 2>&1 | tail -n 1; $POOLSET
kubectl -n \$N rollout restart deploy/hope-api >/dev/null; kubectl -n \$N rollout status deploy/hope-api --timeout=300s >/dev/null 2>&1; kubectl -n \$N get deploy hope-api --no-headers | awk '{print \"hope-api\",\$2}'" | /root/gx.sh 610 600 | tee -a $D/events.log
sleep 30
# 2. prove the topology took: the gateway's own gauge and the server's CLIENT LIST
echo "$K; python3 /root/hope-prom.py 'stt_gateway_audio_writer_connections'; $RC client list\" | grep -o 'name=hope-audio-[a-z0-9-]*' | sort | uniq -c" | /root/gx.sh 610 120 > $D/writers.txt 2>&1
snap() { echo "$K; $RC info persistence\"; $RC info commandstats\"; $RC info cpu\"; $RC info memory\"; $RC config get appendfsync\" | grep -E 'aof_|cmdstat_xadd|cmdstat_waitaof|cmdstat_xread|used_cpu_(sys|user)(_main_thread)?:|used_memory:|maxmemory:|used_memory_human|always|everysec'" | /root/gx.sh 610 60 2>/dev/null; }
snap > $D/redis-before.txt
# 3. load (the stt-concurrency driver: resume off, so any drop is a loss)
ev "load-start"
# E-2c: Valkey main-thread CPU every 5 s (cumulative sys+user seconds; cores = delta / interval)
( while true; do echo "$K; echo \$(date -u +%s.%N) \$($RC info cpu\" | tr -d '\\r' | awk -F: '/used_cpu_(sys|user)_main_thread/{s+=\$2} END{print s}') \$($RC info memory\" | tr -d '\\r' | awk -F: '/^used_memory:/{print \$2}')" | /root/gx.sh 610 30 2>/dev/null | grep -v '^\[exit' >> $D/valkey-main.txt; sleep 5; done ) & VKPID=$!
echo "$K; kubectl -n \$N get pod -l app=hope-api -o wide --no-headers | awk '{print \$1,\$2,\$7}'" | /root/gx.sh 610 30 > $D/gateways.txt 2>&1
# CPU: hope-api exports no process/nodejs default metrics, so sample metrics-server (15 s resolution) during the load
( while true; do echo "$K; echo \$(date -u +%s) \$(kubectl -n \$N top pod --no-headers 2>/dev/null | grep -E '^(hope-api-|hope-redis-0|hope-stt-)' | awk '{printf \"%s=%s \", \$1, \$2}') redis-\$($RC info memory\" | grep '^used_memory_human' | tr -d '\\r')" | /root/gx.sh 610 30 2>/dev/null | grep -v '^\[exit' >> $D/cpu.txt; sleep 15; done ) & CPUPID=$!
echo "cd /opt/loadgen; set -a; . /root/lab-secrets/loadgen.env; set +a; export HOPE_API_URL=http://api.hope.invalid HOPE_STT_AGENT_SLUG=realtime-transcription-en; rm -rf results/e2-$R; timeout 1200 /opt/node/bin/node stt-concurrency.mjs --audio-dir audio --n $NS --duration-s $DUR --stagger-ms ${STAGGER:-100} --cooldown-s 0 --out /opt/loadgen/results/e2-$R 2>&1 | tail -n 8" | /root/gx.sh 630 1300 > $D/driver.txt 2>&1
ev "load-end"
kill $CPUPID $VKPID 2>/dev/null || true
echo "cat /opt/loadgen/results/e2-$R/report.json" | /root/gx.sh 630 60 > $D/report.json 2>/dev/null
snap > $D/redis-after.txt
T0=$(awk '/load-start/{print $1}' $D/events.log | tail -n 1); T1=$(awk '/load-end/{print $1}' $D/events.log | tail -n 1); W=$(( T1 - T0 ))s
F='job="kubernetes-pods",service="hope-api"'
echo "python3 /root/hope-prom.py --at $T1 \
 'histogram_quantile(0.5, sum by (le) (rate(stt_gateway_audio_xadd_seconds_bucket{$F}[$W])))' \
 'histogram_quantile(0.95, sum by (le) (rate(stt_gateway_audio_xadd_seconds_bucket{$F}[$W])))' \
 'histogram_quantile(0.99, sum by (le) (rate(stt_gateway_audio_xadd_seconds_bucket{$F}[$W])))' \
 'histogram_quantile(0.99, sum by (le, writer) (rate(stt_gateway_audio_xadd_seconds_bucket{$F}[$W])))' \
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
 'histogram_quantile(0.5, sum by (le, pod) (rate(stt_gateway_audio_xadd_seconds_bucket{$F}[$W])))'" | /root/gx.sh 610 120 > $D/prom.txt 2>&1
# 4. frame order at STT: an out-of-order frame takes the redelivery path (seq <= last_seq), logged once per session
echo "$K; kubectl -n \$N logs deploy/hope-stt -c stt --since=$(( T1 - T0 + 120 ))s 2>/dev/null | grep -c 'stt.stream.audio_frame_redelivered' || true" | /root/gx.sh 610 120 > $D/stt-order.txt 2>&1
(echo "Q_END=$T1 Q_WIN=$(( (T1-T0)/60 + 1 ))m"; cat /root/etcd-control.sh) | /root/gx.sh 611 60 > $D/etcd.txt 2>/dev/null
pvesm status | grep local-lvm > $D/local-lvm.txt
/root/resources-export.sh $D/resources $T0 $T1 | tee -a $D/events.log   # OD-W7-17
ev "done window=$W"

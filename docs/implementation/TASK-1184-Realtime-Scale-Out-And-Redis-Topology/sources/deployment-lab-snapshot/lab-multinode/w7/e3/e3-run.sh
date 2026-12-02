#!/bin/bash
# TASK-1184 W7 E-3: appendfsync always vs everysec (+ WAITAOF local) at 100 streams, Profile S.
# Runs on pve-node1 as root; drives lab-srv-1 (610: kubectl) and lab-load (630: load driver) through gx.sh.
# usage: e3-run.sh <variant> <appendfsync> <durability-level> [n] [duration-s]
#   e.g. e3-run.sh A everysec none ; e3-run.sh B always none ; e3-run.sh C everysec local
# Output: /root/e3/<variant>/{events.log,redis-before.txt,redis-after.txt,driver.txt,report.json,prom.txt,etcd.txt}
set -euo pipefail
V=$1; FSYNC=$2; LEVEL=$3; NS=${4:-100}; DUR=${5:-180}
D=/root/e3/$V; mkdir -p $D; ev() { echo "$(date -u +%s) $*" | tee -a $D/events.log; }
K='export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; N=hope-v2'
RC='kubectl -n $N exec hope-redis-0 -- sh -c "redis-cli -a \"\$REDIS_PASSWORD\" --no-auth-warning'
ev "variant=$V appendfsync=$FSYNC durability=$LEVEL n=$NS duration=$DUR"
# 1. configuration for this variant (experiment change; reverted by e3-run.sh restore)
echo "$K; $RC config set appendfsync $FSYNC\"; $RC config get appendfsync\" | tr '\n' ' '; echo
kubectl -n \$N patch hpa hope-api --type merge -p '{\"spec\":{\"minReplicas\":1,\"maxReplicas\":1}}' >/dev/null && echo hpa-pinned-1
bash /root/lab-settings.sh set sttStreaming.audioDurabilityLevel '\"$LEVEL\"' 2>&1 | tail -n 1
kubectl -n \$N rollout restart deploy/hope-api >/dev/null; kubectl -n \$N rollout status deploy/hope-api --timeout=300s >/dev/null 2>&1; kubectl -n \$N get deploy hope-api --no-headers | awk '{print \"hope-api\",\$2}'" | /root/gx.sh 610 600 | tee -a $D/events.log
sleep 30
snap() { echo "$K; $RC info persistence\"; $RC info commandstats\"; $RC config get appendfsync\" | grep -E 'aof_|cmdstat_xadd|cmdstat_waitaof|cmdstat_xread|always|everysec'" | /root/gx.sh 610 60 2>/dev/null; }
snap > $D/redis-before.txt
# 2. load
ev "load-start"
echo "cd /opt/loadgen; set -a; . /root/lab-secrets/loadgen.env; set +a; export HOPE_API_URL=http://api.hope.invalid HOPE_STT_AGENT_SLUG=realtime-transcription-en; rm -rf results/e3-$V; timeout 900 /opt/node/bin/node stt-concurrency.mjs --audio-dir audio --n $NS --duration-s $DUR --stagger-ms 100 --cooldown-s 0 --out /opt/loadgen/results/e3-$V 2>&1 | tail -n 8" | /root/gx.sh 630 1000 > $D/driver.txt 2>&1
ev "load-end"
echo "cat /opt/loadgen/results/e3-$V/report.json" | /root/gx.sh 630 60 > $D/report.json 2>/dev/null
snap > $D/redis-after.txt
T0=$(awk '/load-start/{print $1}' $D/events.log | tail -n 1); T1=$(awk '/load-end/{print $1}' $D/events.log | tail -n 1); W=$(( T1 - T0 ))s
F='job="kubernetes-pods",service="hope-api"'
echo "python3 /root/hope-prom.py --at $T1 \
 'histogram_quantile(0.5, sum by (le) (rate(stt_gateway_audio_xadd_seconds_bucket{$F}[$W])))' \
 'histogram_quantile(0.95, sum by (le) (rate(stt_gateway_audio_xadd_seconds_bucket{$F}[$W])))' \
 'histogram_quantile(0.99, sum by (le) (rate(stt_gateway_audio_xadd_seconds_bucket{$F}[$W])))' \
 'sum(increase(stt_gateway_audio_xadd_seconds_count{$F}[$W]))' \
 'histogram_quantile(0.5, sum by (le) (rate(stt_gateway_audio_ack_durability_wait_seconds_bucket{$F}[$W])))' \
 'histogram_quantile(0.99, sum by (le) (rate(stt_gateway_audio_ack_durability_wait_seconds_bucket{$F}[$W])))' \
 'sum by (outcome) (increase(stt_gateway_audio_ack_durability_wait_seconds_count{$F}[$W]))' \
 'sum by (reason) (increase(stt_gateway_audio_ack_durability_unmet_total{$F}[$W]))' \
 'sum(increase(stt_gateway_audio_ingest_dropped_total{$F}[$W]))' \
 'max_over_time(hope_gateway_sessions_active{$F,state=\"live\"}[$W])'" | /root/gx.sh 610 120 > $D/prom.txt 2>&1
(echo "Q_END=$T1 Q_WIN=$(( (T1-T0)/60 + 1 ))m"; cat /root/etcd-control.sh) | /root/gx.sh 611 60 > $D/etcd.txt 2>/dev/null
pvesm status | grep local-lvm > $D/local-lvm.txt
/root/resources-export.sh $D/resources $T0 $T1 | tee -a $D/events.log   # OD-W7-17
ev "done window=$W"

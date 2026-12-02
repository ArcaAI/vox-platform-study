#!/bin/bash
# TASK-1184 W7 E-2: share of audio XADDs slower than 10 ms and 25 ms in each run's load window (the histogram's
# p99 lands in the 25-50 ms bucket for every variant, so the quantile alone cannot rank them).
# Runs on pve-node1 after e2-run.sh; reads /root/e2/<run>/events.log. usage: e2-tail.sh <run> [run ...]
set -uo pipefail
F='job="kubernetes-pods",service="hope-api"'
for R in "$@"; do
  E=/root/e2/$R/events.log; [ -f $E ] || continue
  T0=$(awk '/load-start/{print $1}' $E | tail -n 1); T1=$(awk '/load-end/{print $1}' $E | tail -n 1); W=$(( T1 - T0 ))s
  out=$(echo "python3 /root/hope-prom.py --at $T1 \
   '1 - sum(increase(stt_gateway_audio_xadd_seconds_bucket{$F,le=\"0.01\"}[$W])) / sum(increase(stt_gateway_audio_xadd_seconds_count{$F}[$W]))' \
   '1 - sum(increase(stt_gateway_audio_xadd_seconds_bucket{$F,le=\"0.025\"}[$W])) / sum(increase(stt_gateway_audio_xadd_seconds_count{$F}[$W]))' \
   '1 - sum(increase(stt_gateway_audio_xadd_seconds_bucket{$F,le=\"0.05\"}[$W])) / sum(increase(stt_gateway_audio_xadd_seconds_count{$F}[$W]))'" | /root/gx.sh 610 120 2>/dev/null | awk '/^  \{\}/{printf "%.4f ", $2}')
  echo "$R >10ms/>25ms/>50ms: $out" | tee /root/e2/$R/tail.txt
done

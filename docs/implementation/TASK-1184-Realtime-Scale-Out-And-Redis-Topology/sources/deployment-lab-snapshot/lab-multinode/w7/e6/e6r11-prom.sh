#!/bin/bash
# TASK-1184 E-6 r11 (§20.4): Prometheus windows per run, run on pve-node1 after the chain. usage: e6r11-prom.sh <run-dir>...
# L = lag-applied epoch, T0 = qm stop epoch (events.log). Scrape is 15 s, so each window is >= 30 s (two scrapes) and ends at:
#   pre  = [L-32, L-2]   (before the delay)
#   lag  = [T0-30, T0]   (the delay was on from ~T0-23 s, so the first ~7 s of this window precede it)
#   post = [T0, T0+60]
# Gauge stt_gateway_audio_durability_replicas_required: max/min every 15 s from T0-60 to T0+120. Output: <run-dir>/prom.txt
K='export KUBECONFIG=/etc/rancher/k3s/k3s.yaml'
for D in "$@"; do
  L=$(awk '/ lag-applied /{printf "%d", $1}' $D/events.log); T0=$(awk '/ kill vmstop /{printf "%d", $1}' $D/events.log)
  { echo "run $(basename $D) L=$L T0=$T0 (lag starts T0$((L - T0)) s)"
    for w in "pre $((L - 2)) 30" "lag $T0 30" "post $((T0 + 60)) 60"; do set -- $w; n=$1; at=$2; s=$3
      echo "== window $n: [$((at - s - T0)), $((at - T0))] s vs T0"
      qs=("sum by (reason) (increase(stt_gateway_audio_ack_durability_unmet_total[${s}s]))"
          "sum by (kind) (increase(stt_gateway_audio_ack_sent_total[${s}s]))"
          "sum by (outcome) (increase(stt_gateway_audio_ack_durability_wait_seconds_count[${s}s]))")
      for qq in 0.5 0.95 0.99; do
        qs+=("histogram_quantile($qq, sum by (le) (rate(stt_gateway_audio_ack_lag_seconds_bucket[${s}s])))"
             "histogram_quantile($qq, sum by (le, outcome) (rate(stt_gateway_audio_ack_durability_wait_seconds_bucket[${s}s])))"
             "histogram_quantile($qq, sum by (le) (rate(stt_gateway_audio_unacked_frames_bucket[${s}s])))"); done
      qs+=("sum(stt_gateway_audio_writes_in_flight)")
      args=""; for q in "${qs[@]}"; do args="$args '$q'"; done
      echo "$K; python3 /root/hope-prom.py --at $at $args" | /root/gx.sh 610 120 | grep -v '^\[exit'
    done
    echo "== gauge stt_gateway_audio_durability_replicas_required (max / min over api pods)"
    for o in $(seq -60 15 120); do
      v=$(echo "$K; python3 /root/hope-prom.py --at $((T0 + o)) 'max(stt_gateway_audio_durability_replicas_required)' 'min(stt_gateway_audio_durability_replicas_required)'" | /root/gx.sh 610 60 | grep -v '^\[exit' | awk '/^  /{print $NF}' | tr '\n' ' ')
      echo "  T0$( [ $o -ge 0 ] && echo +)$o s: $v"; done
  } > $D/prom.txt 2>&1
  echo "$D/prom.txt $(wc -l < $D/prom.txt) lines"
done

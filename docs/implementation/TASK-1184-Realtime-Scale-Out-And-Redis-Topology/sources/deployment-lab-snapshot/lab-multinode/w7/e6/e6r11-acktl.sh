K='export KUBECONFIG=/etc/rancher/k3s/k3s.yaml'
for D in "$@"; do T0=$(awk '/ kill vmstop /{printf "%d", $1}' $D/events.log)
  for o in $(seq -30 15 240); do echo "@@ $(basename $D) $o"
    echo "$K; python3 /root/hope-prom.py --at $((T0 + o)) 'sum by (kind) (increase(stt_gateway_audio_ack_sent_total[30s]))' 'sum by (reason) (increase(stt_gateway_audio_ack_durability_unmet_total[30s]))' 'sum by (outcome) (increase(stt_gateway_audio_ack_durability_wait_seconds_count[30s]))'" | /root/gx.sh 610 60 | grep -v '^\[exit'; done; done

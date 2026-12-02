#!/bin/bash
# TASK-1184 W8 acceptance sampler (runs on lab-srv-2 as a systemd unit, one kubectl exec into the Valkey pod).
# Every 10 s:  W <ts> <worker key> active=<active_sessions> ttl=<s>            per-pod session spread, worker heartbeat
#              C <ts> <audio stream> <XINFO CONSUMERS stt-ingest, flattened>   consumers per session (parsed later)
#              M <ts> used_memory maxmemory frag ops/s clients blocked net-in/out kbps aof_delayed_fsync rejected OOM ERR
# Every 60 s:  L <ts> LATENCY LATEST (flattened)   S <ts> slowlog_len   K <ts> per-session key counts by suffix
#              P <ts> <audio stream> xlen pttl_ms   (a sample of 5 audio streams)
# usage: w8-sampler.sh <out-file> <seconds>     (owner directive 2026-11-22: Redis sampled every 10 s across the window)
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; END=$(( $(date +%s) + $2 ))
kubectl -n hope-v2 exec hope-redis-0 -c redis -- sh -c 'end='$END'; A="valkey-cli -a $REDIS_PASSWORD --no-auth-warning"; i=0
g() { tr -d "\r" | grep -E "^($1):" | tr "\n" " "; }
while [ $(date +%s) -lt $end ]; do t=$(date +%s)
  echo "M $t $($A info memory | g "used_memory|maxmemory|mem_fragmentation_ratio") $($A info stats | g "instantaneous_ops_per_sec|instantaneous_input_kbps|instantaneous_output_kbps|rejected_connections") $($A info clients | g "connected_clients|blocked_clients") $($A info persistence | g "aof_delayed_fsync|aof_last_write_status") $($A info errorstats | tr -d "\r" | grep -iE "oom|ERR:" | tr "\n" " ")"
  for k in $($A --scan --pattern "stt:worker:*"); do echo "W $t $k active=$($A hget $k active_sessions) ttl=$($A ttl $k)"; done
  for s in $($A --scan --count 1000 --pattern "stt:{*}:audio"); do echo "C $t $s $($A xinfo consumers $s stt-ingest 2>&1 | tr "\n" " ")"; done
  if [ $((i % 6)) = 0 ]; then
    echo "L $t $($A latency latest | tr "\n" " ")"; echo "S $t slowlog_len=$($A slowlog len)"
    $A --scan --count 5000 --pattern "stt:{*" | sed -E "s/^stt:\{[^}]*\}//" | sort | uniq -c | tr -s " " | tr "\n" " " | sed "s/^/K $t /"; echo
    for s in $($A --scan --count 1000 --pattern "stt:{*}:audio" | head -5); do echo "P $t $s xlen=$($A xlen $s) pttl=$($A pttl $s)"; done
  fi
  i=$((i+1)); sleep 10; done' > "$1" 2>&1

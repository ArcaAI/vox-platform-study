#!/bin/bash
# TASK-1184: idle Valkey baseline over 10 s, taken before a run's window (caveat #77; compared against the W8 A7 sweep fix).
# Command rates per second from INFO commandstats deltas, ops/s, net in/out, clients, retained per-session keys.
# Runs on lab-srv-1 (kubectl). usage: w8-idle.sh   (read-only)
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml
kubectl -n hope-v2 exec hope-redis-0 -c redis -- sh -c 'A="valkey-cli -a $REDIS_PASSWORD --no-auth-warning"
s() { $A info commandstats | tr -d "\r" | grep -E "^cmdstat_(hgetall|scan|expire|hset|hget|xreadgroup|xadd|evalsha|eval|xinfo|ping):" | sed -E "s/:calls=([0-9]+).*/ \1/"; }
n() { $A info stats | tr -d "\r" | awk -F: "/^total_net_(output|input)_bytes|^total_commands_processed/{printf \"%s \", \$2}"; }
s > /tmp/ia; set -- $(n); c1=$1; i1=$2; o1=$3; sleep 10; s > /tmp/ib; set -- $(n); c2=$1; i2=$2; o2=$3
echo "idle_baseline_at $(date -u +%FT%TZ) window_s=10"
echo "ops_per_s $(( (c2-c1)/10 )) net_in_KBps $(( (i2-i1)/10/1024 )) net_out_KBps $(( (o2-o1)/10/1024 ))"
paste /tmp/ia /tmp/ib | awk "{printf \"%s_per_s %.1f\n\", \$1, (\$4-\$2)/10}" | sed "s/cmdstat_//"
$A info clients | tr -d "\r" | grep -E "^(connected_clients|blocked_clients):"; $A info memory | tr -d "\r" | grep -E "^used_memory_human:"
$A --scan --count 5000 --pattern "stt:{*" | sed -E "s/^stt:\{[^}]*\}//" | sort | uniq -c | tr -s " " | tr "\n" " " | sed "s/^/retained_keys /"; echo'

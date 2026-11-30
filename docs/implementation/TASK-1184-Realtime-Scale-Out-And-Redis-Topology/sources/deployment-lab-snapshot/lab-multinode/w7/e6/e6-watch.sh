#!/bin/bash
# TASK-1184 E-6 (AC-4) watcher, lab-srv-1: every second, in parallel, ask each Sentinel for the primary and each Valkey pod for
# its role, connected replicas, master link and XADD counters (cmdstat_xadd calls/rejected/failed); /api/v1/health every 5 s;
# r4 (W10b F-E6-3): /api/v1/health/ready of EVERY hope-api pod by pod IP every second ("<t> R <pod> <code>").
# r6 (F-E6-9 hypothesis): also master_repl_offset, slave_repl_offset and the slaveN lines (ip, state, offset, lag).
# kubectl exec goes through the kubelet, so a NetworkChaos partition of a pod does not hide it from this watcher.
# usage: e6-watch.sh <outfile> <seconds>
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; N=hope-v2; O=$1; S=$2
API=$(kubectl -n $N get svc hope-api -o jsonpath='{.spec.clusterIP}'); end=$(( $(date +%s) + S )); i=0
while [ $(date +%s) -lt $end ]; do
  t=$(date +%s.%N | cut -c1-14)
  for s in 0 1 2; do ( m=$(timeout 3 kubectl -n $N exec hope-valkey-sentinel-$s -c sentinel -- sh -c 'REDISCLI_AUTH="$(cat /valkey-users-secret/sentinel)" valkey-cli --user sentinel -p 26379 SENTINEL get-master-addr-by-name hope' </dev/null 2>/dev/null | head -1 | cut -d. -f1); echo "$t S$s ${m:-NA}" >> $O ) & done
  for p in 0 1 2; do ( r=$(timeout 3 kubectl -n $N exec hope-valkey-$p -c valkey -- sh -c 'REDISCLI_AUTH=$(cat /valkey-users-secret/default) valkey-cli --no-auth-warning info replication; REDISCLI_AUTH=$(cat /valkey-users-secret/default) valkey-cli --no-auth-warning info commandstats' </dev/null 2>/dev/null | tr -d '\r' | grep -E '^(role|connected_slaves|master_link_status|master_host|master_repl_offset|slave_repl_offset|slave[0-9]+|cmdstat_xadd):' | sed 's/cmdstat_xadd:/xadd=/' | tr '\n' ' '); echo "$t V$p ${r:-NA}" >> $O ) & done
  [ $((i % 10)) = 0 ] && PODS=$(kubectl -n $N get pod -l app=hope-api -o jsonpath='{range .items[*]}{.metadata.name}={.status.podIP} {end}' 2>/dev/null)
  for pi in $PODS; do ( c=$(curl -s -o /dev/null -w '%{http_code}' -m 2 http://${pi#*=}:8868/api/v1/health/ready); echo "$t R ${pi%%=*} $c" >> $O ) & done
  if [ $((i % 5)) = 0 ]; then ( h=$(curl -s -o /dev/null -w '%{http_code}' -m 3 http://$API:8868/api/v1/health); echo "$t H $h" >> $O ) & fi
  i=$((i+1)); wait; n=$(echo "$t + 1 - $(date +%s.%N)" | bc); [ "${n:0:1}" = "-" ] || sleep $n
done

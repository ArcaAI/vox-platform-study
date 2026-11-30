#!/bin/bash
# TASK-1184 E-13 watcher, lab-srv-1: every second, in parallel, each Valkey Cluster pod's role, cluster_state, known/size, and
# XADD counters ("<t> C<n> role=<r> state=<s> size=<n> xadd=calls=..."), CLUSTER NODES from the first answering pod every 2 s
# ("<t> N <id8> <hostname> <flags> <master8> <link> <slots>|..."), /api/v1/health/ready of every hope-api pod every second
# ("<t> R <pod> <code>") and /api/v1/health every 5 s ("<t> H <code>"). usage: e13-watch.sh <outfile> <seconds>
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; N=hope-v2; O=$1; S=$2
API=$(kubectl -n $N get svc hope-api -o jsonpath='{.spec.clusterIP}'); end=$(( $(date +%s) + S )); i=0
while [ $(date +%s) -lt $end ]; do
  t=$(date +%s.%N | cut -c1-14)
  for p in 0 1 2 3 4 5 6 7 8; do ( r=$(timeout 3 kubectl -n $N exec hope-valkey-cluster-$p -c valkey -- sh -c 'valkey-cli --no-auth-warning role | head -1; valkey-cli --no-auth-warning cluster info | grep -E "^cluster_(state|size|known_nodes|current_epoch):"; valkey-cli --no-auth-warning info commandstats | grep -E "^cmdstat_(xadd|xreadgroup|waitaof):"' </dev/null 2>/dev/null | tr -d '\r' | tr '\n' ' ' | sed 's/cmdstat_/ /g'); echo "$t C$p ${r:-NA}" >> $O ) & done
  if [ $((i % 2)) = 0 ]; then ( for p in 0 1 2 3 4 5 6 7 8; do n=$(timeout 3 kubectl -n $N exec hope-valkey-cluster-$p -c valkey -- sh -c 'valkey-cli --no-auth-warning cluster nodes' </dev/null 2>/dev/null) && [ -n "$n" ] && { echo "$n" | awk -v t=$t -v p=$p '{split($2,a,","); h=a[2]; sub(/\..*/,"",h); s=""; for(k=9;k<=NF;k++) s=s $k " "; printf "%s N%s %s %s %s %s %s %s\n", t, p, substr($1,1,8), h, $3, substr($4,1,8), $8, s}' >> $O; break; }; done ) & fi
  [ $((i % 10)) = 0 ] && PODS=$(kubectl -n $N get pod -l app=hope-api -o jsonpath='{range .items[*]}{.metadata.name}={.status.podIP} {end}' 2>/dev/null)
  for pi in $PODS; do ( c=$(curl -s -o /dev/null -w '%{http_code}' -m 2 http://${pi#*=}:8868/api/v1/health/ready); echo "$t R ${pi%%=*} $c" >> $O ) & done
  if [ $((i % 5)) = 0 ]; then ( h=$(curl -s -o /dev/null -w '%{http_code}' -m 3 http://$API:8868/api/v1/health); echo "$t H $h" >> $O ) & fi
  i=$((i+1)); wait; n=$(echo "$t + 1 - $(date +%s.%N)" | bc); [ "${n:0:1}" = "-" ] || sleep $n
done

#!/bin/bash
# lab-srv-1, every 2 s in parallel: CNPG status (currentPrimary/targetPrimary/phase/ready) + pg pod Ready/role; each Vault pod's
# sealed/is_self/raft index; /api/v1/health; every 5th tick SILO servers/drives online (mc admin info via silo-ha-0, falling back
# to silo-ha-3). usage: e14-watch.sh <outfile> <seconds>
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; N=hope-v2; O=$1; S=$2
API=$(kubectl -n $N get svc hope-api -o jsonpath='{.spec.clusterIP}'); end=$(( $(date +%s) + S )); i=0
while [ $(date +%s) -lt $end ]; do t=$(date +%s.%N | cut -c1-14)
  ( c=$(timeout 4 kubectl -n $N get cluster.postgresql.cnpg.io hope-pg -o jsonpath='{.status.currentPrimary} {.status.targetPrimary} {.status.readyInstances} {.status.phase}' 2>/dev/null); echo "$t PG $c" >> $O ) &
  ( c=$(timeout 4 kubectl -n $N get pod -l cnpg.io/cluster=hope-pg -o jsonpath='{range .items[*]}{.metadata.name}:{.metadata.labels.cnpg\.io/instanceRole}:{.status.containerStatuses[?(@.name=="postgres")].ready} {end}' 2>/dev/null); echo "$t PGPODS $c" >> $O ) &
  for v in 0 1 2; do ( c=$(timeout 4 kubectl -n $N exec hope-vault-$v -c vault -- vault status -format=json </dev/null 2>/dev/null | jq -c '{s:.sealed,l:(.is_self//false),i:.raft_committed_index}' 2>/dev/null); echo "$t V$v ${c:-NA}" >> $O ) & done
  ( h=$(curl -s -o /dev/null -w '%{http_code}' -m 3 http://$API:8868/api/v1/health); echo "$t H $h" >> $O ) &
  if [ $((i % 5)) = 0 ]; then ( for sp in hope-silo-ha-0 hope-silo-ha-3; do c=$(timeout 8 kubectl -n $N exec $sp -- mc --insecure admin info n --json </dev/null 2>/dev/null | jq -c '{srv:[.info.servers[]?|select(.state=="online")]|length, drv:[.info.servers[]?.drives[]?|select(.state=="ok")]|length}' 2>/dev/null); [ -n "$c" ] && { echo "$t SILO $sp $c" >> $O; break; }; done; [ -n "$c" ] || echo "$t SILO NA" >> $O ) & fi
  i=$((i+1)); wait; n=$(echo "$t + 2 - $(date +%s.%N)" | bc); [ "${n:0:1}" = "-" ] || sleep $n
done

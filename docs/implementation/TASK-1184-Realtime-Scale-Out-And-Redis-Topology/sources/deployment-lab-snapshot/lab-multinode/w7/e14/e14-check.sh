#!/bin/bash
# lab-srv-1: one-line cluster check. CNPG ready 3/3 + 2 quorum standbys; Vault 3 unsealed + 3 raft voters; SILO 4/4 servers online
# (+ drives); Valkey 2 online replicas; hope-v2 pods not Ready (gpu-process-exporter and Completed excepted); nodes not Ready.
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; N=hope-v2
pg=$(kubectl -n $N get cluster.postgresql.cnpg.io hope-pg -o jsonpath='{.status.readyInstances}/{.spec.instances} {.status.currentPrimary}')
P=${pg#* }; sb=$(kubectl -n $N exec $P -c postgres -- psql -X -qAt -c "select count(*) from pg_stat_replication where state='streaming' and sync_state in ('quorum','sync')" </dev/null 2>/dev/null)
us=0; idx=""; ld=0; for v in 0 1 2; do j=$(timeout 8 kubectl -n $N exec hope-vault-$v -c vault -- vault status -format=json </dev/null 2>/dev/null); [ "$(echo "$j" | jq -r .sealed 2>/dev/null)" = false ] && us=$((us+1)); [ "$(echo "$j" | jq -r '.is_self//false' 2>/dev/null)" = true ] && ld=$((ld+1)); idx="$idx $(echo "$j" | jq -r '.raft_committed_index//0' 2>/dev/null)"; done
rv=$(echo $idx | tr ' ' '\n' | sort -n | sed -n '1p;$p' | tr '\n' ' ' | awk '{print $2-$1}')   # raft index spread (no token: peers list NOT available)
si=$(timeout 20 kubectl -n $N exec hope-silo-ha-0 -- mc --insecure admin info n --json </dev/null 2>/dev/null | jq -r '[.info.servers[]?|select(.state=="online")]|length' 2>/dev/null)
sd=$(timeout 20 kubectl -n $N exec hope-silo-ha-0 -- mc --insecure admin info n --json </dev/null 2>/dev/null | jq -r '[.info.servers[]?.drives[]?|select(.state=="ok")]|length' 2>/dev/null)
k=$(bash /root/e6/e6-prim.sh | cut -d' ' -f1); kr=$(kubectl -n $N exec $k -c valkey -- sh -c 'REDISCLI_AUTH=$(cat /valkey-users-secret/default) valkey-cli --no-auth-warning info replication' </dev/null 2>/dev/null | grep -c 'state=online')
nr=$(kubectl -n $N get pod --no-headers | grep -v -E 'Completed|gpu-process-exporter' | awk '{split($2,a,"/"); if (a[1]!=a[2] || $3!="Running") print $1}' | wc -l)
nn=$(kubectl get node --no-headers | awk '$2!="Ready"' | wc -l)
echo "pg=$pg sync_standbys=$sb vault_unsealed=$us vault_leaders=$ld vault_raft_spread=${rv:-?} silo_servers=${si:-?} silo_drives_ok=${sd:-?} valkey_replicas=$kr pods_notready=$nr nodes_notready=$nn"

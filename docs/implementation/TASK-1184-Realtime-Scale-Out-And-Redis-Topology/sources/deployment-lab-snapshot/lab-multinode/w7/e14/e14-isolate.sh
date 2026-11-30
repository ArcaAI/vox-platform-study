#!/bin/bash
# lab-srv-1: before a VM stop of <node> for service <svc>, move every OTHER data-tier leader off that node, so the case fails one
# service only: Valkey -> SENTINEL FAILOVER; Postgres -> CNPG switchover (status.targetPrimary) to a replica on another node;
# Vault -> graceful delete of the active pod (it steps down; Raft elects another). Each move is logged and waited for.
# usage: e14-isolate.sh <node> <svc: pg|vault|silo>
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; N=hope-v2; NODE=$1; SVC=$2
t() { date -u +%T; }
for i in 1 2 3; do set -- $(bash /root/e14/e14-lead.sh | awk '$1=="valkey"'); [ "$3" = "$NODE" ] || break
  echo "$(t) isolate: valkey primary $2 on $NODE -> SENTINEL FAILOVER"
  kubectl -n $N exec hope-valkey-sentinel-0 -c sentinel -- sh -c 'REDISCLI_AUTH="$(cat /valkey-users-secret/sentinel)" valkey-cli --user sentinel -p 26379 SENTINEL FAILOVER hope' </dev/null; sleep 20; done
if [ "$SVC" != pg ]; then
  for i in 1 2; do set -- $(bash /root/e14/e14-lead.sh | awk '$1=="pg"'); [ "$3" = "$NODE" ] || break
    tgt=$(kubectl -n $N get pod -l cnpg.io/cluster=hope-pg,cnpg.io/instanceRole=replica -o jsonpath='{range .items[*]}{.metadata.name} {.spec.nodeName}{"\n"}{end}' | awk -v n=$NODE '$2!=n && $2!="lab-cpu-2"{print $1; exit}')
    [ -n "$tgt" ] || tgt=$(kubectl -n $N get pod -l cnpg.io/cluster=hope-pg,cnpg.io/instanceRole=replica -o jsonpath='{range .items[*]}{.metadata.name} {.spec.nodeName}{"\n"}{end}' | awk -v n=$NODE '$2!=n{print $1; exit}')
    echo "$(t) isolate: pg primary $2 on $NODE -> switchover to $tgt"
    kubectl -n $N patch cluster.postgresql.cnpg.io hope-pg --subresource=status --type=merge -p "{\"status\":{\"targetPrimary\":\"$tgt\",\"targetPrimaryTimestamp\":\"$(date -u +%Y-%m-%dT%H:%M:%SZ)\",\"phase\":\"Switchover in progress\",\"phaseReason\":\"E-14 isolate: switching over to $tgt\"}}"
    for j in $(seq 1 60); do c=$(kubectl -n $N get cluster.postgresql.cnpg.io hope-pg -o jsonpath='{.status.currentPrimary} {.status.phase}'); [ "${c%% *}" = "$tgt" ] && echo "$c" | grep -q healthy && break; sleep 5; done; echo "$(t) isolate: pg now $c"; done
fi
if [ "$SVC" != vault ]; then
  for i in 1 2 3; do set -- $(bash /root/e14/e14-lead.sh | awk '$1=="vault"'); [ "$3" = "$NODE" ] || break
    echo "$(t) isolate: vault leader $2 on $NODE -> delete pod (graceful step-down)"; kubectl -n $N delete pod $2 --wait=false >/dev/null
    sleep 30; kubectl -n $N wait --for=condition=Ready pod/$2 --timeout=300s >/dev/null; done
fi
echo "$(t) isolate done: $(bash /root/e14/e14-lead.sh | tr '\n' ' ')"

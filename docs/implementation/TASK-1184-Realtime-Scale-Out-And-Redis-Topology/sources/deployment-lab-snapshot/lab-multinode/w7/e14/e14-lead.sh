#!/bin/bash
# lab-srv-1: one line per data-tier leader: "pg <pod> <node>", "vault <pod> <node>", "valkey <pod> <node>".
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; N=hope-v2
nd() { kubectl -n $N get pod $1 -o jsonpath='{.spec.nodeName}' 2>/dev/null; }
p=$(kubectl -n $N get cluster.postgresql.cnpg.io hope-pg -o jsonpath='{.status.currentPrimary}'); echo "pg $p $(nd $p)"
for v in 0 1 2; do s=$(timeout 8 kubectl -n $N exec hope-vault-$v -c vault -- vault status -format=json </dev/null 2>/dev/null | jq -r '.is_self // false'); [ "$s" = true ] && { echo "vault hope-vault-$v $(nd hope-vault-$v)"; break; }; done
k=$(bash /root/e6/e6-prim.sh); echo "valkey $k"

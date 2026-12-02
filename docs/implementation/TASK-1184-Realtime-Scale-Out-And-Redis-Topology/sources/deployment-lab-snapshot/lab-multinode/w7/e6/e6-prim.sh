#!/bin/bash
# lab-srv-1: print "<primary pod> <node>" from the first Sentinel that answers (one can be down after a qm stop).
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; N=hope-v2
for s in 0 1 2; do p=$(timeout 10 kubectl -n $N exec hope-valkey-sentinel-$s -c sentinel -- sh -c 'REDISCLI_AUTH="$(cat /valkey-users-secret/sentinel)" valkey-cli --user sentinel -p 26379 SENTINEL get-master-addr-by-name hope' </dev/null 2>/dev/null | head -1 | cut -d. -f1); [ -n "$p" ] && break; done
[ -n "$p" ] && echo "$p $(kubectl -n $N get pod $p -o jsonpath='{.spec.nodeName}')"

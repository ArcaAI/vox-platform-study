#!/bin/bash
# lab-srv-1: per pod of each client service, log lines since <rfc3339>: total, level error/fatal, and lines naming the data tier
# (postgres/prisma/database/vault/s3/minio/silo/connection refused/timeout); top 6 message templates of the data-tier lines.
# usage: e14-logs.sh <since-rfc3339> <outdir>
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; N=hope-v2; SINCE=$1; O=$2; mkdir -p $O
RX='postgres|prisma|database|\bpg\b|vault|s3|minio|silo|ECONNREFUSED|ECONNRESET|connection refused|could not connect|timeout|terminating connection|read-only|recovery'
for app in hope-api hope-stt hope-harness hope-harness-worker hope-text hope-temporal hope-temporal-history hope-temporal-matching hope-temporal-worker hope-stt-batch-temporal hope-postgres-pooler; do
  for p in $(kubectl -n $N get pod -l app=$app -o name 2>/dev/null; [ $app = hope-postgres-pooler ] && kubectl -n $N get pod -l cnpg.io/poolerName -o name 2>/dev/null); do
    kubectl -n $N logs $p --all-containers --since-time=$SINCE 2>/dev/null > $O/${p#pod/}.log
    tot=$(wc -l < $O/${p#pod/}.log); er=$(grep -ciE '"level":"(error|fatal)"|"level":(50|60)|level=error|\bERROR\b|\bFATAL\b' $O/${p#pod/}.log); dt=$(grep -ciE "$RX" $O/${p#pod/}.log)
    echo "$app ${p#pod/} lines=$tot errors=$er datatier=$dt restarts=$(kubectl -n $N get $p -o jsonpath='{range .status.containerStatuses[*]}{.restartCount},{end}' 2>/dev/null)"
    grep -iE "$RX" $O/${p#pod/}.log | sed -E 's/.*"message":"([^"]{0,90}).*/\1/; s/[0-9a-f]{8}-[0-9a-f-]{27}/<id>/g; s/[0-9]+/N/g' | cut -c1-100 | sort | uniq -c | sort -rn | head -6 | sed 's/^/     /'
  done
done
gzip -f $O/*.log 2>/dev/null; true

#!/bin/bash
# TASK-1184 E-13 r6c (F-E13-13), lab-srv-1: every 15 s, per Cluster pod that answers: role, the stt:{*}:audio keys it holds,
# their summed XLEN, used_memory, and the cumulative call counts of the commands that can shrink a stream or drop a key
# (xtrim, xdel, del, unlink, expire, pexpire). usage: e13-xlen.sh <out> <seconds>. Reads only (SCAN, XLEN, INFO).
O=$1; END=$(( $(date +%s) + $2 )); export KUBECONFIG=/etc/rancher/k3s/k3s.yaml
while [ $(date +%s) -lt $END ]; do t=$(date +%s.%N | cut -c1-14)
  for p in 0 1 2 3 4 5 6 7 8; do
    r=$(timeout 20 kubectl -n hope-v2 exec hope-valkey-cluster-$p -c valkey -- sh -c '
      c="valkey-cli --no-auth-warning"; role=$($c role | head -1)
      ks=$($c --scan --pattern "stt:{*}:audio" | wc -l)
      xl=$($c --scan --pattern "stt:{*}:audio" | sed "s/^/XLEN /" | $c | awk "{s+=\$1} END {print s+0}")
      mem=$($c info memory | grep -o "^used_memory:[0-9]*" | cut -d: -f2)
      cs=$($c info commandstats | grep -oE "^cmdstat_(xtrim|xdel|del|unlink|expire|pexpire):calls=[0-9]+" | sed "s/cmdstat_//; s/:calls=/=/" | tr "\n" " ")
      echo "$role keys=$ks xlen=$xl used_memory=$mem $cs"' </dev/null 2>/dev/null | tr -d '\r')
    echo "$t C$p ${r:-no-answer}"; done >> $O
  sleep 15; done

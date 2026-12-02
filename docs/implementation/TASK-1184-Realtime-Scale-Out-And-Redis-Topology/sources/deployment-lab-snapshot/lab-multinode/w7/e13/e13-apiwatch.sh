#!/bin/bash
# TASK-1184 E-13 r10 (§25), lab-srv-1: every 5 s, the api pod(s): Ready condition, restart count, and the cumulative
# "Command timed out" / "Redis is unreachable" counts in the full follower log (F-E13-16 bars). Reads only.
# usage: e13-apiwatch.sh <out> <seconds>
O=$1; END=$(( $(date +%s) + $2 )); export KUBECONFIG=/etc/rancher/k3s/k3s.yaml
while [ $(date +%s) -lt $END ]; do t=$(date +%s.%N | cut -c1-14)
  kubectl -n hope-v2 get pod -l app=hope-api -o jsonpath='{range .items[*]}{.metadata.name} {.status.containerStatuses[0].ready} {.status.containerStatuses[0].restartCount}{"\n"}{end}' 2>/dev/null |
  while read p r c; do f=/root/e13/apilogs/$p.log; echo "$t $p ready=$r restarts=$c cmd_timeout=$(grep -c 'Command timed out' $f 2>/dev/null) redis_unreachable=$(grep -c 'Redis is unreachable' $f 2>/dev/null)"; done >> $O
  sleep 5; done

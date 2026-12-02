#!/bin/bash
# E-2d side data (not E-6): while a hope-valkey StatefulSet rollout runs, poll the Sentinel primary every second and hope-api
# /health every 5 s (1/s tripped the gateway rate limit in part 1); log every primary change and every non-200; at the end count Redis/Valkey error lines in hope-api and hope-stt logs.
# usage (lab-srv-1): e2d-failwatch.sh <label> <kubectl patch json for sts hope-valkey>
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; N=hope-v2; L=$1; P=$2
m() { kubectl -n $N exec hope-valkey-sentinel-0 -c sentinel -- sh -c 'REDISCLI_AUTH="$(cat /valkey-users-secret/sentinel)" valkey-cli --user sentinel -p 26379 SENTINEL get-master-addr-by-name hope' 2>/dev/null | head -1 | cut -d. -f1; }
API=$(kubectl -n $N get svc hope-api -o jsonpath='{.spec.clusterIP}')
t0=$(date -u +%s); last=$(m); echo "$(date -u +%T) [$L] start, primary $last"
kubectl -n $N patch sts hope-valkey --type json -p "$P" >/dev/null && echo "$(date -u +%T) [$L] patched"
( kubectl -n $N rollout status sts/hope-valkey --timeout=900s >/dev/null 2>&1; touch /tmp/e2d-roll-done ) & rm -f /tmp/e2d-roll-done
bad=0; n=0; i=0
while [ ! -e /tmp/e2d-roll-done ]; do
  c=$(m); [ -n "$c" ] && [ "$c" != "$last" ] && { echo "$(date -u +%T) [$L] PRIMARY $last -> $c"; last=$c; }
  i=$((i+1)); if [ $((i % 5)) = 0 ]; then h=$(curl -s -o /dev/null -w '%{http_code}' -m 2 http://$API:8868/api/v1/health); n=$((n+1)); [ "$h" = 200 ] || { bad=$((bad+1)); echo "$(date -u +%T) [$L] api health $h"; }; fi
  sleep 1; done
sleep 20; c=$(m); [ "$c" != "$last" ] && echo "$(date -u +%T) [$L] PRIMARY $last -> $c (after rollout)"
s=$(( $(date -u +%s) - t0 + 30 ))
echo "$(date -u +%T) [$L] rollout done in $(( $(date -u +%s) - t0 - 20 )) s; api health non-200 $bad of $n; primary now $c"
for d in hope-api hope-stt; do echo "  $d log lines (last ${s}s) naming redis/valkey/sentinel with error|reconnect|READONLY|failover: $(kubectl -n $N logs deploy/$d --all-containers --since=${s}s 2>/dev/null | grep -iE 'redis|valkey|sentinel' | grep -ciE 'error|reconnect|readonly|failover|ECONN|closed')"; done
for p in hope-valkey-0 hope-valkey-1 hope-valkey-2; do echo "  $p $(kubectl -n $N get pod $p -o jsonpath='{.status.phase} cpu={.spec.containers[0].resources.limits.cpu} restarts={.status.containerStatuses[0].restartCount}')"; done

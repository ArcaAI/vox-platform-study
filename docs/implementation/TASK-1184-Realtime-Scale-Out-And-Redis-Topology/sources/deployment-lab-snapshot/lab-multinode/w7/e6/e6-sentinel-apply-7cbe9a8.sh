# TASK-1184 lab: apply deployment 7cbe9a8 live (cherry-picked as 0ef8873): Sentinel failover-timeout 60000 -> 20000 in
# ConfigMap hope-valkey-sentinel-scripts (sentinel-start.sh) + StatefulSet hope-valkey-sentinel checksum/sentinelconfig
# db36c089... -> 538523bd... (rolls the Sentinels). Exactly the two changes of the commit; the live script equalled the pre-commit render.
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; N=hope-v2
kubectl -n $N get cm hope-valkey-sentinel-scripts -o json | jq '.data["sentinel-start.sh"] |= sub("sentinel failover-timeout \\$\\{MASTER_SET\\} 60000"; "sentinel failover-timeout ${MASTER_SET} 20000") | del(.metadata.resourceVersion,.metadata.uid,.metadata.creationTimestamp,.metadata.managedFields)' > /tmp/sent-cm.json
grep -c 'failover-timeout ${MASTER_SET} 20000' /tmp/sent-cm.json | sed 's/^/lines with 20000: /'
kubectl apply -f /tmp/sent-cm.json
kubectl -n $N patch sts hope-valkey-sentinel --type merge -p '{"spec":{"template":{"metadata":{"annotations":{"checksum/sentinelconfig":"538523bd536e82efb427ed07b8b30925"}}}}}'
kubectl -n $N rollout status sts/hope-valkey-sentinel --timeout=600s | tail -1
for s in 0 1 2; do echo "sentinel-$s $(kubectl -n $N exec hope-valkey-sentinel-$s -c sentinel -- sh -c 'REDISCLI_AUTH="$(cat /valkey-users-secret/sentinel)" valkey-cli --user sentinel -p 26379 SENTINEL master hope' </dev/null | tr -d '\r' | sed -n '/^failover-timeout$/{n;p;}') master=$(kubectl -n $N exec hope-valkey-sentinel-$s -c sentinel -- sh -c 'REDISCLI_AUTH="$(cat /valkey-users-secret/sentinel)" valkey-cli --user sentinel -p 26379 SENTINEL get-master-addr-by-name hope' </dev/null | head -1 | cut -d. -f1)"; done

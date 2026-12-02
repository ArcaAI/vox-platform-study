export KUBECONFIG=/etc/rancher/k3s/k3s.yaml
# E-2d: free closed synthetic sessions' audio streams (keys with a TTL) on the Valkey PRIMARY (Sentinel-resolved)
VP=$(kubectl -n hope-v2 exec hope-valkey-sentinel-0 -c sentinel -- sh -c 'REDISCLI_AUTH="$(cat /valkey-users-secret/sentinel)" valkey-cli --user sentinel -p 26379 SENTINEL get-master-addr-by-name hope' 2>/dev/null | head -1 | cut -d. -f1)
kubectl -n hope-v2 exec $VP -c valkey -- sh -c 'export REDISCLI_AUTH=$(cat /valkey-users-secret/default); C="valkey-cli --no-auth-warning"; n=0; for k in $($C --scan --pattern "stt:{*}:audio" --count 1000); do t=$($C ttl "$k"); [ "$t" -gt 0 ] && $C unlink "$k" >/dev/null && n=$((n+1)); done; echo unlinked $n on '$VP'; $C info memory | grep used_memory_human'

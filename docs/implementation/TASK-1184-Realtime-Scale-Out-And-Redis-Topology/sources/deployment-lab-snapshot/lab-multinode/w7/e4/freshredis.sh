export KUBECONFIG=/etc/rancher/k3s/k3s.yaml
rc=$(kubectl -n hope-v2 get pod hope-redis-0 -o jsonpath='{.status.containerStatuses[0].restartCount}')
if [ "$rc" != 0 ]; then kubectl -n hope-v2 delete pod hope-redis-0 --wait=true >/dev/null; fi
for i in $(seq 1 120); do r=$(kubectl -n hope-v2 exec hope-redis-0 -- sh -c 'redis-cli -a "$REDIS_PASSWORD" --no-auth-warning ping' 2>/dev/null); [ "$r" = PONG ] && break; sleep 2; done
echo "redis restartCount-before=$rc now=$(kubectl -n hope-v2 get pod hope-redis-0 -o jsonpath='{.status.containerStatuses[0].restartCount}') ping=$r"

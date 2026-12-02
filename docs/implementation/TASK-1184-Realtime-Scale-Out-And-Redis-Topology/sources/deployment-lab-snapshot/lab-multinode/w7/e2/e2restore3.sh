export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; N=hope-v2
bash /root/lab-entitlement.sh clear 2>&1 | tail -1
bash /root/lab-settings.sh set stt.streaming.audioTrimIntervalS 30 2>&1 | tail -1
bash /root/lab-settings.sh set sttStreaming.audioWriter.mode '"single"' 2>&1 | tail -1
if kubectl -n $N get hpa hope-stt >/dev/null 2>&1; then kubectl -n $N patch hpa hope-stt --type merge -p '{"spec":{"minReplicas":1,"maxReplicas":1}}' >/dev/null; fi
kubectl -n $N scale deploy/hope-stt --replicas=1 >/dev/null; kubectl -n $N rollout restart deploy/hope-stt >/dev/null; kubectl -n $N rollout status deploy/hope-stt --timeout=600s | tail -1
kubectl -n $N exec hope-redis-0 -- sh -c 'redis-cli -a "$REDIS_PASSWORD" --no-auth-warning config set appendfsync everysec'
kubectl -n $N patch hpa hope-api --type merge -p '{"spec":{"minReplicas":1,"maxReplicas":3}}' >/dev/null && echo hpa-api-1-3
kubectl -n $N rollout restart deploy/hope-api >/dev/null; kubectl -n $N rollout status deploy/hope-api --timeout=300s | tail -1

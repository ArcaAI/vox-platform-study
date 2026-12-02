export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; N=hope-v2
bash /root/lab-entitlement.sh set 400 2>&1 | tail -2
bash /root/lab-settings.sh set stt.streaming.audioTrimIntervalS 10 2>&1 | tail -1
if kubectl -n $N get hpa hope-stt >/dev/null 2>&1; then kubectl -n $N patch hpa hope-stt --type merge -p '{"spec":{"minReplicas":3,"maxReplicas":3}}' >/dev/null; echo hpa-stt-3; fi
kubectl -n $N scale deploy/hope-stt --replicas=3 >/dev/null; kubectl -n $N rollout restart deploy/hope-stt >/dev/null; kubectl -n $N rollout status deploy/hope-stt --timeout=900s | tail -1
kubectl -n $N get pods -o wide --no-headers | grep '^hope-stt-' | awk '{print $1,$2,$3,$7}'

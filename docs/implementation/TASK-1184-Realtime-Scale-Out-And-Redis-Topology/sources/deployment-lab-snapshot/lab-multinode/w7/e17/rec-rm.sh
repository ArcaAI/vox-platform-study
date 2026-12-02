export KUBECONFIG=/etc/rancher/k3s/k3s.yaml
m() { kubectl -n hope-v2 exec hope-silo-0 -- sh -c "mc alias set l https://127.0.0.1:9000 \"\$MINIO_ROOT_USER\" \"\$MINIO_ROOT_PASSWORD\" --insecure >/dev/null && $1"; }
echo "df before: $(kubectl -n hope-v2 exec hope-silo-0 -- df -h /data 2>/dev/null | tail -1)"
for p in hope-recordings-arcaai/2026/11/24/ hope-recordings-arcaai/2026/11/25/; do
  echo "$(date -u +%T) $p before: $(m "mc du --insecure l/$p" | tail -1)"
  echo "  removed objects: $(m "mc rm --recursive --force --insecure l/$p" | wc -l)"
  echo "$(date -u +%T) $p after: $(m "mc ls --recursive --insecure l/$p" | wc -l) objects left"
done
echo "df after: $(kubectl -n hope-v2 exec hope-silo-0 -- df -h /data 2>/dev/null | tail -1)"

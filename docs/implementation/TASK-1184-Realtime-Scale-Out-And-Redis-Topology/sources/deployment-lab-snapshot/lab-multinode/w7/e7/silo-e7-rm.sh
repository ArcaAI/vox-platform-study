export KUBECONFIG=/etc/rancher/k3s/k3s.yaml
m() { kubectl -n hope-v2 exec hope-silo-0 -- sh -c "mc alias set l https://127.0.0.1:9000 \"\$MINIO_ROOT_USER\" \"\$MINIO_ROOT_PASSWORD\" --insecure >/dev/null && $1"; }
P=hope-recordings-arcaai/2026/11/25/streams/
m "mc ls --insecure l/$P" | awk '{print $NF}' | sort > /tmp/sdirs.txt; echo "session dirs: $(wc -l < /tmp/sdirs.txt), E-7 (01a211e0-): $(grep -c '^01a211e0-' /tmp/sdirs.txt), other: $(grep -vc '^01a211e0-' /tmp/sdirs.txt)"
n=0; for d in $(grep '^01a211e0-' /tmp/sdirs.txt); do c=$(m "mc rm --recursive --force --insecure l/$P$d" | wc -l); n=$((n+c)); done; echo "$(date -u +%T) removed objects: $n"
m "mc ls --insecure --recursive l/hope-recordings-arcaai/" | grep -c '01a211e0-' ; m "mc du --insecure l/hope-recordings-arcaai/" | tail -1

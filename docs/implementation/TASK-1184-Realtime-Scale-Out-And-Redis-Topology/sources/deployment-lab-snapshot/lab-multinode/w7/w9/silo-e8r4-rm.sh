export KUBECONFIG=/etc/rancher/k3s/k3s.yaml
m() { kubectl -n hope-v2 exec hope-silo-0 -- sh -c "mc alias set l https://127.0.0.1:9000 \"\$MINIO_ROOT_USER\" \"\$MINIO_ROOT_PASSWORD\" --insecure >/dev/null && $1"; }
P=hope-recordings-arcaai/2026/11/25/streams/
m "mc ls --insecure l/$P" | awk '{print $NF}' | sed 's#/$##' | sort > /tmp/sdirs.txt
grep -Fxf /root/e8r4-session-ids.txt /tmp/sdirs.txt > /tmp/e8dirs.txt; echo "session dirs: $(wc -l < /tmp/sdirs.txt), E8R4 matched: $(wc -l < /tmp/e8dirs.txt)"
n=0; for d in $(cat /tmp/e8dirs.txt); do c=$(m "mc rm --recursive --force --insecure l/$P$d/" | wc -l); n=$((n+c)); done; echo "$(date -u +%T) removed objects: $n"
m "mc ls --insecure --recursive l/hope-recordings-arcaai/" > /tmp/rec2.txt; echo "left in bucket: $(wc -l < /tmp/rec2.txt) objects; E8R4 ids left: $(grep -cFf /root/e8r4-session-ids.txt /tmp/rec2.txt)"; m "mc du --insecure l/hope-recordings-arcaai/" | tail -1

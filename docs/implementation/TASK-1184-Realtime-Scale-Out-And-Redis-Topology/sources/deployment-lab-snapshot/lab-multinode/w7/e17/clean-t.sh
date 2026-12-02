export KUBECONFIG=/etc/rancher/k3s/k3s.yaml
m() { kubectl -n hope-v2 exec hope-silo-0 -- sh -c "mc alias set l https://127.0.0.1:9000 \"\$MINIO_ROOT_USER\" \"\$MINIO_ROOT_PASSWORD\" --insecure >/dev/null && $1"; }
echo "df before: $(kubectl -n hope-v2 exec hope-silo-0 -- df -h /data | tail -1)"
for p in hope-recordings-arcaai/2026/11/jobs/ hope-recordings-arcaai/2026/11/25/jobs/ hope-recordings-arcaai/checkpoints/jobs/01a2117f-fcc2-75dc-9ee7-b209402b638d/; do
  echo "$(date -u +%T) $p before: $(m "mc du --insecure l/$p" | tail -1)"; echo "  removed: $(m "mc rm --recursive --force --insecure l/$p" | wc -l)"; echo "  left: $(m "mc ls --recursive --insecure l/$p" | wc -l)"; done
echo "bucket now: $(m 'mc du --insecure l/hope-recordings-arcaai' | tail -1)"; echo "df after: $(kubectl -n hope-v2 exec hope-silo-0 -- df -h /data | tail -1)"
cd /root/e17 && python3 - <<'PY'
import sys, json; sys.argv = [sys.argv[0], 'x']; exec(open('/root/e17/e17t-submit.py').read().split("if sys.argv[1] == 'submit'")[0])
i = '01a211c6-1001-7ae2-bbbc-a7fe654d65d4'
print('schema GET', req('GET', f'/admin/consultation-context-schemas/{i}', h=A)[0])
s, j = req('DELETE', f'/admin/consultation-context-schemas/{i}', h=A); print('schema DELETE', s, str(j)[:120])
print('schema GET after', req('GET', f'/admin/consultation-context-schemas/{i}', h=A)[0])
PY
rm -f /root/e17/e17t-52min.wav; ls -l /root/e17/*.wav

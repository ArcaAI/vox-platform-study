#!/bin/bash
# E-11: resume the incremental mc mirror of one bucket into an existing e11 backup dir (same mechanics as e11-backup.sh:
# the silo image's own mc, port-forward, credentials only in MC_HOST env). Up to 20 passes, then recompute SHA256SUMS.
set -uo pipefail; umask 077
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; N=hope-v2; O=$1; B=$2; cd $O; MC=/root/lab-backups/.mcli
PFM=; pf() { [ -n "$PFM" ] && kill -0 $PFM 2>/dev/null && return 0; kubectl -n $N port-forward svc/hope-minio 19000:9000 >>/tmp/pf-e11.log 2>&1 & PFM=$!; sleep 3; }
trap '[ -n "$PFM" ] && kill $PFM 2>/dev/null' EXIT
q() { python3 -c 'import sys,urllib.parse; print(urllib.parse.quote(sys.stdin.read(), safe=""))'; }
MU=$(kubectl -n $N get secret hope-minio-root -o jsonpath='{.data.MINIO_ROOT_USER}' | base64 -d | q)
MP=$(kubectl -n $N get secret hope-minio-root -o jsonpath='{.data.MINIO_ROOT_PASSWORD}' | base64 -d | q)
export MC_CONFIG_DIR=$O/.mc MC_HOST_lab="https://$MU:$MP@127.0.0.1:19000"; unset MU MP
s=$(date -u +%s)
for i in $(seq 1 20); do pf; $MC mirror --insecure --quiet lab/$B silo/$B >/dev/null 2>>mirror-errors.txt && { echo "$B resume pass $i ok" >> mirror-errors.txt; break; }; echo "$B resume pass $i failed ($(find silo/$B -type f | wc -l) files)" >> mirror-errors.txt; kill $PFM 2>/dev/null; PFM=; sleep 3; done
pf; $MC du --insecure lab/$B >> silo-counts.txt; echo "$(( $(date -u +%s) - s )) s  mirror-resume $B" >> timings.txt
unset MC_HOST_lab; rm -rf $O/.mc
find . -type f ! -name SHA256SUMS -print0 | sort -z | xargs -0 sha256sum > SHA256SUMS
echo "$B: $(find silo/$B -type f | wc -l) files, $(du -sm silo/$B | cut -f1) MB; source: $(tail -1 silo-counts.txt)"; tail -3 mirror-errors.txt; echo RESUME-DONE

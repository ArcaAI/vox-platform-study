#!/bin/bash
# TASK-1184 lab #82, OWNER-REQUESTED placement (2026-11-22, relayed by the orchestrator): copy the Cadence-Fast punctuation
# weights the owner placed on the host (/mnt/medish/huggingface/hub/models--ai4bharat--Cadence-Fast, rev 8971c501…, read-only
# to the lab through the lab-hf virtiofs bind on lab-gpu-1/2) into the lab SILO bucket hope-models at
# hf/hub/models--ai4bharat--Cadence-Fast/ (STT reads HF_HUB_CACHE=/mnt/models-bucket/hf/hub = s3fs of hope-models).
# Route (no credential leaves lab-srv-1, nothing installed on the host, no SSH key between VMs):
#   lab-gpu-1: tar the folder into /tmp/cfserve, serve that ONE file on the lab LAN (python http.server, 15 min max)
#   lab-srv-1: fetch it, check sha256, unpack, `mcli mirror` into hope-models with the silo image's own mcli through a
#              port-forward (as e11-backup.sh), verify object count + model.safetensors size; remove the temp copies.
# Never run while STT is finalizing sessions (it archives to SILO). Runs on pve-node1. usage: cadence-place.sh
set -euo pipefail
GPU=624; GIP=10.10.1.75; PORT=18080; M=models--ai4bharat--Cadence-Fast; SRC=/mnt/medish/huggingface/hub
log() { echo "$(date -u +%T) $*"; }
log "pack on lab-gpu-1"
echo "set -e; rm -rf /tmp/cfserve; mkdir -p /tmp/cfserve; tar -C $SRC -cf /tmp/cfserve/cadence.tar $M; ls -l /tmp/cfserve/cadence.tar | awk '{print \$5}'; sha256sum /tmp/cfserve/cadence.tar | cut -d' ' -f1; find $SRC/$M -type f | wc -l; stat -c %s $SRC/$M/snapshots/*/model.safetensors" | /root/gx.sh $GPU 300 | grep -v '^\[exit' > /tmp/cf-src.txt
cat /tmp/cf-src.txt; SHA=$(sed -n 2p /tmp/cf-src.txt); NF=$(sed -n 3p /tmp/cf-src.txt); SZ=$(sed -n 4p /tmp/cf-src.txt)
echo "systemctl reset-failed cfserve >/dev/null 2>&1; systemd-run --quiet --collect --unit=cfserve timeout 900 python3 -m http.server $PORT --bind $GIP --directory /tmp/cfserve; sleep 2; systemctl is-active cfserve" | /root/gx.sh $GPU 30 | grep -v '^\[exit'
log "fetch + verify on lab-srv-1, mirror into hope-models"
cat > /tmp/cf-srv1.sh <<X
set -euo pipefail; umask 077
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; N=hope-v2; T=/root/lab-stage; rm -rf \$T; mkdir -p \$T
curl -fsS http://$GIP:$PORT/cadence.tar -o \$T/cadence.tar
[ "\$(sha256sum \$T/cadence.tar | cut -d' ' -f1)" = "$SHA" ] && echo "sha256 OK" || { echo "sha256 MISMATCH"; exit 1; }
tar -C \$T -xf \$T/cadence.tar; rm -f \$T/cadence.tar; echo "unpacked files \$(find \$T/$M -type f | wc -l)"
MC=/root/lab-backups/.mcli; [ -x \$MC ] || { kubectl -n \$N exec hope-silo-0 -c silo -- cat /usr/bin/mcli > \$MC; chmod 700 \$MC; }
kubectl -n \$N port-forward svc/hope-minio 19001:9000 >/tmp/pf-cf.log 2>&1 & PF=\$!; trap 'kill \$PF 2>/dev/null; rm -rf \$T' EXIT; sleep 3
q() { python3 -c 'import sys,urllib.parse; print(urllib.parse.quote(sys.stdin.read(), safe=""))'; }
MU=\$(kubectl -n \$N get secret hope-minio-root -o jsonpath='{.data.MINIO_ROOT_USER}' | base64 -d | q)
MP=\$(kubectl -n \$N get secret hope-minio-root -o jsonpath='{.data.MINIO_ROOT_PASSWORD}' | base64 -d | q)
export MC_CONFIG_DIR=\$T/.mc MC_HOST_lab="https://\$MU:\$MP@127.0.0.1:19001"; unset MU MP
echo "before: \$(\$MC ls --insecure -r lab/hope-models/hf/hub/$M/ 2>/dev/null | wc -l) objects at hope-models/hf/hub/$M/"
for i in 1 2 3; do \$MC mirror --insecure --quiet \$T/$M lab/hope-models/hf/hub/$M >/dev/null 2>/tmp/cf-mirror.err && { echo "mirror pass \$i ok"; break; }; echo "mirror pass \$i failed: \$(tail -1 /tmp/cf-mirror.err | cut -c1-160)"; sleep 5; done
echo "after: \$(\$MC ls --insecure -r lab/hope-models/hf/hub/$M/ | wc -l) objects"
\$MC ls --insecure -r lab/hope-models/hf/hub/$M/ | awk '{print \$(NF-2), \$NF}' | sed 's/^/  /'
echo "model.safetensors size: \$(\$MC stat --insecure --json lab/hope-models/hf/hub/$M/snapshots/8971c5011e4fba5dcfbcac52744587d7da605534/model.safetensors | python3 -c 'import json,sys; print(json.load(sys.stdin)["size"])')"
unset MC_HOST_lab
X
/root/gx.sh 610 1200 < /tmp/cf-srv1.sh | grep -v '^\[exit' | tee /tmp/cf-dst.txt; rm -f /tmp/cf-srv1.sh
echo "systemctl stop cfserve >/dev/null 2>&1; rm -rf /tmp/cfserve; echo cleaned" | /root/gx.sh $GPU 30 | grep -v '^\[exit'
OBJ=$(awk '/^after:/{print $2}' /tmp/cf-dst.txt); DSZ=$(awk '/model.safetensors size:/{print $3}' /tmp/cf-dst.txt)
log "source files $NF size $SZ | bucket objects ${OBJ:-?} size ${DSZ:-?}"
[ "${OBJ:-0}" = "$NF" ] && [ "${DSZ:-0}" = "$SZ" ] && log "CADENCE-PLACED OK" || log "CADENCE-PLACE MISMATCH"

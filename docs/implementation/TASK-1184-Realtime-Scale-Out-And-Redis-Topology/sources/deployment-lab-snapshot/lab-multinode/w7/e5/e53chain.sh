#!/bin/bash
# caveat #53 proof: ~140 sessions x 300 s, STT x1, single writer, one gateway pod, finals logged (no kills)
until grep -qE 'CHAIN-DONE|ERROR' /root/e2-chain3.log; do sleep 60; done; echo "$(date -u +%T) E-2 chain3 ended: $(tail -1 /root/e2-chain3.log)"
echo 'export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; kubectl -n hope-v2 patch hpa hope-api --type merge -p "{\"spec\":{\"minReplicas\":1,\"maxReplicas\":1}}" >/dev/null && echo hpa-1; kubectl -n hope-v2 get deploy hope-stt --no-headers' | /root/gx.sh 610 60
/root/gx.sh 610 300 < /root/e4clean.sh
PROBE=e4-probe-finals.mjs HOLD=30 PROBE_ARGS="--log-finals --stagger-ms 450 --max-resume 600" /root/e4-run.sh e53-finals force 140 300 0 1 30
echo 'export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; kubectl -n hope-v2 patch hpa hope-api --type merge -p "{\"spec\":{\"minReplicas\":1,\"maxReplicas\":3}}" >/dev/null && echo hpa-1-3' | /root/gx.sh 610 60
echo CHAIN-DONE

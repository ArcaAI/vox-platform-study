#!/bin/bash
# E-1 sweep (AC-11): 16/32/64/100/130 streams, vLLM pool x2 GPUs, STT x1 real engine, LM Studio 0
for n in 16 32 64 100 130; do /root/e1-run.sh e1-n$n $n 180 450; sleep 30; done
echo 'export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; kubectl -n hope-v2 patch hpa hope-api --type merge -p "{\"spec\":{\"minReplicas\":1,\"maxReplicas\":3}}" >/dev/null && echo hpa-1-3' | /root/gx.sh 610 60
echo CHAIN-DONE

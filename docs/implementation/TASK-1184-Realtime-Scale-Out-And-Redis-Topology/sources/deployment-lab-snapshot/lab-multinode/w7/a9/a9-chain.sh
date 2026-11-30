#!/bin/bash
# TASK-1184 A9 (+A8b, F-A7-2) acceptance on the lab (orchestrator 2026-11-22): deploy <tag>, then STT x3 first load run
# (N=20, 120 s: HLEN addrs == 3 throughout, P2C spread, HELLO/s ~0, ERR ~0, #79 wire capture), then a 5 min idle SCAN
# window at STT x3 (expect ~0 apart from STT's 600 s pass and the gateway's boot SCAN). Runs on pve-node1.
# usage: a9-chain.sh <tag> [name=a9-first]
set -euo pipefail
TAG=${1:?tag}; NAME=${2:-a9-first}; K='export KUBECONFIG=/etc/rancher/k3s/k3s.yaml'
/root/deploy-build.sh $TAG
echo "$K; kubectl -n hope-v2 patch hpa hope-stt --type merge -p '{\"spec\":{\"minReplicas\":3,\"maxReplicas\":3}}' >/dev/null; kubectl -n hope-v2 scale deploy/hope-stt --replicas=3 >/dev/null; kubectl -n hope-v2 rollout status deploy/hope-stt --timeout=600s | tail -1" | /root/gx.sh 610 660 | grep -v '^\[exit'
sleep 60
N=20 DUR=120 /root/first-load.sh $NAME
SAMPLES=30 IDLE_DIR=/root/e4/$NAME-idle /root/a7-idle.sh 3
echo "A9-CHAIN-DONE"

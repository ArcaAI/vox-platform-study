#!/bin/bash
# TASK-1184 W8 E3 (E-18 node repeat): scrape every hope-api pod's /metrics DIRECTLY every INTERVAL s (default 2) for DUR s.
# Prometheus scrapes hope-api through the Service (one random pod per 15 s scrape), which cannot resolve per-pod gauges in
# a 30 s window. One `kubectl port-forward` per pod (bypasses the default-deny NetworkPolicy, like hope-prom.py); a dead
# forward is restarted each tick (the stopped node's pod comes back under the same name). Keeps only stt_gateway_audio_*,
# stt_gateway_prehandshake_* (W8 E5),
# hope_gateway_sessions_active and process_cpu lines. Output: <out>.tsv.gz, lines "<epoch ms>\t<pod>\t<metric line>".
# SIGTERM (systemctl stop) ends the loop early and still writes the output. Runs on lab-srv-1. usage: gwscrape.sh <out prefix> <duration s> [interval s]
set -u; export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; OUT=$1; DUR=$2; IV=${3:-2}; T=$(mktemp -d); trap 'kill $(jobs -p) 2>/dev/null; rm -rf $T' EXIT; trap 'STOP=1' TERM INT; STOP=0
PODS=$(kubectl -n hope-v2 get pod -l app=hope-api -o jsonpath='{.items[*].metadata.name}'); i=0; declare -A PORT PF
for p in $PODS; do PORT[$p]=$((19200 + i)); i=$((i + 1)); done
echo "$(date -u +%T) pods: $PODS" >&2
fwd() { kubectl -n hope-v2 port-forward pod/$1 ${PORT[$1]}:8868 >/dev/null 2>&1 & PF[$1]=$!; }
for p in $PODS; do fwd $p; done; sleep 2
END=$(( $(date +%s) + DUR )); n=0
while [ $STOP = 0 ] && [ $(date +%s) -lt $END ]; do
  for p in $PODS; do
    kill -0 ${PF[$p]} 2>/dev/null || fwd $p
    ( ts=$(date +%s%3N); curl -s -m $(( IV > 1 ? IV - 1 : 1 )) http://127.0.0.1:${PORT[$p]}/metrics | grep -E '^(stt_gateway_audio_|stt_gateway_prehandshake_|hope_gateway_sessions_active|process_cpu_seconds_total)' | sed "s/^/$ts\t$p\t/" >> $T/$p.tsv ) &
  done
  n=$((n + 1)); sleep $IV
done; sleep $IV; for p in $PODS; do kill ${PF[$p]} 2>/dev/null; done; wait 2>/dev/null
cat $T/*.tsv 2>/dev/null | sort -n | gzip > $OUT.tsv.gz
echo "$(date -u +%T) ticks $n, lines $(zcat $OUT.tsv.gz | wc -l), per pod: $(for p in $PODS; do echo -n "$p=$(cut -f1 $T/$p.tsv 2>/dev/null | sort -u | wc -l) "; done)" >&2

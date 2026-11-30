#!/bin/bash
# TASK-1184 W8: record the setup of one run (owner directive 2026-11-22, results-file section 1), read-only.
# Runs on lab-srv-1 (kubectl). usage: w8-setup.sh  > setup.txt
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; N=hope-v2; K="kubectl -n $N"
echo "## captured $(date -u +%FT%TZ)"
echo "## images (deployment/statefulset container -> image)"
$K get deploy,sts -o jsonpath='{range .items[*]}{.kind}/{.metadata.name} replicas={.spec.replicas} {range .spec.template.spec.containers[*]}{.name}={.image} {end}{"\n"}{end}' | sed -E 's#registry.taphuynh.dev/arca/hope-v2/##g'
echo "## placement (pod -> node)"; $K get pod -o jsonpath='{range .items[*]}{.metadata.name} {.spec.nodeName} {.status.phase}{"\n"}{end}' | awk '$3=="Running"{print $1, $2}' | grep -E "hope-(stt|api|redis|vllm|postgres|lmstudio|silo|text)" | sort
echo "## HPA"; $K get hpa --no-headers 2>/dev/null | awk '{print $1, $(NF-3), $(NF-2), $(NF-1)}'
echo "## STT env (non-secret)"; $K get deploy hope-stt -o jsonpath='{range .spec.template.spec.containers[0].env[*]}{.name}={.value}{"\n"}{end}' | grep -viE "pass|token|secret|key=" 
echo "## STT resources"; $K get deploy hope-stt -o jsonpath='{.spec.template.spec.containers[0].resources}'; echo
echo "## Valkey config"; $K exec hope-redis-0 -c redis -- sh -c 'A="valkey-cli -a $REDIS_PASSWORD --no-auth-warning"; for p in maxmemory maxmemory-policy appendonly appendfsync auto-aof-rewrite-percentage save io-threads latency-monitor-threshold slowlog-log-slower-than slowlog-max-len; do echo "$p=$($A config get $p | tail -1)"; done; $A info server | grep -E "^(valkey_version|redis_version):"'
echo "## Valkey resources"; $K get sts hope-redis -o jsonpath='{.spec.template.spec.containers[0].resources}'; echo
echo "## global settings (SYSTEM tier + any tenant override), stt* and sttStreaming*"
$K exec hope-postgres-0 -c postgres -- psql -U postgres -d hope -XAt -F' ' -c "select key, value, case when \"tenantId\"='00000000-0000-0000-0000-000000000000' then 'SYSTEM' else \"tenantId\"::text end from core.\"GlobalSetting\" where key like 'stt%' order by 1"
echo "## not set => descriptor default (sttStreaming.placementMode=p2c, sttStreaming.ownerRouting=true, see stt-gateway.descriptors.ts)"

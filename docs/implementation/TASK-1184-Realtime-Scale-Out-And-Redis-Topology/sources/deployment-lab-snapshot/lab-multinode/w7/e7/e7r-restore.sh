#!/bin/bash
# e7r restore after the trim-0 abort (13:08:49Z): trim 30 + unpin, functions from e7c-chain.sh
set -euo pipefail
RUNS=${*:-gw stt node}; K='export KUBECONFIG=/etc/rancher/k3s/k3s.yaml'; N=${N:-48}; DUR=${DUR:-180}; HOLD=${HOLD:-240}; TC=${TEXT_C:-2}; PR=${PROBE:-e4-probe-edc.mjs}
log() { echo "$(date -u +%T) $*" | tee -a /root/e18-changes.log; }
kc() { echo "$K; $1" | /root/gx.sh 610 ${2:-120} | grep -v '^\[exit'; }
rc() { kc "kubectl -n hope-v2 exec hope-redis-0 -c redis -- sh -c 'valkey-cli -a \"\$REDIS_PASSWORD\" --no-auth-warning $1'" 40; }
trim() { local T=$1 i v   # as e4-final.sh: write, wait until the gateway SERVES it, restart STT, require STT's applied line
  kc "kubectl -n hope-v2 exec hope-postgres-0 -c postgres -- psql -U postgres -d hope -XAt -c \"update core.\\\"GlobalSetting\\\" set value='$T', \\\"updatedAt\\\"=now() where key='stt.streaming.audioTrimIntervalS' and \\\"tenantId\\\"='00000000-0000-0000-0000-000000000000' returning key, value\"" 60
  for i in $(seq 1 40); do
    v=$(kc "P=\$(kubectl -n hope-v2 get pod -l app=hope-stt -o name | head -1); kubectl -n hope-v2 exec \$P -c stt -- python -c 'import asyncio; from stt.core.effective_config import get_effective_config_client as g; print(\"SERVED\", asyncio.run(g().get()).raw[\"settings\"][\"stt.streaming.audioTrimIntervalS\"][\"value\"])' 2>/dev/null | grep SERVED" 60 | awk '/^SERVED/{print $2}')
    awk -v a="${v:-x}" -v b="$T" 'BEGIN{exit !(a+0==b+0 && a!="x")}' && break; sleep 15; done
  log "trim $T: gateway serves ${v:-?} after $(( (i-1)*15 )) s"
  kc "kubectl -n hope-v2 rollout restart deploy/hope-stt >/dev/null; kubectl -n hope-v2 rollout status deploy/hope-stt --timeout=600s | tail -1; sleep 20; for p in \$(kubectl -n hope-v2 get pod -l app=hope-stt -o go-template=\"{{range .items}}{{if not .metadata.deletionTimestamp}}pod/{{.metadata.name}} {{end}}{{end}}\"); do echo \"\$p applied: \$(kubectl -n hope-v2 logs \$p -c stt | grep stt.control_plane.applied | grep -c audioTrimIntervalS)\"; done" 700 | tee /tmp/e18-trim.txt
  if [ "$T" != 30 ] && grep -q 'applied: 0' /tmp/e18-trim.txt; then log "ERROR STT did not apply audioTrimIntervalS=$T"; exit 1; fi; }
placement() { kc "kubectl -n hope-v2 get pod -l 'app in (hope-api,hope-stt)' -o custom-columns=P:.metadata.name,N:.spec.nodeName,R:.status.containerStatuses[0].ready --no-headers" 30; }
pin() { local app
  for app in hope-api hope-stt; do kc "kubectl -n hope-v2 patch deploy $app --type strategic -p '$(sed "s/APP/$app/" /root/e18/pin.json | tr -d '\n')' >/dev/null && echo $app pinned" 30; done
  kc "kubectl -n hope-v2 patch hpa hope-api --type merge -p '{\"spec\":{\"minReplicas\":2,\"maxReplicas\":2}}' >/dev/null; kubectl -n hope-v2 patch hpa hope-stt --type merge -p '{\"spec\":{\"minReplicas\":2,\"maxReplicas\":2}}' >/dev/null; kubectl -n hope-v2 scale deploy/hope-api --replicas=2 >/dev/null; kubectl -n hope-v2 scale deploy/hope-stt --replicas=2 >/dev/null; kubectl -n hope-v2 rollout status deploy/hope-api --timeout=600s | tail -1; kubectl -n hope-v2 rollout status deploy/hope-stt --timeout=600s | tail -1" 660
  log "pinned hope-api x2 + hope-stt x2 to lab-cpu-2/lab-cpu-4 (w7/e18/pin.json); hpa hope-api 2/2, hope-stt 2/2"; placement | tee -a /root/e18-changes.log; }
unpin() { local app
  for app in hope-api hope-stt; do kc "kubectl -n hope-v2 patch deploy $app --type json -p '$(tr -d '\n' < /root/e18/unpin.json)' >/dev/null && echo $app unpinned" 30; done
  kc "kubectl -n hope-v2 patch hpa hope-api --type merge -p '{\"spec\":{\"minReplicas\":1,\"maxReplicas\":1}}' >/dev/null; kubectl -n hope-v2 rollout status deploy/hope-api --timeout=600s | tail -1; kubectl -n hope-v2 rollout status deploy/hope-stt --timeout=600s | tail -1" 660
  log "unpinned hope-api/hope-stt (w7/e18/unpin.json); hpa hope-api 1/1 (hope-stt stays 2/2, as before E-18)"; placement | tee -a /root/e18-changes.log; }
lms() { kc "kubectl -n hope-v2 scale deploy/hope-lmstudio --replicas=$1 >/dev/null; kubectl -n hope-v2 rollout status deploy/hope-lmstudio --timeout=900s | tail -1" 960; log "hope-lmstudio replicas=$1"; }
log "e7r abort restore start"; trim 30; unpin; log "e7r abort restore done"

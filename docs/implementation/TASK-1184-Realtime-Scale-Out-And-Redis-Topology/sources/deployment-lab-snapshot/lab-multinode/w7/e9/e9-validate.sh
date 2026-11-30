#!/bin/bash
# TASK-1184 E-9 validation of the memory-trigger fix (orchestrator 2026-11-24, deployment worktree task-1184-w8c:
# components/realtime-autoscaling/gateway patches hope-api's memory request to 1Gi, limit 2Gi). Runs on pve-node1 AFTER
# e9-chain.sh (which restored the CPU HPA hope-api 1/1).
#   hope-api request memory 1Gi (rollout), 2 replicas, the SHIPPED ScaledObject (memory trigger 80 % on, e9-keda-shipped.yaml),
#   observed idle for OBS_S (default 600) s: spec replicas, HPA current/desired and the memory Utilization the HPA reports.
#   Pass = spec stays 2 for the whole window.
# Then restores Profile S: ScaledObject deleted, request back to 512Mi, saved CPU HPA 1/1, PDB minAvailable 0 under lab-w7.
set -euo pipefail
OBS_S=${OBS_S:-600}; K='export KUBECONFIG=/etc/rancher/k3s/k3s.yaml'; DIR=/root/e4/e9; mkdir -p $DIR
log() { echo "$(date -u +%T) $*" | tee -a /root/e9-changes.log; }
kc() { echo "$K; $1" | /root/gx.sh 610 ${2:-120} | grep -v '^\[exit' || true; }
log "E-9 validate: OBS_S=$OBS_S"
kc "kubectl -n hope-v2 delete hpa hope-api --ignore-not-found; kubectl -n hope-v2 set resources deploy/hope-api -c api --requests=memory=1Gi; kubectl -n hope-v2 scale deploy/hope-api --replicas=2; kubectl -n hope-v2 rollout status deploy/hope-api --timeout=600s | tail -1; kubectl -n hope-v2 get deploy hope-api -o jsonpath='{.spec.replicas} {.spec.template.spec.containers[0].resources}'" 700 | tee -a /root/e9-changes.log
sleep 60
kc "kubectl apply --server-side -f /root/e9-keda-shipped.yaml 2>&1 | grep -v -i -E 'conflict|manager|field|resolve|flag|manifest|value|configuration|kubernetes.io|^\*|^-|^$|Please|See '" 30 | tee -a /root/e9-changes.log
for i in $(seq 1 40); do r=$(kc "kubectl -n hope-v2 get scaledobject hope-api -o jsonpath='{.status.conditions[?(@.type==\"Ready\")].status}'" 20); [ "$r" = True ] && break; sleep 5; done
T0=$(date +%s); log "validate: ScaledObject Ready=$r, observing"
: > $DIR/validate.txt; maxspec=0
while [ $(( $(date +%s) - T0 )) -lt $OBS_S ]; do
  l=$(kc "kubectl -n hope-v2 get deploy hope-api -o jsonpath='{.spec.replicas}'; echo -n ' '; kubectl -n hope-v2 get hpa keda-hpa-hope-api -o json | jq -c '[.status.currentReplicas, .status.desiredReplicas, [.status.currentMetrics[]? | (.external.metric.name // .resource.name) + \"=\" + ((.external.current.averageValue // .external.current.value // (.resource.current.averageUtilization|tostring)) // \"?\")]]'; kubectl -n hope-v2 get --raw /apis/metrics.k8s.io/v1beta1/namespaces/hope-v2/pods | jq -r '[.items[] | select(.metadata.name|startswith(\"hope-api-\")) | .metadata.name[-5:] + \"=\" + (.containers[] | select(.name==\"api\") | .usage.memory)] | join(\" \")'" 30 | tr '\n' ' ')
  echo "+$(( $(date +%s) - T0 )) $l" | tee -a $DIR/validate.txt; s=${l%% *}; [ "${s:-0}" -gt $maxspec ] 2>/dev/null && maxspec=$s
  sleep 15
done
kc "kubectl -n hope-v2 describe hpa keda-hpa-hope-api | sed -n '/Events/,\$p'" 30 >> $DIR/validate.txt
log "validate end: max spec replicas $maxspec over $OBS_S s ($( [ $maxspec -le 2 ] && echo PASS || echo FAIL ))"
kc "kubectl -n hope-v2 delete scaledobject hope-api --wait=true; sleep 10; kubectl -n hope-v2 set resources deploy/hope-api -c api --requests=memory=512Mi; kubectl apply -f /root/e9-hpa-hope-api.saved.json 2>&1 | tail -1; kubectl -n hope-v2 rollout status deploy/hope-api --timeout=600s | tail -1; kubectl -n hope-v2 patch pdb hope-api --type merge --field-manager=lab-w7 -p '{\"spec\":{\"minAvailable\":0}}'; kubectl -n hope-v2 get hpa hope-api; kubectl -n hope-v2 get pdb hope-api; kubectl -n hope-v2 get deploy hope-api -o jsonpath='{.spec.replicas} {.spec.template.spec.containers[0].resources}'" 700 | tee -a /root/e9-changes.log
log "E9-VALIDATE-DONE"

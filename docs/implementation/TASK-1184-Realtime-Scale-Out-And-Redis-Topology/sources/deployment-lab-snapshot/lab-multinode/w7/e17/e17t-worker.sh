#!/bin/bash
# TASK-1184 E-17 T lab-only Deployment hope-stt-batch-temporal (orchestrator decision 1; to be lifted into deployment w8c).
# Derived from the LIVE hope-stt-worker (stt-worker image sha-b8eb99e5, which carries W5) with ONLY these changes:
#   name/labels app=hope-stt-batch-temporal; command python -m stt.temporal_batch_worker; NO GPU (runtimeClassName and
#   nvidia.com/gpu removed: the batch activity runs on the vLLM engine over REST, OD-W7-49); CPU/memory 1/2Gi req, 4/6Gi limit;
#   Dramatiq 9191 probes removed (the Temporal worker serves no 9191); nodeAffinity lab-cpu-1..4; env TEMPORAL_ADDRESS,
#   TEMPORAL_NAMESPACE, STT_BATCH_TEMPORAL_POOL=default, VAULT_ADDR, STT_VAULT_ROLE_ID/SECRET_ID from Secret hope-stt-vault-approle
#   (OD-W7-50). IMAGE: the worker container runs the hope-stt image (stt-ml-runtime sha-fa0419f1), not stt-worker sha-b8eb99e5:
#   T0 on b8eb99e5 failed ResolvedAsrSpec validation against the fa0419f1 gateway (version skew; E-17 §T). Usage (lab-srv-1): e17t-worker.sh <replicas> | e17t-worker.sh delete
set -euo pipefail; export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; NS=hope-v2
[ "${1:-}" = delete ] && { kubectl -n $NS delete deploy hope-stt-batch-temporal --ignore-not-found --wait=true; exit 0; }
R=${1:-2}; TA=hope-temporal:7233; TN=default  # the harness reads the same values from ConfigMap hope-harness-config (valueFrom)
IMG=$(kubectl -n $NS get deploy hope-stt -o jsonpath='{.spec.template.spec.containers[?(@.name=="stt")].image}')
kubectl -n $NS get deploy hope-stt-worker -o json | jq --arg img "$IMG" --arg r "$R" --arg ta "$TA" --arg tn "$TN" '
  del(.metadata.uid,.metadata.resourceVersion,.metadata.creationTimestamp,.metadata.managedFields,.metadata.generation,.metadata.annotations,.status)
  | .metadata.name="hope-stt-batch-temporal" | .metadata.labels.app="hope-stt-batch-temporal" | .metadata.labels["lab.hope/delta"]="e17-t"
  | .spec.replicas=($r|tonumber) | .spec.selector.matchLabels.app="hope-stt-batch-temporal" | .spec.template.metadata.labels.app="hope-stt-batch-temporal"
  | del(.spec.template.spec.runtimeClassName)
  | .spec.template.spec.affinity={nodeAffinity:{requiredDuringSchedulingIgnoredDuringExecution:{nodeSelectorTerms:[{matchExpressions:[{key:"kubernetes.io/hostname",operator:"In",values:["lab-cpu-1","lab-cpu-2","lab-cpu-3","lab-cpu-4"]}]}]}},podAntiAffinity:{preferredDuringSchedulingIgnoredDuringExecution:[{weight:100,podAffinityTerm:{labelSelector:{matchLabels:{app:"hope-stt-batch-temporal"}},topologyKey:"kubernetes.io/hostname"}}]}}
  | .spec.template.spec.containers |= map(if .name=="worker" then
      .image=$img |
      .command=["python","-m","stt.temporal_batch_worker"] | del(.args,.readinessProbe,.livenessProbe,.startupProbe)
      | .resources={requests:{cpu:"1",memory:"2Gi"},limits:{cpu:"4",memory:"6Gi"}}
      | .env=([.env[] | select(.name|test("^(TEMPORAL_ADDRESS|TEMPORAL_NAMESPACE|STT_BATCH_TEMPORAL_POOL|VAULT_ADDR|STT_VAULT_ROLE_ID|STT_VAULT_SECRET_ID|NVIDIA_DRIVER_CAPABILITIES)$")|not)]
          + [{name:"TEMPORAL_ADDRESS",value:$ta},{name:"TEMPORAL_NAMESPACE",value:$tn},{name:"STT_BATCH_TEMPORAL_POOL",value:"default"},{name:"VAULT_ADDR",value:"http://hope-vault:8200"},
             {name:"STT_VAULT_ROLE_ID",valueFrom:{secretKeyRef:{name:"hope-stt-vault-approle",key:"STT_VAULT_ROLE_ID"}}},
             {name:"STT_VAULT_SECRET_ID",valueFrom:{secretKeyRef:{name:"hope-stt-vault-approle",key:"STT_VAULT_SECRET_ID"}}}])
    else . end)' > /root/e17t-worker.json
jq -c '{name:.metadata.name,replicas:.spec.replicas,cmd:(.spec.template.spec.containers[] | select(.name=="worker") | .command), rc:.spec.template.spec.runtimeClassName, gpu:[.spec.template.spec.containers[].resources.limits["nvidia.com/gpu"]]}' /root/e17t-worker.json
kubectl apply -f /root/e17t-worker.json && kubectl -n $NS rollout status deploy/hope-stt-batch-temporal --timeout=900s | tail -1

#!/bin/bash
# TASK-1184 E-15 (lab-srv-1): lab-only Longhorn test objects. User's own word in the L-LAB session 2026-11-28: "Yes, run E-15".
# up            : namespace e15 + StorageClasses e15-lh-2r (copy of longhorn-replicated + nodeSelector e15) and e15-lh-1r-strict
#                 (1 replica, strict-local, nodeSelector e15). Refuses to run if any Longhorn node already has tags.
# tags <n...>   : Longhorn node tag "e15" on exactly the named lab-cpu nodes (others get no tag)
# down          : delete namespace e15 (pods, PVCs), wait for the e15 PVs and Longhorn volumes to go, delete the SCs, clear tags
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; LN=longhorn-system; IMG=docker.io/valkey/valkey:9.1.3@sha256:3add1a336a920ea54770a001ab6feb3da5fceea96a40373a3a2cd469b815f0b7
case "$1" in
up)
  t=$(kubectl -n $LN get nodes.longhorn.io -o jsonpath='{range .items[*]}{.metadata.name}={.spec.tags}{" "}{end}'); echo "tags before: $t"
  echo "$t" | grep -q '\["' && { echo "ERROR: a Longhorn node already has tags; not touching them"; exit 1; }
  kubectl apply -f - <<Y
apiVersion: v1
kind: Namespace
metadata: {name: e15, labels: {purpose: task-1184-e15}}
---
apiVersion: storage.k8s.io/v1
kind: StorageClass
metadata: {name: e15-lh-2r, labels: {purpose: task-1184-e15}}
provisioner: driver.longhorn.io
parameters: {dataEngine: v1, dataLocality: best-effort, fsType: ext4, numberOfReplicas: "2", staleReplicaTimeout: "30", nodeSelector: e15}
reclaimPolicy: Delete
volumeBindingMode: WaitForFirstConsumer
allowVolumeExpansion: false
---
apiVersion: storage.k8s.io/v1
kind: StorageClass
metadata: {name: e15-lh-1r-strict, labels: {purpose: task-1184-e15}}
provisioner: driver.longhorn.io
parameters: {dataEngine: v1, dataLocality: strict-local, fsType: ext4, numberOfReplicas: "1", staleReplicaTimeout: "30", nodeSelector: e15}
reclaimPolicy: Delete
volumeBindingMode: WaitForFirstConsumer
allowVolumeExpansion: false
Y
  ;;
tags)
  shift; for n in lab-cpu-1 lab-cpu-2 lab-cpu-3 lab-cpu-4; do v='[]'; for w in "$@"; do [ "$w" = "$n" ] && v='["e15"]'; done
    kubectl -n $LN patch nodes.longhorn.io $n --type merge -p "{\"spec\":{\"tags\":$v}}" >/dev/null; done
  kubectl -n $LN get nodes.longhorn.io -o jsonpath='{range .items[*]}{.metadata.name}={.spec.tags}{" "}{end}'; echo ;;
down)
  kubectl delete ns e15 --ignore-not-found --wait=true --timeout=600s
  for i in $(seq 1 60); do pv=$(kubectl get pv --no-headers 2>/dev/null | grep -c ' e15/'); lv=$(kubectl -n $LN get volumes.longhorn.io --no-headers 2>/dev/null | wc -l); [ $pv = 0 ] && [ $lv = 0 ] && break; sleep 5; done
  echo "left: e15 PVs $pv, Longhorn volumes $lv"
  kubectl delete sc e15-lh-2r e15-lh-1r-strict --ignore-not-found
  bash $0 tags ;;
esac

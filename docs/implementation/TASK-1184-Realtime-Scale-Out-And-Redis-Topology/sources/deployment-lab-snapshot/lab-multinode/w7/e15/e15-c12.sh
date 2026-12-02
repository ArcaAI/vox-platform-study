#!/bin/bash
# TASK-1184 E-15 C1/C2 (lab-srv-1): one 4 GiB PVC per class + one idle valkey-server pod on lab-cpu-1 (dir /d/vk; fio uses /d/fio).
# up | down | path <k> (host path of the volume on lab-cpu-1) | place (PV + Longhorn replica nodes) ; k = local | r2 | r1
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; IMG=docker.io/valkey/valkey:9.1.3@sha256:3add1a336a920ea54770a001ab6feb3da5fceea96a40373a3a2cd469b815f0b7
sc() { case $1 in local) echo local-strict;; r2) echo e15-lh-2r;; r1) echo e15-lh-1r-strict;; esac; }
case "$1" in
up)
  for k in local r2 r1; do kubectl apply -f - <<Y
apiVersion: v1
kind: PersistentVolumeClaim
metadata: {name: e15-$k, namespace: e15}
spec: {accessModes: [ReadWriteOnce], storageClassName: $(sc $k), resources: {requests: {storage: 4Gi}}}
---
apiVersion: v1
kind: Pod
metadata: {name: e15-vk-$k, namespace: e15, labels: {app: e15-vk}}
spec:
  nodeSelector: {kubernetes.io/hostname: lab-cpu-1}
  terminationGracePeriodSeconds: 5
  containers:
  - name: vk
    image: $IMG
    imagePullPolicy: IfNotPresent
    command: [sh, -c, "mkdir -p /d/vk /d/fio && exec valkey-server --dir /d/vk --appendonly yes --appendfsync everysec --save '' --bind 127.0.0.1 --protected-mode no --port 6379"]
    resources: {requests: {cpu: 500m, memory: 256Mi}, limits: {memory: 1Gi}}
    volumeMounts: [{name: d, mountPath: /d}]
  volumes: [{name: d, persistentVolumeClaim: {claimName: e15-$k}}]
Y
  done
  kubectl -n e15 wait --for=condition=Ready pod -l app=e15-vk --timeout=600s ;;
path)
  uid=$(kubectl -n e15 get pod e15-vk-$2 -o jsonpath='{.metadata.uid}'); pv=$(kubectl -n e15 get pvc e15-$2 -o jsonpath='{.spec.volumeName}')
  hp=$(kubectl get pv $pv -o jsonpath='{.spec.hostPath.path}{.spec.local.path}')
  if [ -n "$hp" ]; then echo $hp; else echo /var/lib/kubelet/pods/$uid/volumes/kubernetes.io~csi/$pv/mount; fi ;;
place)
  for k in local r2 r1; do pv=$(kubectl -n e15 get pvc e15-$k -o jsonpath='{.spec.volumeName}')
    echo "$k pv=$pv node=$(kubectl -n e15 get pod e15-vk-$k -o jsonpath='{.spec.nodeName}') replicas=$(kubectl -n longhorn-system get replicas.longhorn.io -l longhornvolume=$pv -o jsonpath='{range .items[*]}{.spec.nodeID}:{.status.currentState} {end}' 2>/dev/null)"; done ;;
down)
  kubectl -n e15 delete pod -l app=e15-vk --wait=true --timeout=300s; kubectl -n e15 delete pvc e15-local e15-r2 e15-r1 --wait=true --timeout=300s
  for i in $(seq 1 60); do n=$(kubectl -n longhorn-system get volumes.longhorn.io --no-headers 2>/dev/null | wc -l); p=$(kubectl get pv --no-headers 2>/dev/null | grep -c ' e15/'); [ $n = 0 ] && [ $p = 0 ] && break; sleep 5; done
  echo "left: Longhorn volumes $n, e15 PVs $p" ;;
esac

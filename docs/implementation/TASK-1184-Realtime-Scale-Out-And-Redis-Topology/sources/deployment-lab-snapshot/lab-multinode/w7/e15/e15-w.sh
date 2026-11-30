#!/bin/bash
# TASK-1184 E-15 C3/C4 (lab-srv-1): fsync writer on a 2 GiB e15-lh-2r volume. Workload app=e15w, 1 replica, required node affinity
# lab-cpu-1/3/4 with lab-cpu-1 preferred. Each line "seq,epoch,pod" is appended with dd oflag=dsync; "ack <seq> <epoch>" is printed
# only after dd returned 0, so an ack means the line was durable on the volume. A restarted pod continues after the file's last seq.
# up deploy|sts | file (prints /d/w.log from the live pod) | down
# E-15 r2 (2026-11-29): env TOL=<s> adds tolerations node.kubernetes.io/unreachable + not-ready (NoExecute, tolerationSeconds TOL) to
# the TEST pod only (F-E15-1 re-test); env NODES=a,b,c replaces the required node list (default lab-cpu-1,lab-cpu-3,lab-cpu-4).
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; IMG=docker.io/valkey/valkey:9.1.3@sha256:3add1a336a920ea54770a001ab6feb3da5fceea96a40373a3a2cd469b815f0b7
W='f=/d/w.log; touch $f; i=$(tail -n 1 $f | cut -d, -f1); case "$i" in ""|*[!0-9]*) i=0;; esac; echo "start $(hostname) last=$i $(date +%s.%N)"; while :; do n=$((i+1)); t=$(date +%s.%N); if printf "%s,%s,%s\n" $n $t $(hostname) | dd of=$f oflag=dsync,append conv=notrunc status=none 2>/tmp/e; then i=$n; echo "ack $n $t"; else echo "ioerr $n $t $(head -c 200 /tmp/e | tr "\n" " ")"; sleep 1; fi; sleep 0.1; done'
case "$1" in
up)
  kind=Deployment; extra="strategy: {type: Recreate}"; [ "$2" = sts ] && { kind=StatefulSet; extra="serviceName: e15w"; }
  NL=$(echo "${NODES:-lab-cpu-1,lab-cpu-3,lab-cpu-4}" | sed 's/,/, /g'); TL=""
  [ -n "${TOL:-}" ] && TL="tolerations: [{key: node.kubernetes.io/unreachable, operator: Exists, effect: NoExecute, tolerationSeconds: $TOL}, {key: node.kubernetes.io/not-ready, operator: Exists, effect: NoExecute, tolerationSeconds: $TOL}]"
  kubectl apply -f - <<Y
apiVersion: v1
kind: PersistentVolumeClaim
metadata: {name: e15-w, namespace: e15}
spec: {accessModes: [ReadWriteOnce], storageClassName: e15-lh-2r, resources: {requests: {storage: 2Gi}}}
---
apiVersion: apps/v1
kind: $kind
metadata: {name: e15w, namespace: e15}
spec:
  replicas: 1
  $extra
  selector: {matchLabels: {app: e15w}}
  template:
    metadata: {labels: {app: e15w}}
    spec:
      terminationGracePeriodSeconds: 5
      $TL
      affinity:
        nodeAffinity:
          requiredDuringSchedulingIgnoredDuringExecution:
            nodeSelectorTerms: [{matchExpressions: [{key: kubernetes.io/hostname, operator: In, values: [$NL]}]}]
          preferredDuringSchedulingIgnoredDuringExecution:
          - {weight: 100, preference: {matchExpressions: [{key: kubernetes.io/hostname, operator: In, values: [lab-cpu-1]}]}}
      containers:
      - name: w
        image: $IMG
        imagePullPolicy: IfNotPresent
        command: [sh, -c, '$W']
        resources: {requests: {cpu: 100m, memory: 64Mi}, limits: {memory: 256Mi}}
        volumeMounts: [{name: d, mountPath: /d}]
      volumes: [{name: d, persistentVolumeClaim: {claimName: e15-w}}]
Y
  kubectl -n e15 wait --for=condition=Ready pod -l app=e15w --timeout=600s ;;
file)
  p=$(kubectl -n e15 get pod -l app=e15w --field-selector=status.phase=Running -o jsonpath='{.items[0].metadata.name}'); kubectl -n e15 exec $p -- cat /d/w.log </dev/null ;;
pv) kubectl -n e15 get pvc e15-w -o jsonpath='{.spec.volumeName}' ;;
down)
  kubectl -n e15 delete deploy,sts e15w --ignore-not-found --wait=true --timeout=300s; kubectl -n e15 delete pod -l app=e15w --ignore-not-found --wait=true --timeout=120s
  kubectl -n e15 delete pvc e15-w --ignore-not-found --wait=true --timeout=300s
  for i in $(seq 1 60); do n=$(kubectl -n longhorn-system get volumes.longhorn.io --no-headers 2>/dev/null | wc -l); [ $n = 0 ] && break; sleep 5; done; echo "left: Longhorn volumes $n" ;;
esac

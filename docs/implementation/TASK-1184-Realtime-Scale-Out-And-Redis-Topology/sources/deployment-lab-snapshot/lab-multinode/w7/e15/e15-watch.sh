#!/bin/bash
# TASK-1184 E-15 C3/C4 (lab-srv-1): about one sample per second until <dir>/STOP exists. usage: e15-watch.sh <dir> <node[,node]> <pv>  (r2: several nodes, comma-separated)
# epoch | node Ready + taints | e15w pods (name uid8 node phase deleting) | VolumeAttachments of the PV | Longhorn volume
# state/robustness/node | engine replicaModeMap + rebuildStatus | replicas node:state
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; D=$1; N=$2; PV=$3; LN=longhorn-system; mkdir -p $D
while [ ! -e $D/STOP ]; do t=$(date +%s.%N | cut -c1-14)
  { for n in ${N//,/ }; do echo -n "$n:$(kubectl get node $n -o jsonpath='{.status.conditions[?(@.type=="Ready")].status} taints={.spec.taints[*].key}' 2>&1 | tr '\n' ' ') "; done > $D/.n; } &
  { kubectl -n e15 get pod -l app=e15w -o jsonpath='{range .items[*]}{.metadata.name}/{.metadata.uid}/{.spec.nodeName}/{.status.phase}/{.metadata.deletionTimestamp}/{.status.containerStatuses[0].ready}{" "}{end}' 2>&1 | sed -E 's#/([0-9a-f]{8})[0-9a-f-]{28}/#/\1/#g' > $D/.p; } &
  { kubectl get volumeattachments -o jsonpath="{range .items[?(@.spec.source.persistentVolumeName==\"$PV\")]}{.spec.nodeName}:{.status.attached}:{.metadata.deletionTimestamp}{' '}{end}" 2>&1 > $D/.v; } &
  { kubectl -n $LN get volumes.longhorn.io $PV -o jsonpath='{.status.state}/{.status.robustness}/{.status.currentNodeID}' 2>&1 > $D/.l; } &
  { kubectl -n $LN get engines.longhorn.io -l longhornvolume=$PV -o jsonpath='{range .items[*]}{.status.replicaModeMap} rebuild={.status.rebuildStatus}{end}' 2>&1 | tr -d '\n' > $D/.e; } &
  { kubectl -n $LN get replicas.longhorn.io -l longhornvolume=$PV -o jsonpath='{range .items[*]}{.spec.nodeID}:{.status.currentState}{" "}{end}' 2>&1 > $D/.r; } &
  wait; echo "$t node=$(cat $D/.n) | pods=$(cat $D/.p) | va=$(cat $D/.v) | lh=$(cat $D/.l) | eng=$(cat $D/.e) | rep=$(cat $D/.r)" >> $D/watch.log
  sleep 0.5; done

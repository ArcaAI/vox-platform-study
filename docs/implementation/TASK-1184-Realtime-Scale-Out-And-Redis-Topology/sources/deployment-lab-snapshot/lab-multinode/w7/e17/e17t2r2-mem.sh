#!/bin/bash
# TASK-1184 E-17 T2-R2 sampler (lab-srv-1), every ~1 s until killed: hope-api cgroup memory (current, peak, anon, file),
# container restarts / last state, and the upload spool dir (/tmp/hope-batch-uploads: file count, KiB). One line per sample in $1/mem.txt.
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; NS=hope-v2; O=$1; mkdir -p $O
while true; do P=$(kubectl -n $NS get pod -l app=hope-api -o name | head -1)
  R=$(kubectl -n $NS get $P -o jsonpath='{.status.containerStatuses[0].restartCount}/{.status.containerStatuses[0].lastState.terminated.reason}')
  M=$(kubectl -n $NS exec $P -c api -- sh -c 'c=$(cat /sys/fs/cgroup/memory.current); p=$(cat /sys/fs/cgroup/memory.peak); a=$(grep "^anon " /sys/fs/cgroup/memory.stat | cut -d" " -f2); f=$(grep "^file " /sys/fs/cgroup/memory.stat | cut -d" " -f2); n=$(ls /tmp/hope-batch-uploads 2>/dev/null | wc -l); k=$(du -sk /tmp/hope-batch-uploads 2>/dev/null | cut -f1); echo "current=$c peak=$p anon=$a file=$f spool_n=$n spool_kib=${k:-0}"' 2>&1 | tr '\n' ' ')
  echo "$(date +%s.%N | cut -c1-14) ${P#pod/} restarts=$R $M" >> $O/mem.txt; sleep 1; done

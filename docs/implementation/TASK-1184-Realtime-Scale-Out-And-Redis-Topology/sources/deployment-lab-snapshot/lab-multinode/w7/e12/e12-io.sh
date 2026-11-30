#!/bin/bash
# TASK-1184 E-12, on a lab worker VM (via gx.sh): cgroup v2 io.max throttle on ONE container's cgroup for the block device that
# holds its volume (/data = vdb on lab-cpu-*). Runtime only: kubelet does not manage io.max; "clear" writes max back.
# usage: e12-io.sh set <container-id> <maj:min> "<wiops=N wbps=N riops=N rbps=N>" | clear <container-id> <maj:min> | show <container-id>
A=$1; C=$2; D=${3:-}; LIM=${4:-}
G=$(find /sys/fs/cgroup/kubepods.slice -maxdepth 4 -type d -name "cri-containerd-$C.scope" | head -1)
[ -n "$G" ] || { echo "ERROR no cgroup for $C"; exit 2; }
case $A in
  set)   echo "$D $LIM" > $G/io.max ;;
  clear) echo "$D rbps=max wbps=max riops=max wiops=max" > $G/io.max ;;
esac
echo "io.max[$G]: $(cat $G/io.max | tr '\n' ' ')| io.stat: $(grep "^$D\|^${D:-x}" $G/io.stat 2>/dev/null | head -1)"

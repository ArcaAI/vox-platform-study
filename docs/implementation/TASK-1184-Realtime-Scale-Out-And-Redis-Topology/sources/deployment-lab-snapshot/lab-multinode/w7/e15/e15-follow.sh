#!/bin/bash
# TASK-1184 E-15 C3/C4 (lab-srv-1): one kubectl logs -f --timestamps per e15w pod UID (a StatefulSet pod keeps its name), into
# <dir>/logs/<uid>.log, until <dir>/STOP exists. Pods on a powered-off node lose their in-flight lines, so acks are only what reached here.
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; D=$1; mkdir -p $D/logs
while [ ! -e $D/STOP ]; do
  kubectl -n e15 get pod -l app=e15w -o jsonpath='{range .items[*]}{.metadata.name} {.metadata.uid} {.status.containerStatuses[0].state.running.startedAt}{"\n"}{end}' 2>/dev/null |
  while read n u s; do [ -z "$s" ] && continue; [ -e $D/logs/$u.log ] && continue
    echo "$(date +%s.%N | cut -c1-14) follow $n $u started=$s" >> $D/follow.log
    ( kubectl -n e15 logs -f --timestamps --pod-running-timeout=60s $n > $D/logs/$u.log 2>&1 ) & done
  sleep 1; done
pkill -f "kubectl -n e15 logs -f" ; true

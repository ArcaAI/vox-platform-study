#!/bin/bash
# TASK-1184 E-12 watcher, lab-srv-1: every 2 s, the API server's /readyz and one etcd write (create + delete a ConfigMap in
# namespace default, name e12-w-<epoch>), timed; prints "<t> RZ <code> <ms>" and "<t> WR <rc> <ms>". Also leader per 10 s.
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; O=$1; S=$2; end=$(( $(date +%s) + S )); i=0
while [ $(date +%s) -lt $end ]; do t=$(date +%s.%N | cut -c1-14)
  a=$(date +%s%N); c=$(timeout 15 kubectl get --raw /readyz 2>/dev/null | head -1); b=$(date +%s%N); echo "$t RZ ${c:-ERR} $(( (b-a)/1000000 ))" >> $O
  n=e12-w-$(date +%s%N); a=$(date +%s%N); timeout 15 kubectl -n default create configmap $n --from-literal=k=v >/dev/null 2>&1; rc=$?; timeout 15 kubectl -n default delete configmap $n --wait=false >/dev/null 2>&1; b=$(date +%s%N); echo "$t WR $rc $(( (b-a)/1000000 ))" >> $O
  [ $((i % 5)) = 0 ] && echo "$t LD $(timeout 10 kubectl get --raw '/api/v1/namespaces/monitoring/services/monitoring-kube-prometheus-prometheus:9090/proxy/api/v1/query?query=etcd_server_is_leader' 2>/dev/null | jq -r '[.data.result[]|select(.value[1]=="1")|.metric.instance]|join(",")')" >> $O
  i=$((i+1)); sleep 2; done

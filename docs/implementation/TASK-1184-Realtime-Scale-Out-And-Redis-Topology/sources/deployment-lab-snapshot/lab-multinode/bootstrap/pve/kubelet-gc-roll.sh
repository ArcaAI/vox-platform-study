#!/bin/bash
set -euo pipefail
declare -A N=([620]=lab-cpu-1 [621]=lab-cpu-2 [622]=lab-cpu-3 [623]=lab-cpu-4)
for id in 620 621 622 623; do
  echo 'grep -q image-gc-high-threshold /etc/rancher/k3s/config.yaml || echo "kubelet-arg: [\"image-gc-high-threshold=60\", \"image-gc-low-threshold=50\"]" >> /etc/rancher/k3s/config.yaml; systemctl restart k3s-agent; sleep 5; systemctl is-active k3s-agent; ps -o args= -C k3s-agent >/dev/null; grep kubelet-arg /etc/rancher/k3s/config.yaml' | /root/gx.sh $id 120 2>/dev/null | tr '\n' ' '
  for i in $(seq 1 60); do s=$(echo "k3s kubectl get node ${N[$id]} -o jsonpath='{.status.conditions[?(@.type==\"Ready\")].status}'" | /root/gx.sh 611 20 2>/dev/null); [ "$s" = True ] && break; sleep 3; done
  echo "-> ${N[$id]} Ready=$s"
done
echo "k3s kubectl get nodes -o custom-columns=N:.metadata.name,DISK:.status.conditions[?\(@.type==\\\"DiskPressure\\\"\)].status --no-headers" | /root/gx.sh 611 20 2>/dev/null

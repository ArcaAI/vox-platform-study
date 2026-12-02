#!/bin/bash
# Install bootstrap/guest/registries.yaml (read from stdin) on every lab node and restart k3s one
# node at a time (agents first, servers last), waiting for Ready before the next. Runs on pve-node1.
set -euo pipefail
Y=$(base64 -w0)
declare -A N=([620]=lab-cpu-1 [621]=lab-cpu-2 [622]=lab-cpu-3 [623]=lab-cpu-4 [612]=lab-srv-3 [611]=lab-srv-2 [610]=lab-srv-1)
for id in 620 621 622 623 612 611 610; do
  svc=k3s-agent; [ "$id" -lt 620 ] && svc=k3s
  echo "umask 022; echo $Y | base64 -d > /etc/rancher/k3s/registries.yaml; systemctl restart $svc; sleep 5; systemctl is-active $svc" | /root/gx.sh $id 120 2>/dev/null | tr '\n' ' '
  w=611; [ "$id" = 611 ] && w=612
  for i in $(seq 1 60); do s=$(echo "k3s kubectl get node ${N[$id]} -o jsonpath='{.status.conditions[?(@.type==\"Ready\")].status}'" | /root/gx.sh $w 20 2>/dev/null); [ "$s" = True ] && break; sleep 3; done
  h=$(echo "grep -c 10.10.1.80:5000 /var/lib/rancher/k3s/agent/etc/containerd/certs.d/registry.taphuynh.dev/hosts.toml" | /root/gx.sh $id 20 2>/dev/null)
  echo "-> ${N[$id]} Ready=$s mirror-in-hosts.toml=$h"
done

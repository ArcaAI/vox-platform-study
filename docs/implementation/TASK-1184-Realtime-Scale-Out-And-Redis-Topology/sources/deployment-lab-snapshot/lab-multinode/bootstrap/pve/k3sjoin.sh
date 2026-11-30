#!/bin/bash
# Step 4 (pve-node1): join a server or agent through the VIP. Examples (run in this order):
#   k3sjoin.sh 611 server 62 lab.hope/role=server
#   k3sjoin.sh 612 server 63 lab.hope/role=server
#   k3sjoin.sh 620 agent 71 lab.hope/role=cpu node.longhorn.io/create-default-disk=true
#   k3sjoin.sh 621 agent 72 lab.hope/role=cpu node.longhorn.io/create-default-disk=true
#   k3sjoin.sh 624 agent 75 lab.hope/role=gpu      (GPU agents: tainted nvidia.com/gpu=present:NoSchedule)
# k3sjoin <vmid> <server|agent> <octet> [label...] : join through the VIP with the token read from lab-srv-1
id=$1; role=$2; oct=$3; shift 3
TOKEN=$(echo 'cat /etc/rancher/k3s/lab-token' | /root/gx.sh 610 30 2>/dev/null | tr -d '\n')
[ ${#TOKEN} -ge 32 ] || { echo "no token"; exit 1; }
labels=""; for l in "$@"; do labels="$labels\"$l\", "; done
if [ "$role" = server ]; then
EXTRA='tls-san: [10.10.1.60, 10.10.1.61, 10.10.1.62, 10.10.1.63]
disable: [servicelb]
node-taint: ["CriticalAddonsOnly=true:NoExecute"]
etcd-expose-metrics: true
etcd-snapshot-schedule-cron: "0 */12 * * *"
etcd-snapshot-retention: 5
default-local-storage-path: /data/local-path
write-kubeconfig-mode: "0600"
advertise-address: 10.10.1.'$oct
else
# W7 (2026-11-21): the shared thin pool (local-lvm) is near its 90 % stop line; cap the image store so a
# 64 GB worker root cannot fill it (kubelet image GC at 60 % / 50 % of the root filesystem).
EXTRA='kubelet-arg: ["image-gc-high-threshold=60", "image-gc-low-threshold=50"]'
# GPU agents (label lab.hope/role=gpu): tainted so the data tier and CPU pods never land on a node that E-7
# powers off; GPU workloads carry the matching toleration (lab-app GPU patches). OD-W7-9a, 2026-11-21.
case " $* " in *" lab.hope/role=gpu "*) EXTRA="$EXTRA
node-taint: [\"nvidia.com/gpu=present:NoSchedule\"]";; esac
fi
/root/gx.sh "$id" 300 <<SCRIPT
set -e; exec 2>&1
mkdir -p /etc/rancher/k3s
(umask 077; printf '%s\n' '$TOKEN' > /etc/rancher/k3s/lab-token)
# lab registry mirror (OD-W7-2 amended): every node pulls registry.taphuynh.dev/* from lab-load, with no credential
printf 'mirrors:\n  registry.taphuynh.dev:\n    endpoint:\n      - "http://10.10.1.80:5000"\n' > /etc/rancher/k3s/registries.yaml
cat > /etc/rancher/k3s/config.yaml <<CFG
server: https://10.10.1.60:6443
token-file: /etc/rancher/k3s/lab-token
node-ip: 10.10.1.$oct
node-label: [${labels%, }]
$EXTRA
CFG
curl -sfL https://get.k3s.io -o /root/k3s-install.sh
INSTALL_K3S_VERSION=v1.34.5+k3s1 sh /root/k3s-install.sh $role >/root/k3s-install.log 2>&1 || { tail -20 /root/k3s-install.log; exit 1; }
tail -1 /root/k3s-install.log; k3s --version | head -1
SCRIPT

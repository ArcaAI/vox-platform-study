#!/bin/bash
# Step 3 (pve-node1): install the FIRST k3s server (embedded etcd, --cluster-init) on lab-srv-1 (VMID 610).
# The join token is generated ON the server (/etc/rancher/k3s/lab-token, 0600) and never leaves the lab;
# k3sjoin.sh reads it from 610 and writes it straight into the joining guest.
# kube-vip (../../kube-vip/{rbac,daemonset}.yaml) goes into the k3s auto-deploy folder so the VIP
# 10.10.1.60 is up before the other servers join through it.
set -euo pipefail
HERE=$(cd "$(dirname "$0")/../.." && pwd)
KVB64=$(cat "$HERE/kube-vip/rbac.yaml" <(echo '---') "$HERE/kube-vip/daemonset.yaml" | base64 -w0)
/root/gx.sh 610 300 <<SCRIPT
set -e; exec 2>&1
mkdir -p /etc/rancher/k3s /var/lib/rancher/k3s/server/manifests
[ -s /etc/rancher/k3s/lab-token ] || (umask 077; openssl rand -hex 32 > /etc/rancher/k3s/lab-token)
echo "$KVB64" | base64 -d > /var/lib/rancher/k3s/server/manifests/kube-vip.yaml
cat > /etc/rancher/k3s/config.yaml <<CFG
cluster-init: true
token-file: /etc/rancher/k3s/lab-token
node-ip: 10.10.1.61
advertise-address: 10.10.1.61
tls-san: [10.10.1.60, 10.10.1.61, 10.10.1.62, 10.10.1.63]
disable: [servicelb]
node-taint: ["CriticalAddonsOnly=true:NoExecute"]
etcd-expose-metrics: true
etcd-snapshot-schedule-cron: "0 */12 * * *"
etcd-snapshot-retention: 5
default-local-storage-path: /data/local-path
write-kubeconfig-mode: "0600"
CFG
curl -sfL https://get.k3s.io -o /root/k3s-install.sh
INSTALL_K3S_VERSION=v1.34.5+k3s1 sh /root/k3s-install.sh server >/root/k3s-install.log 2>&1
k3s --version | head -1
SCRIPT

#!/bin/bash
# cycletrim <vmid>: graceful power cycle so QEMU reopens the moved disk with discard=on, then fstrim
id=$1; case $id in 610|611|612) ;; *) echo REFUSE; exit 1;; esac
qm shutdown "$id" --timeout 180 && qm start "$id"
for i in $(seq 1 90); do qm guest cmd "$id" ping >/dev/null 2>&1 && break; sleep 2; done
for i in $(seq 1 60); do r=$(echo "k3s kubectl --kubeconfig /etc/rancher/k3s/k3s.yaml get node \$(hostname) -o jsonpath='{.status.conditions[?(@.type==\"Ready\")].status}'" | /root/gx.sh "$id" 20 2>/dev/null); [ "$r" = True ] && break; sleep 3; done
echo "$(date -u +%T) $id Ready=$r"
echo 'fstrim -av | tail -1' | /root/gx.sh "$id" 120
sleep 3; lvs --units g -o lv_name,data_percent pve | grep -E "vm-$id-disk-0"; echo "pool: $(pvesm status | awk '/local-lvm/{print $7}')"

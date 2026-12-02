#!/bin/bash
# Step 1 (pve-node1, root): full-clone template 902 into the lab VMs (622/623 = lab-cpu-3/4, OD-W7-3; 624/625 = lab-gpu-1/2 on medisk because local-lvm was at 86 %, OD-W7-9a, 2026-11-21), size them, links DOWN.
# Template 902 has a STATIC 10.10.1.100 in netplan (= VM 400 Argo/Rancher): never boot a clone with its link up
# before guest/prep.sh has re-addressed it. Skips VMIDs that already exist. Run with bash (root login shell is zsh).
# Servers go on local-lvm (NVMe): owner decision D-E0-1, 2026-11-20. medisk is exFAT on USB and gave
# etcd WAL fsync p99 16-26 ms (TASK-1184 E-0). lab-load stays on medisk (not latency-sensitive).
set -euo pipefail
# vmid name storage cores memMiB datadisk(GB or 0)
while read -r id name st cores mem data; do
  if qm status "$id" >/dev/null 2>&1; then echo "SKIP $id exists"; continue; fi
  echo "== clone $id $name -> $st"
  qm clone 902 "$id" --name "$name" --full 1 --storage "$st" --format raw
  qm set "$id" --cores "$cores" --memory "$mem" --balloon 0 --cpu host --onboot 0 \
     --tags "lab;task-1184" --description "TASK-1184 L-LAB simulated multi-node lab (W0). Not dev. Safe to delete with the lab." 
  mac=$(qm config "$id" | sed -n 's/^net0: virtio=\([^,]*\),.*/\1/p')
  qm set "$id" --net0 "virtio=$mac,bridge=vmbr1,link_down=1"
  if [ "$data" != 0 ]; then qm set "$id" --virtio1 "local-lvm:$data,discard=on,iothread=1"; fi
done <<'LIST'
610 lab-srv-1 local-lvm 4 8192 0
611 lab-srv-2 local-lvm 4 8192 0
612 lab-srv-3 local-lvm 4 8192 0
620 lab-cpu-1 local-lvm 12 24576 150
621 lab-cpu-2 local-lvm 12 24576 150
630 lab-load medisk 4 8192 0
622 lab-cpu-3 local-lvm 8 12288 40
623 lab-cpu-4 local-lvm 8 12288 40
624 lab-gpu-1 medisk 12 24576 0
625 lab-gpu-2 medisk 12 24576 0
LIST
echo DONE; pvesm status | grep -E 'local-lvm|medisk'

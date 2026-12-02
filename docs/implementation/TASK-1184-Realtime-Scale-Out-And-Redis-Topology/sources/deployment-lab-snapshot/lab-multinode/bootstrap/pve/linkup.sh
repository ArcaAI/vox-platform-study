#!/bin/bash
# linkup <vmid> <ip>: refuse if ip answers, else remove link_down and apply guest netplan
id=$1; ip=$2
if ping -c2 -W1 "$ip" >/dev/null 2>&1; then echo "REFUSE $ip already answers"; exit 1; fi
mac=$(qm config "$id" | sed -n 's/^net0: virtio=\([^,]*\),.*/\1/p')
qm set "$id" --net0 "virtio=$mac,bridge=vmbr1" >/dev/null
echo 'netplan apply; sleep 3; ip -br a show enp6s18; ping -c1 -W2 10.10.1.1 >/dev/null && echo gw-ok; curl -sS -o /dev/null -w "inet %{http_code}\n" https://get.k3s.io' | /root/gx.sh "$id" 60

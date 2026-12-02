#!/bin/bash
# Step 2 (pve-node1): boot a clone with its link down, run guest/prep.sh, then linkup.sh.
# bootprep <vmid> <hostname> <octet> <data yes|no> : start (link down), wait for agent, prep, link up
id=$1; hn=$2; oct=$3; data=$4
qm config "$id" | grep -q link_down=1 || { echo "REFUSE: $id link not down"; exit 1; }
qm status "$id" | grep -q running || qm start "$id"
for i in $(seq 1 90); do qm guest cmd "$id" ping >/dev/null 2>&1 && break; sleep 4; done
echo "agent up ~$((i*4))s"
# /root/lab-prep.sh is a copy of bootstrap/guest/prep.sh
(echo "HN=$hn IP=$oct DATA=$data"; cat /root/lab-prep.sh) | /root/gx.sh "$id" 240 | tail -4
/root/linkup.sh "$id" "10.10.1.$oct"

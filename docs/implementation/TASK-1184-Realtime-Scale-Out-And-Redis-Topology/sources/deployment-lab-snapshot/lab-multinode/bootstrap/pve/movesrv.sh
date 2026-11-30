#!/bin/bash
# movesrv <vmid>: move a lab server's disks from medisk to local-lvm while it runs, one server at a time.
# Refuses unless all 3 etcd members report a leader. Trims the guest afterwards so the thin LV
# gives back the blocks the exFAT source could not keep sparse.
set -uo pipefail
id=$1
case $id in 610|611|612) ;; *) echo "REFUSE: only 610-612"; exit 1;; esac
for m in 610 611 612; do
  hl=$(echo 'curl -s http://127.0.0.1:2381/metrics | grep -E "^etcd_server_has_leader " | cut -d" " -f2' | /root/gx.sh $m 20 2>/dev/null | tr -d '\n')
  [ "$hl" = 1 ] || { echo "REFUSE: etcd on $m has_leader=$hl"; exit 1; }
done
echo "$(date -u +%T) etcd 3/3 has_leader; pool: $(pvesm status | awk '/local-lvm/{print $7}')"
t0=$(date +%s)
qm disk move "$id" virtio0 local-lvm --delete 1 2>&1 | grep -vE 'transferred|mirror-virtio0: transferred' | tail -4
echo "$(date -u +%T) virtio0 moved in $(( $(date +%s)-t0 ))s"
if ! qm disk move "$id" efidisk0 local-lvm --delete 1 2>&1 | tail -2; then echo "efidisk0 live move failed"; fi
qm config "$id" | grep -E '^(virtio0|efidisk0)'
echo 'fstrim -av | tail -1' | /root/gx.sh "$id" 120
echo "$(date -u +%T) pool after trim: $(pvesm status | awk '/local-lvm/{print $7}')  medisk: $(pvesm status | awk '/medisk/{print $7}')"

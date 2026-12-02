#!/bin/bash
# fstrim every lab VM when local-lvm >= 87 % (caveat #64 margin), every 120 s, for $1 seconds
end=$(( $(date +%s) + ${1:-14400} ))
while [ $(date +%s) -lt $end ]; do
  u=$(pvesm status | awk '$1=="local-lvm"{sub(/%/,"",$7); print $7}')
  if awk -v u=$u 'BEGIN{exit !(u>=87)}'; then echo "$(date -u +%T) lvm $u -> fstrim" >> /root/lvmguard.log
    for v in 610 611 612 620 621 622 623 624 625; do echo "fstrim -a >/dev/null 2>&1; echo ok" | /root/gx.sh $v 240 >/dev/null; done
    echo "$(date -u +%T) after $(pvesm status | awk '$1=="local-lvm"{print $7}')" >> /root/lvmguard.log; fi
  sleep 120
done

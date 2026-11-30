#!/bin/bash
# TASK-1184 W7: move the (empty) lab registry storage onto VM 630's 100 GB medisk disk (added with
# `qm set 630 --virtio1 medisk:100,iothread=1,discard=on`). Runs on lab-load as root. Refuses unless the
# disk is blank and the registry catalog is empty. -E nodiscard: a full-device discard on the USB
# medisk took > 5 min. Revert: docker stop lab-registry; umount /srv/lab-registry; drop the fstab line;
# docker start lab-registry (back on the root disk); qm set 630 --delete virtio1.
set -euo pipefail; exec 2>&1
sleep 3; lsblk -dno NAME,SIZE,TYPE
D=/dev/vdb
[ "$(lsblk -dno SIZE $D | tr -d " ")" = "100G" ] || { echo "vdb is not the new 100G disk"; exit 1; }
if blkid $D >/dev/null 2>&1; then echo "vdb already has a filesystem: abort"; exit 1; fi
[ "$(curl -s http://127.0.0.1:5000/v2/_catalog)" = '{"repositories":[]}' ] || { echo "registry not empty: abort"; exit 1; }
docker stop lab-registry >/dev/null
mkfs.ext4 -q -E nodiscard -L lab-registry $D
mkdir -p /mnt/newreg && mount $D /mnt/newreg && cp -a /srv/lab-registry/. /mnt/newreg/ 2>/dev/null || true; umount /mnt/newreg; rmdir /mnt/newreg
U=$(blkid -s UUID -o value $D); grep -q ' /srv/lab-registry ' /etc/fstab || echo "UUID=$U /srv/lab-registry ext4 defaults,discard,nofail 0 2" >> /etc/fstab
mount /srv/lab-registry
docker start lab-registry >/dev/null
sleep 3
df -h /srv/lab-registry | tail -1
docker inspect lab-registry --format 'image={{.Config.Image}} restart={{.HostConfig.RestartPolicy.Name}} mounts={{range .Mounts}}{{.Source}}->{{.Destination}}{{end}} status={{.State.Status}}'
curl -s -o /dev/null -w "local /v2/ %{http_code}\n" http://127.0.0.1:5000/v2/

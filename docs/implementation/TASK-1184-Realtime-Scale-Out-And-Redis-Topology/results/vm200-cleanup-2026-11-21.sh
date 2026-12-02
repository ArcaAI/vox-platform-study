#!/bin/bash
# VM 200 (dev, `dell`) disk cleanup — owner-approved 2026-11-21: items 1–3 and 5–8 ("All marked safe").
# Run as root ON VM 200:  sudo bash vm200-cleanup-2026-11-21.sh
# Writes a log to /tmp/t1184-cleanup.log. Touches nothing outside the approved items.
set -u
L=/tmp/t1184-cleanup.log; : > "$L"
echo "== before" >> "$L"; df -h /mnt/data / | tail -2 >> "$L"

echo "== item 5: leftover CI service containers" >> "$L"
docker rm -f hope-redis-gpu-05 hope-redis-gpu-06 hope-redis-gpu-08 hope-redis-gpu-10 \
  hope-pg-gpu-06 hope-redis-dell4 hope-pg-dell4 hope-redis-test hope-postgres-test >> "$L" 2>&1

echo "== item 1: docker build cache" >> "$L"; docker builder prune -a -f 2>&1 | tail -1 >> "$L"
echo "== item 2: docker images not used by a container" >> "$L"; docker image prune -a -f 2>&1 | tail -1 >> "$L"
echo "== item 7: trivy-cache volume" >> "$L"; docker volume rm trivy-cache >> "$L" 2>&1

echo "== item 3: runner workspaces and caches (runners stay installed, disabled)" >> "$L"
rm -rf /mnt/data/github-runners/runner-*/_work /mnt/data/github-runners/.pnpm-store /mnt/data/github-runners/cache 2>> "$L"
du -sh /mnt/data/github-runners >> "$L"

echo "== item 6: cattle-system failed + completed pod objects" >> "$L"
k3s kubectl -n cattle-system delete pods --field-selector=status.phase=Failed --wait=false 2>&1 | wc -l | sed 's/^/deleted failed: /' >> "$L"
k3s kubectl -n cattle-system delete pods --field-selector=status.phase=Succeeded --wait=false 2>&1 | wc -l | sed 's/^/deleted completed: /' >> "$L"

echo "== item 8: npm cache + journal" >> "$L"
rm -rf /home/dell/.npm/_cacache /home/dell/.npm/_npx 2>> "$L"; du -sh /home/dell/.npm >> "$L"
journalctl --vacuum-size=500M 2>&1 | tail -1 >> "$L"

echo "== after" >> "$L"; df -h /mnt/data / | tail -2 >> "$L"; docker system df >> "$L" 2>&1
echo DONE >> "$L"
cat "$L"

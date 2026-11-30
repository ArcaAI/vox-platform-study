#!/bin/bash
# TASK-1184 §9.1b — bring dev (hope-v2-dev on VM 200) back after the W7 experiments.
# Reverses devstop-scale.sh exactly, from the state it recorded. Run as root ON VM 200:
#   bash devstop-restore-2026-11-21.sh
# Then re-enable Argo auto-sync (step 6, Argo CD UI/MCP: automated + prune=true) and run the checks.
# A database RESTORE is only needed if a volume was damaged; see §9.1a for the pg_restore steps
# (dumps: /home/dell/backups/task-1184-devstop-20261121T0143Z, off-host copy on medisk).
set -u
NS=hope-v2-dev
K="k3s kubectl -n $NS"
S=/home/dell/backups/task-1184-devstop-20261121T0143Z/state-before
[ -f "$S/replicas-before.txt" ] || { echo "state not found in $S" >&2; exit 1; }

want() { awk -v k="$1" '$1==k {print $2}' "$S/replicas-before.txt"; }

# 1. Data stores first: StatefulSets back to their recorded replicas, then wait for each.
for sts in hope-postgres hope-redis hope-vault hope-silo hope-qdrant; do
  r=$(want "StatefulSet/$sts"); [ -n "$r" ] || continue
  $K scale sts "$sts" --replicas="$r"
done
for sts in hope-postgres hope-redis hope-vault hope-silo hope-qdrant; do
  $K rollout status sts "$sts" --timeout=300s || echo "WARN: $sts not ready yet"
done

# 2. DaemonSets: put back the recorded nodeSelector (or remove ours if there was none).
python3 - "$S/daemonsets.json" <<'PY' | while read -r ds patch; do $K patch ds "$ds" --type=json -p "$patch"; done
import json, sys
for d in json.load(open(sys.argv[1]))["items"]:
    sel = d["spec"]["template"]["spec"].get("nodeSelector")
    op = ({"op": "replace", "path": "/spec/template/spec/nodeSelector", "value": sel} if sel
          else {"op": "remove", "path": "/spec/template/spec/nodeSelector"})
    print(d["metadata"]["name"], json.dumps([op]))
PY

# 3. Apps: every Deployment back to its recorded replica count.
grep '^Deployment/' "$S/replicas-before.txt" | while read -r obj r; do
  $K scale deploy "${obj#Deployment/}" --replicas="$r"
done

# 4. CronJobs: recorded suspend state (empty = false).
while read -r cj sus; do
  [ -n "$cj" ] || continue
  [ "$sus" = "true" ] && v=true || v=false
  $K patch cronjob "$cj" -p "{\"spec\":{\"suspend\":$v}}"
done < "$S/cronjobs-suspend-before.txt"

# 5. Check.
sleep 30
echo "live pods: $($K get pods --field-selector=status.phase=Running --no-headers | wc -l)"
$K get pods --field-selector=status.phase!=Running,status.phase!=Succeeded,status.phase!=Failed --no-headers
echo "NEXT: re-enable Argo auto-sync for hope-v2-dev (automated, prune=true), then check the API health and a login."

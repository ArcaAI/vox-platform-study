#!/bin/bash
# TASK-1184 W7 E-11 prerequisite (docs/data-tier-ha-s-to-m.md §3 "Fresh backups"): the Profile S data tier, read-only.
#   Postgres : pg_dump -Fc -Z 6 of hope, temporal, temporal_visibility, mlflow + pg_dumpall --globals-only (runbook §7 / TASK-1184 §9.1a)
#   Vault    : tar of the file store /vault/data (data-tier-ha-s-to-m-vault.md §2)
#   Valkey   : a fresh RDB (valkey-cli --rdb), data-tier-ha-s-to-m-valkey.md step 1
#   SILO     : mc mirror of the critical buckets (default hope-backups hope-audio; hope-models is a copy of dev's weights)
# Runs on lab-srv-1 (kubectl + no secret leaves the pods: each credential is read inside its own container's env).
# Output: /root/lab-backups/e11-<UTC>/ with SHA256SUMS and timings.txt. Re-run right before commit A (a backup taken
# now goes stale by then). usage: e11-backup.sh [buckets...]
set -euo pipefail; umask 077
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; N=hope-v2
BUCKETS=${*:-hope-backups hope-audio}
O=/root/lab-backups/e11-$(date -u +%Y%m%dT%H%M%SZ); mkdir -p $O; cd $O
t() { local s=$(date -u +%s); "$@"; echo "$(( $(date -u +%s) - s )) s  $*" | cut -c1-120 >> timings.txt; }
k() { kubectl -n $N exec "$@"; }
pgdump() { k hope-postgres-0 -c postgres -- pg_dump -U postgres -Fc -Z 6 -d $1 > pg-$1.dump; }
for d in hope temporal temporal_visibility mlflow; do t pgdump $d; done
t sh -c "kubectl -n $N exec hope-postgres-0 -c postgres -- pg_dumpall -U postgres --globals-only > pg-globals.sql"
kubectl -n $N exec hope-postgres-0 -c postgres -- psql -U postgres -d hope -XAtc \
  "select schemaname||'.'||relname, n_live_tup from pg_stat_user_tables order by 1" > pg-hope-rowcounts.txt
t sh -c "kubectl -n $N exec hope-vault-0 -c vault -- tar czf - -C /vault data > vault-file-store.tgz"
vault_rdb() {
  k hope-redis-0 -c redis -- sh -c 'valkey-cli -a "$REDIS_PASSWORD" --no-auth-warning --rdb /tmp/e11-backup.rdb >/dev/null 2>&1 && cat /tmp/e11-backup.rdb; rm -f /tmp/e11-backup.rdb' > valkey.rdb
}
t vault_rdb
k hope-redis-0 -c redis -- sh -c 'valkey-cli -a "$REDIS_PASSWORD" --no-auth-warning dbsize' > valkey-dbsize.txt
# The silo image has no tar/find/sed, so the buckets are mirrored from lab-srv-1 with the silo image's OWN mc
# binary (copied out of the running pod, not downloaded), through a port-forward to hope-minio. Credentials come from
# Secret hope-minio-root into mc's env (MC_HOST_*), never argv, never printed.
MC=/root/lab-backups/.mcli; [ -x $MC ] || { k hope-silo-0 -c silo -- cat /usr/bin/mcli > $MC; chmod 700 $MC; }
PFM=; pf() { [ -n "$PFM" ] && kill -0 $PFM 2>/dev/null && return 0; kubectl -n $N port-forward svc/hope-minio 19000:9000 >>/tmp/pf-e11.log 2>&1 & PFM=$!; sleep 3; }
trap '[ -n "$PFM" ] && kill $PFM 2>/dev/null' EXIT; pf
q() { python3 -c 'import sys,urllib.parse; print(urllib.parse.quote(sys.stdin.read(), safe=""))'; }
MU=$(kubectl -n $N get secret hope-minio-root -o jsonpath='{.data.MINIO_ROOT_USER}' | base64 -d | q)
MP=$(kubectl -n $N get secret hope-minio-root -o jsonpath='{.data.MINIO_ROOT_PASSWORD}' | base64 -d | q)
export MC_CONFIG_DIR=$O/.mc MC_HOST_lab="https://$MU:$MP@127.0.0.1:19000"; unset MU MP
# kubectl port-forward drops under thousands of requests (context deadline exceeded, 2026-11-22): mc mirror is
# incremental, so retry it (up to 5 passes), restarting the port-forward when it died.
mirror() { mkdir -p silo/$1; local i; for i in 1 2 3 4 5; do pf; $MC mirror --insecure --quiet lab/$1 silo/$1 >/dev/null 2>>mirror-errors.txt && { echo "$1 pass $i ok" >> mirror-errors.txt; break; }; echo "$1 pass $i failed, retrying" >> mirror-errors.txt; kill $PFM 2>/dev/null; PFM=; sleep 3; done; pf; $MC du --insecure lab/$1 >> silo-counts.txt; }
for b in $BUCKETS; do t mirror $b; done
unset MC_HOST_lab; rm -rf $O/.mc
find . -type f ! -name SHA256SUMS -print0 | sort -z | xargs -0 sha256sum > SHA256SUMS
ls -la; du -sh .; cat timings.txt
echo "objects mirrored:"; for b in $BUCKETS; do echo "$b $(find silo/$b -type f | wc -l) files, $(du -sm silo/$b | cut -f1) MB"; done; cat silo-counts.txt
echo "BACKUP-DONE $O"

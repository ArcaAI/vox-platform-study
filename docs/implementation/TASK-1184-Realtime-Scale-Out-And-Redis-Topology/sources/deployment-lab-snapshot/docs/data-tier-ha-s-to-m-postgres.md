# Postgres S → M: StatefulSet → CloudNativePG (TASK-1184 W6b)

## Summary

- **Path:** the CNPG Cluster `hope-pg` is created as a **replica cluster** that `pg_basebackup`s the old `hope-postgres` StatefulSet and then streams from it. At cutover it is promoted, and `hope-postgres-rw/-ro` follow the CNPG primary. No client URL changes.
- **Window:** online sync (minutes to hours, depending on size; dev holds a few hundred MB); then **< 5 min with writes stopped** for the cutover.
- **Fallback:** an offline `pg_dump`/`pg_restore` into a fresh Cluster, wrapped in TimescaleDB pre/post-restore (§7). Downtime is dump plus restore time.
- **Status:** render-checked; not run. Rehearse on the lab (E-11), then measure failover (E-14 §9).

## 1. Facts this relies on

| Fact | Where |
|---|---|
| Every client dials `hope-postgres-rw:5432` (`DATABASE_URL`, `DIRECT_URL`, `TEMPORAL_DB_HOST`, MLflow, exporter, cloudflared) | `deployment/secrets.dev.yaml.example`, `base/exporters.yaml`, `base/cloudflared.yaml` |
| The old server: PG 18, `timescale/timescaledb-ha@sha256:4e576b8c…`, `wal_level=replica`, data checksums on, uid 1000 | `base/postgres.yaml` |
| The CNPG Cluster uses the **same image digest**, with `postgresUID/GID: 1000` | `components/data-tier-ha/postgres.yaml` |
| `pg_basebackup` needs the same major version and a binary-compatible build: same glibc and ICU for collations | CNPG `bootstrap.md`, `replica_cluster.md` |
| HOPE has no hypertables; `hope` has the `timescaledb`, `vector` and `pg_uuidv7` extensions. `temporal*` and `mlflow` have none | `out-of-band/postgres-bootstrap.yaml` |

## 2. Preflight: image, collation, size (no change made)

```bash
NS=<ns>; OLD=hope-postgres-0
q() { kubectl -n $NS exec $OLD -c postgres -- psql -U postgres -Atc "$1"; }
# 1. Same image: the two digests must be IDENTICAL.
kubectl -n $NS get sts hope-postgres -o jsonpath='{.spec.template.spec.containers[0].image}{"\n"}'
kubectl -n $NS get cluster hope-pg -o jsonpath='{.spec.imageName}{"\n"}' 2>/dev/null || \
  grep imageName deployment/k8s/components/data-tier-ha/postgres.yaml
# 2. Version, glibc, collations. Record the output in the ticket: the new primary must match.
q "select version()"
kubectl -n $NS exec $OLD -c postgres -- ldd --version | head -1
q "select datname, datlocprovider, datcollate, datctype, datcollversion, pg_database_collation_actual_version(oid) from pg_database where datallowconn"
#   datcollversion <> actual_version on the OLD server already = a reindex is due regardless; STOP and fix that first.
# 3. Extensions per database.
for d in hope temporal temporal_visibility mlflow; do echo "-- $d"; kubectl -n $NS exec $OLD -c postgres -- psql -U postgres -d $d -Atc "select extname, extversion from pg_extension order by 1"; done
# 4. Size (base backup time ≈ size / disk throughput) and WAL headroom.
q "select pg_size_pretty(sum(pg_database_size(datname))) from pg_database"
q "show max_wal_senders"; q "show wal_level"
```
**STOP and use §7** if the digests differ, the glibc or ICU version differs, or an extension is missing from the new image.

## 3. Prepare the old server (online, no restart)

```bash
NS=<ns>; OLD=hope-postgres-0
PW=$(kubectl -n $NS get secret hope-pg-migration-source -o jsonpath='{.data.password}' | base64 -d)
# Replication role. The password goes through stdin, never into argv.
printf "CREATE ROLE streaming_source WITH REPLICATION LOGIN PASSWORD '%s';\n" "$PW" \
  | kubectl -n $NS exec -i $OLD -c postgres -- psql -U postgres -v ON_ERROR_STOP=1
unset PW
# CNPG's own replication role. In a replica cluster every role comes from the source by physical
# replication, and the standbys (instances 2 and 3) log in as streaming_replica (TLS client
# certificate, so no password). Without it on the OLD server they wait forever at join:
# 'FATAL: role "streaming_replica" does not exist' (E-11 on the lab, 2026-11-26). It stays as
# the cluster's standard role after promotion.
kubectl -n $NS exec -i $OLD -c postgres -- psql -U postgres -v ON_ERROR_STOP=1 <<'SQL'
CREATE ROLE streaming_replica WITH REPLICATION LOGIN;
-- CNPG's standard grants: pg_rewind runs as this role when a former primary rejoins (after the
-- post-promotion switchover). Without them: "permission denied for function pg_read_binary_file"
-- and the instance never becomes ready (E-11 on the lab, 2026-11-26).
GRANT EXECUTE ON FUNCTION pg_catalog.pg_ls_dir(text, boolean, boolean) TO streaming_replica;
GRANT EXECUTE ON FUNCTION pg_catalog.pg_stat_file(text, boolean) TO streaming_replica;
GRANT EXECUTE ON FUNCTION pg_catalog.pg_read_binary_file(text) TO streaming_replica;
GRANT EXECUTE ON FUNCTION pg_catalog.pg_read_binary_file(text, bigint, bigint, boolean) TO streaming_replica;
SQL
# pg_hba: allow it from the pod network (append; the image's last rule does not match `replication`).
kubectl -n $NS exec $OLD -c postgres -- sh -c 'printf "%s\n" \
  "host replication streaming_source all scram-sha-256" \
  "host postgres    streaming_source all scram-sha-256" >> /home/postgres/pgdata/data/pg_hba.conf'
# Keep enough WAL that the replica never falls off while it catches up (no restore_command
# into the pgBackRest repo is wired for CNPG). Reload only.
kubectl -n $NS exec $OLD -c postgres -- psql -U postgres -c "ALTER SYSTEM SET wal_keep_size = '8GB'" -c "select pg_reload_conf()"
kubectl -n $NS exec $OLD -c postgres -- psql -U postgres -Atc "select * from pg_hba_file_rules where user_name @> '{streaming_source}'"
```

## 4. Start the replica cluster (commit A)

Commit A (plan doc §4) lists `migration/postgres-from-statefulset`, so the Cluster is **created** in replica mode. Bootstrap is read only at creation: a Cluster created without the sub-component cannot become a replica later. In that case, delete it and its PVCs and start again.

The barman destination `s3://hope-backups/cnpg/hope-pg` must be **empty**: CNPG refuses to archive into a path that holds another cluster's WAL. On a retry, empty it first (`mc rm --recursive --force <alias>/hope-backups/cnpg/hope-pg`).

```bash
kubectl -n $NS get cluster hope-pg -w                                      # → "Cluster in healthy state", 3 instances
kubectl -n $NS get pods -l cnpg.io/cluster=hope-pg -L cnpg.io/instanceRole  # one "primary" (the designated primary, still in recovery)
kubectl -n $NS exec $OLD -c postgres -- psql -U postgres -c \
  "select application_name, client_addr, state, sync_state, pg_wal_lsn_diff(sent_lsn, replay_lsn) as lag_bytes from pg_stat_replication"
kubectl -n $NS get endpoints hope-postgres-rw   # MUST still be the OLD pod's IP
```
*(verify on lab)*: whether CNPG accepts `synchronous.dataDurability: required` while `replica.enabled: true`. If the webhook refuses it, add `synchronous: null` to the migration patch for the window. The stanza applies at promotion.

## 5. Cutover window (writes stopped, target < 5 min)

1. **Announce** the window. Pause Argo auto-sync if it is not already paused.
2. **Stop writers.** When you wait for the writer pods to go, count only pods that are not `Succeeded`/`Failed`: an old ReplicaSet can leave a `Completed` pod with the same `app` label (lab: hope-mlflow, loki), and a label-count wait then never reaches 0 (E-11 on the lab lost 5 min and 9 min of its two windows to exactly that). `kubectl wait --for=delete pod -l app=<x> --field-selector=status.phase=Running` or `get pods --field-selector=status.phase!=Succeeded`. Scale every Deployment that holds a database connection to 0 and record the replica counts so you can restore them: api, guardrail, harness, harness-worker, stt, stt-worker, text, nlp, checkpoint-worker, model-publisher, mlflow, and the four Temporal roles.
   ```bash
   kubectl -n $NS get deploy -o custom-columns=N:.metadata.name,R:.spec.replicas --no-headers > /tmp/replicas.before
   kubectl -n $NS exec $OLD -c postgres -- psql -U postgres -Atc "select datname, count(*) from pg_stat_activity where backend_type='client backend' group by 1"   # only you
   ```
3. **Drain the WAL.** On the old server: `CHECKPOINT; select pg_switch_wal(); select pg_current_wal_lsn();`. On the designated primary (`kubectl cnpg status hope-pg`, or `select pg_last_wal_replay_lsn()` in its pod), wait until replay ≥ that LSN.
4. **Stop the old server:** `kubectl -n $NS scale sts hope-postgres --replicas=0`. This is the point of no automatic return: rollback needs §6.
5. **Commit B:** remove `migration/postgres-from-statefulset` from the overlay, then `argocd app sync <app>`. The sync promotes `hope-pg` (replica stanza gone), switches the selectors of `hope-postgres-rw/-ro` to the CNPG labels, and suspends the pgBackRest CronJobs.
6. **Verify before letting any client in.** First wait for `kubectl -n $NS get cluster hope-pg` = `Cluster in healthy state`: right after promotion CNPG restarts the instances to apply the promoted configuration ("Postgres needs a restart to apply some configuration changes") and may **switch the primary** (lab: hope-pg-1 → hope-pg-2, 03:17Z). Checks taken on the old primary during that restart fail with "the database system is shutting down". Always resolve the primary from `.status.currentPrimary` again.
   ```bash
   kubectl -n $NS get cluster hope-pg -o jsonpath='{.status.currentPrimary} {.status.phase}{"\n"}'
   kubectl -n $NS get endpoints hope-postgres-rw hope-postgres-ro   # rw = exactly the primary's IP; ro = the two standbys
   P=$(kubectl -n $NS get cluster hope-pg -o jsonpath='{.status.currentPrimary}')
   kubectl -n $NS exec $P -c postgres -- psql -U postgres -Atc "select pg_is_in_recovery()"   # f
   kubectl -n $NS exec $P -c postgres -- psql -U postgres -Atc "show synchronous_standby_names"  # ANY 1 (...)
   kubectl -n $NS exec $P -c postgres -- psql -U postgres -Atc "select application_name, sync_state from pg_stat_replication"  # 2 rows, quorum
   # TimescaleDB after a PHYSICAL copy: nothing to run (same binary, same catalog). Check only:
   kubectl -n $NS exec $P -c postgres -- psql -U postgres -d hope -Atc "select extversion from pg_extension where extname='timescaledb'; select count(*) from timescaledb_information.hypertables"
   # Same collations as §2 step 2 (compare the output):
   kubectl -n $NS exec $P -c postgres -- psql -U postgres -Atc "select datname, datcollversion, pg_database_collation_actual_version(oid) from pg_database where datallowconn"
   # Migrations are in step: the Prisma history came over with the data.
   kubectl -n $NS exec $P -c postgres -- psql -U postgres -d hope -Atc "select count(*), max(finished_at) from _prisma_migrations"
   ```
7. **Readmit clients:** restore the replica counts from `/tmp/replicas.before` (or re-enable auto-sync, which applies Git's counts). Run the smoke test (`kubectl create job --from=` takes only a CronJob, not a Job: re-apply the smoke Job's manifest under a new name), or log in through the console and open a consultation.
8. **First backup on the new path:**
   ```bash
   cat <<EOF | kubectl -n $NS apply -f -
   apiVersion: postgresql.cnpg.io/v1
   kind: Backup
   metadata: { name: hope-pg-cutover }
   spec: { cluster: { name: hope-pg }, method: plugin, pluginConfiguration: { name: barman-cloud.cloudnative-pg.io } }
   EOF
   kubectl -n $NS get backups.postgresql.cnpg.io hope-pg-cutover -w     # phase: completed (plain `backup` can resolve to Longhorn's Backup kind)
   ```

## 6. Rollback

| When | How | Data |
|---|---|---|
| Before step 4 | Remove `data-tier-ha` (or only the Postgres part) from the overlay and sync. The old server never stopped serving | Nothing lost |
| After step 4, before step 7 (no client wrote to the new primary) | Scale `hope-pg` out of the way: `kubectl cnpg hibernate on hope-pg` *(verify on lab)*, or delete the Cluster (its PVCs stay). Re-add the migration sub-component (the selectors go back to the old pod and the old StatefulSet returns to 1), sync, and readmit clients | Nothing lost: the old server stopped at the same LSN the new one was promoted from |
| After step 7 | Writes exist only on the new primary. Do not fall back blindly: dump the post-cutover delta, or do §7 in reverse. Decide in the window: step 6 is the gate | Writes since cutover are at risk |

## 7. Fallback: offline dump/restore into a fresh Cluster

Use it when §2 fails (image, glibc or collation mismatch) or `pg_basebackup` cannot run. CNPG's `initdb.import` is **not** used for `hope`: it has no hook to run `timescaledb_pre_restore()` before `pg_restore`, and the procedure proven on 2026-11-20 (TASK-1184 §9.1a: 0 errors, 125/125 tables) wraps the restore in pre/post. One procedure for all four databases keeps it simple. `initdb.import` (monolith) would be acceptable for `temporal`, `temporal_visibility` and `mlflow` alone.

1. Commit A **without** `migration/postgres-from-statefulset`. Before syncing, keep clients on the old server with a temporary overlay patch, or schedule the window to start here. Without the sub-component `hope-pg` is created by a plain `initdb`, i.e. empty.
2. Writers stopped (§5 step 2). Dump from the old server, as in §9.1a:
   ```bash
   for d in hope temporal temporal_visibility mlflow; do kubectl -n $NS exec $OLD -c postgres -- pg_dump -U postgres -Fc -Z 6 -d $d > $d.dump; done
   kubectl -n $NS exec $OLD -c postgres -- pg_dumpall -U postgres --globals-only > globals.sql
   sha256sum *.dump globals.sql > SHA256SUMS       # PHI: keep on the bastion, never a laptop or a repo
   ```
3. Roles and empty databases on the new primary: run `out-of-band/postgres-bootstrap.yaml` (it targets `hope-postgres-rw`, which now selects the CNPG primary). Check `globals.sql` for any role it does not create.
4. Restore into the new primary `$P`:
   ```bash
   kubectl -n $NS exec -i $P -c postgres -- psql -U postgres -d hope -c "select timescaledb_pre_restore()"
   kubectl -n $NS exec -i $P -c postgres -- pg_restore -U postgres -d hope --no-owner --role=hope --exit-on-error < hope.dump
   kubectl -n $NS exec -i $P -c postgres -- psql -U postgres -d hope -c "select timescaledb_post_restore()"
   for d in temporal temporal_visibility mlflow; do
     kubectl -n $NS exec -i $P -c postgres -- pg_restore -U postgres -d $d --no-owner --role=$( [ $d = mlflow ] && echo mlflow || echo temporal ) --exit-on-error < $d.dump
   done
   ```
   Circular-FK warnings on `continuous_agg` are expected (§9.1a). Owner role names follow `hope-secrets`; check `TEMPORAL_DB_USER` before running.
5. Verify as in §5 step 6, plus row counts per table against the old server (`select relname, n_live_tup from pg_stat_user_tables` on both after `ANALYZE`).

## 8. Profile S on CNPG later (instances 1 → 3)

If Profile S itself moves to CNPG (`instances: 1`, OD-20 table), S→M becomes `instances: 3` plus the `synchronous` stanza. The operator clones the two standbys from the primary with no downtime. Only the first instance's PVC keeps its old StorageClass: switch over to a new instance, then delete and recreate the old one *(verify on lab)*.

## 9. Failover test (E-14) and verification commands

```bash
# Writer loop (counts acknowledged commits; RPO = acknowledged - present after failover):
kubectl -n $NS run pgw --rm -it --image=timescale/timescaledb-ha@sha256:4e576b8c339fa3413c6a6aa9cd22953b42ecf4b13f4efedacb97ce8bd1b43b30 -- bash -c \
  'export PGPASSWORD=...; psql -h hope-postgres-rw -U postgres -c "create table if not exists e14(i bigserial primary key, t timestamptz default now())";
   while :; do psql -h hope-postgres-rw -U postgres -Atqc "insert into e14 default values returning i" && sleep 0.1; done'
# A: kill the primary pod
kubectl -n $NS delete pod $(kubectl -n $NS get cluster hope-pg -o jsonpath='{.status.currentPrimary}') --grace-period=0 --force
# B: power off the primary's node (lab): qm stop <vmid>; measure until `select pg_is_in_recovery()` = f on hope-postgres-rw
# C: both standbys lost → writes PAUSE (OD-27); alert CNPGWritesBlocked fires; nothing acknowledged is lost.
kubectl -n $NS get cluster hope-pg -o jsonpath='{.status.currentPrimary} {.status.currentPrimaryTimestamp}{"\n"}'
```
Pass (Q-4 targets): RPO 0 acknowledged commits lost. Failover time recorded: a pod kill is expected in seconds, a node power-off in about 40–55 s plus the promotion (CNPG `failover.md`). Clients recover without a restart.

## Cleanup (after a 7-day soak; owner decision for the PVC)

```sql
-- on the new primary (the role came over with the physical copy)
DROP ROLE streaming_source;
```
```bash
kubectl -n $NS delete secret hope-pg-migration-source
# Old data: PVC data-hope-postgres-0 (Retain). Keep until the owner closes the migration.
```

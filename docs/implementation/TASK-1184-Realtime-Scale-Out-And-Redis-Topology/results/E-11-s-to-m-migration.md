# E-11: data tier S → M migration on the lab — prep 2026-11-22; run 2026-11-26 (Vault, Postgres, MinIO done; Valkey window rolled back, on hold)

## 0. Run status (2026-11-26, updated per window)
- **Vault: DONE** — file → Raft, Shamir → transit auto-unseal, 3 voters. Window 2: **267 s** of Vault downtime. Fingerprint identical before/after. Window 1 was aborted and rolled back (runbook defect, §9.3).
- **Commit A: APPLIED** (02:27:11Z): CNPG `hope-pg` streaming from the S server, `hope-silo-ha` ×4 empty, Temporal in four roles ×2, the Vault StatefulSet. Clients still on the S Postgres, S silo and S Valkey.
- **Postgres: DONE** — CNPG `hope-pg` 3/3 healthy, quorum sync. **Fingerprint identical** (225 tables, 216 520 rows) between the stopped S server and the M primary. **Write outage 16 min 10 s**, against the < 5 min target. 5 min of it was my wait loop (§9.5 correction) and about 9 min CNPG's post-promotion restart, stuck on a missing grant.
- **MinIO: DONE** — strict pass 15/15 buckets diff 0. `hope-minio` now selects the 4-drive EC:2 `hope-silo-ha`. A TLS-verified round trip works, and CNPG WAL archives land on the new store. Write freeze 12 min 9 s, against the < 10 min target; 8 min 54 s of it was the same wait-loop artefact. The actual work took 2 min 28 s (§9.6).
- **Valkey: DONE** (window 3, owner "Yes, flush and re-run").
  - Window 1 was rolled back on a Sentinel auth gap (§9.7). Window 2 aborted at the gate on leftover keys from window 1 (§9.9).
  - Window 3: flush the target, copy 13 489 keys in 1 s, gate v2 identical (13 476 long-lived keys, same sha), all 14 clients Ready in 71 s. **Client outage 2 min 6 s.**
  - The two vLLM ASR pools moved after that, one at a time (runbook defect 13). hope-redis is scaled to 0 with its PVC kept.
  - `sttStreaming.audioDurabilityLevel=replica`: 2 replicas, lag 0, WAITAOF 1 1 answers `1 2`.
  - The live session on M passed the playback check (PB-PASS, real engine) (§9.10).
- **Next:** the E-11 close-out (revert publicEndpoint, remove the lab clinician and consent, E11-D4 after the soak). local-lvm read 86.87 % at 07:11Z, over the 86.5 % start gate, with no pull from this lane: E-2d is held. Details per window in §9.

## 1. Summary (prep, 2026-11-22)
- **Status then: PREP ONLY.** Orchestrator decision, option (a): the lab stays on Profile S until the post-W8 S runs are done (W8 acceptance, final E-4 Redis kill, E-1b, E-7 GPU repeat, E-2 >150, E-18). E-11 runs after them.
- **Done in the gap:**
  1. A render check that found and fixed a data-loss trap in the lab overlays (§3).
  2. A rehearsed and verified backup set (§4).
  3. The Temporal 4 → 512 shard rebuild, an E-11 prerequisite. Owner-approved; verified with `historyShardCount: 512` and a harness ping workflow (§5).
- **Still open before commit A:**
  - a fresh backup taken right before it (the rehearsal is stale by then);
  - the `hope-pg-migration-source` Secret, created at commit A time (§6);
  - LM Studio held at 0 (OD of 2026-11-22: E-11 and M experiments measure the data tier and ASR).

## 2. Decisions (recorded per the orchestrator, 2026-11-22)
| ID | Decision | By |
|---|---|---|
| E11-D1 | Stay on Profile S until the post-W8 S runs are done; only non-destructive E-11 prep before then | orchestrator, option (a) |
| E11-D2 | Temporal 4 → 512 rebuild **approved**, lab only, exactly: DBs `temporal`, `temporal_visibility`; namespaces `temporal-system`, `default`; their 4 executions (all Temporal system scanners). Fresh backup first | owner (relayed), confirmed directly by the user in this session |
| E11-D3 | Off-cluster backup route: **relay through the guest agent** for the DB/Vault/RDB part (to lab-load). Bucket mirrors stay on lab-srv-1's root disk. **No SSH key** | owner (relayed) |
| E11-D4 | `hope-pg-migration-source`: one key, `password`, a fresh lab test value (`openssl rand`) generated into `/root/lab-secrets` at commit A time, never printed, Secret deleted and role dropped after cutover | orchestrator |
| E11-D5 | LM Studio at 0 for E-11 and the M experiments (its time-slicing doubles vLLM gpu0 p95); back only for a text run | orchestrator |
| E11-D6 | Build-gap hold: at each natural gap, report and hold until the W8 lab image build is done and runner disk writes are < 20 MB/s | orchestrator |
| E11-D7 | Vault recovery keys: "Off-cluster, delete Secret". Done 2026-11-26 07:21Z: the 3 shares of `hope-vault-unseal` copied to root-only `/root/lab-secrets/vault-recovery-keys.json` on lab-srv-1 (0600, sha256 of the copy = sha256 of the Secret), Secret deleted, `hope-vault-1` restarted: auto-unsealed through transit ("unsealed with stored key") and Ready in 42 s, standby, Raft joined. The StatefulSet's `unseal` volume is `optional: true` and the bootstrap reads it only while sealed (Shamir path). **Open:** Secret `hope-vault-init` (`init.json` with the same shares, `root_token`) is still in-cluster; not covered by this decision | owner (relayed); deletion confirmed by the user in the L-LAB session |
| E11-D8 | Old S Vault PVC `hope-vault-data`: keep until lab teardown | owner (relayed) |
| E11-D9 | `temporal_pre512` / `temporal_visibility_pre512` DBs: keep until lab teardown | owner (relayed) |
| E11-D10 | Secret `hope-vault-init` (`init.json`, `root_token`): **keep until lab teardown, no revoke**, and file a fix. The root token is still used by the `vault-bootstrap` sidecar (hourly AppRole secret_id rotation of `hope-vault-approle` and `hope-harness-vault-approle`, re-provisioning a missing surface), the out-of-band Jobs `hope-db-seed` and `hope-reset`, and lab tooling. Off-cluster copy made 2026-11-26 07:27Z: `/root/lab-secrets/vault-init.json` on lab-srv-1 (0600, sha256 = Secret). Fix filed as hub item `task-1184-fu-vault-rotation-without-root`: a periodic approle-only token for the sidecar and the Jobs, then revoke root. A new root token can always be made from the recovery keys (`vault operator generate-root`) | owner (relayed) |

## 3. Render check (deployment `898ba12`)
- `overlays/lab-multinode/hope-s` and `hope-m` both render (`kubectl kustomize`).
- **Trap found:** `hope-m` is the END state, not the migration. Its header told the reader to apply it by hand (`kubectl apply -k hope-m`). Doing that would have:
  - created an **empty** CNPG Cluster `hope-pg` (no bootstrap, no replica) and pointed `hope-postgres-rw`/`-ro` at it, putting every client on an empty database;
  - pointed `hope-minio` at an **empty** `hope-silo-ha`;
  - scaled the old `hope-postgres` and `hope-silo` to 0.
- **Fix:** a new `hope-m-a` overlay is commit A: `hope-m` plus `migration/postgres-from-statefulset` and `migration/minio-side-by-side`, listed last. Rendered:
  - `hope-pg` bootstraps with `pg_basebackup` from `legacy` (`hope-postgres:5432`, user `streaming_source`), `replica.enabled: true`;
  - `hope-postgres-rw`/`-ro` and `hope-minio` keep selecting the old servers;
  - old Postgres and silo stay at 1, `hope-silo-ha` at 4, Vault at 3.
- The `hope-m` header now says it is the end state. Nothing is applied.
- **Notes for apply time:**
  - `hope-lmstudio` renders at 1; hold it at 0 (E11-D5).
  - The platform ConfigMap name changes hash (`hope-platform-config-d55g8d5mmg` in M against the live `-2bffg4tfb2`); `vllm-lab` pins the live name.
  - The local `lab-app` render error (`zero-replicas.yaml` patches `hope-vllm`) is not real: `lab-app` is a component and renders only inside `hope-s` / `hope-m`.

## 4. Backups (rehearsal, verified)
`w7/e11-backup.sh` (deployment `ea0df6b`) runs on lab-srv-1 as a systemd unit. Output: `/root/lab-backups/e11-20261121T170834Z/`, 1.2 GB, **5772 files, `sha256sum -c` all OK**.

| Part | Content | Time |
|---|---|---|
| Postgres | `pg_dump -Fc -Z 6` of `hope` (11 MB), `temporal`, `temporal_visibility`, `mlflow`, plus `pg_dumpall --globals-only`, plus `hope` row counts | 4 s |
| Vault | tar of `/vault/data` (file storage, 47 KB compressed) | < 1 s |
| Valkey | fresh RDB via `valkey-cli --rdb` (37 MB), plus `DBSIZE` | 7 s |
| SILO | `mc mirror` of `hope-backups` (4239 / 4239 objects, 189 MiB) and `hope-audio` (1475 / 1475, 966 MiB) | 118 s and 598 s plus one finishing pass |

- `hope-models` (21 GiB, a copy of dev's model weights) and the load-test recordings are not backed up.
- **Off-cluster copy (E11-D3):** the DB/Vault/RDB part is tarred and relayed through the guest agents to lab-load: **`/srv/lab-backups/e11-20261121T170834Z.tgz`, 10 files, sha256 `c67940b8…` identical at lab-srv-1, the relay and lab-load**. The relay copies on pve-node1 and lab-srv-1 were removed. Parts must stay ≤ 1 MB: a 6 MB part came back truncated through the guest agent (`base64: invalid input`).
- **Traps met on the way, all handled in the script:**
  1. The silo image has no `tar`, `find`, `sed`, `awk` or `xargs`, so in-pod tarring returned empty files. The buckets are mirrored instead from lab-srv-1 with the silo image's own `mcli` (copied out of the pod, not downloaded), credentials going from Secret `hope-minio-root` into `MC_HOST_*`, URL-encoded, never on argv.
  2. The `hope-minio` Service is not reachable from a node (NetworkPolicy admits pods only), so the mirror goes through `kubectl port-forward`.
  3. `kubectl port-forward` drops under thousands of requests (`context deadline exceeded`), and `mc mirror` stops at its first failure. The script retries incremental passes and restarts the port-forward. `hope-audio` needed 6 passes. No object was unreadable: a "missing" one read fine inside the pod.
- The pg_dump warning about circular foreign keys on TimescaleDB `continuous_agg` is expected. Restore inside `timescaledb_pre_restore()` / `timescaledb_post_restore()` (postgres runbook §7).

## 5. Temporal 4 → 512 rebuild (E11-D2), 2026-11-21 17:23–17:40 UTC
The procedure is `docs/temporal-rebuild-512-shards.md` (W0b, from `main` 778728f), adapted to the lab (no Argo, no Git push):

1. Inventory (read-only): `temporal` 9.3 MB, `temporal_visibility` 9.1 MB; namespaces `temporal-system`, `default`; 4 executions, all `temporal-sys-history-scanner-workflow` / `temporal-sys-tq-scanner-workflow`; 22 history rows; no application workflows.
2. Backup: §4 (both Temporal DBs in the pg_dump set).
3. `hope-harness-worker`, `hope-harness`, `hope-temporal` scaled to 0. 0 open `temporal*` sessions.
4. **The rebuild Job could not reach Postgres** (`connection refused` to `hope-postgres-rw`: the lab NetworkPolicy admits only listed apps). It refused before changing anything. The same steps then ran by `kubectl exec` in `hope-postgres-0` over the local socket, with the Job's own guards (primary, 0 sessions, no `*_pre512` yet):
   - `ALTER DATABASE … RENAME TO temporal_pre512` / `temporal_visibility_pre512`;
   - the platform's `provision-database.sql` (ConfigMap `hope-postgres-bootstrap-sql`) for both, with the Temporal credentials from `hope-secrets` fed as psql variables on stdin (never argv or log).
   - Result: four `temporal*` databases, the new pair owned by `temporal`, extensions `plpgsql` only, 0 public tables.
5. `kubectl set env deploy/hope-temporal NUM_HISTORY_SHARDS=512`, scaled to 1; auto-setup created the schema.
   - **`temporal operator cluster describe`: `historyShardCount: 512`**, server 1.25.1, visibility `postgres12`; namespaces `temporal-system` and `default`; 0 error lines.
6. Search attribute `HarnessTenantId` (Keyword) registered with the commands of `out-of-band/temporal-search-attributes.yaml`, run in the Temporal pod.
7. Harness and worker back to 2 / 2 (HPAs 2–3, 2–2). `harness-task-queue` has both workers polling workflow and activity.
   - **`HarnessPingWorkflow` COMPLETED in 290 ms**, result `binary/encrypted` (the Vault transit codec works).
8. Lab overlay `hope-s` now pins `NUM_HISTORY_SHARDS=512` (deployment `ea0df6b`), so a re-render cannot start the new databases with 4. `hope-m` already sets 512 through data-tier-ha's ConfigMap.

**Left behind** (dropping them is a separate approval): `temporal_pre512` and `temporal_visibility_pre512`. Rollback while they exist is the runbook's §4 swap.

## 6. `hope-pg-migration-source` (E11-D4)
- One key, `password`, for the replication role `streaming_source` created by hand on the old server (`data-tier-ha-s-to-m-postgres.md` §3), read by the CNPG Cluster's `externalClusters.legacy`.
- Not an existing credential and not derived from one. It is generated at commit A time and is a lab test value.

## 7. Next (after the post-W8 S runs)
1. Fresh `e11-backup.sh` plus the relay.
2. The Secret and role (§6).
3. Commit A (`kubectl apply --server-side -k hope-m-a`) with LM Studio at 0, then the Vault window, Postgres cutover, MinIO mirror and cutover, and Valkey Sentinel, per `docs/data-tier-ha-s-to-m.md` §2, recording each window's start/end, client errors, and row and object counts.

## 8. State
- The lab is on Profile S. Temporal has 512 shards. LM Studio is at 0. vLLM ×2 is Ready. STT ×1 is on the real engine.
- Backups: `/root/lab-backups/e11-20261121T170834Z/` on lab-srv-1 (verified, 1.2 GB) and its DB/Vault/RDB part off-cluster on lab-load (`/srv/lab-backups/e11-20261121T170834Z.tgz`, verified).

## 9. The run (2026-11-26, L-LAB; owner "Yes, run E-11" in the L-LAB session)

### 9.1 Pre-commit-A conditions
| Condition | Result |
|---|---|
| Fresh verified backup (E11-D3) | `/root/lab-backups/e11-20261126T012246Z/` on lab-srv-1: 11 474 files, `sha256sum -c` all OK. pg_dump `hope` 34 MB, `temporal`, `temporal_visibility`, `mlflow`, globals, 155 row-count lines; Vault file store tar; Valkey RDB 14.7 MB (DBSIZE 13 518); mirrors `hope-backups` 11 309/11 309 objects (1.1 GiB; 5 failed passes on port-forward timeouts, then a resume pass set, `w7/e11/mirror-resume.sh`), `hope-audio` 107/107. Off-cluster: the DB/Vault/RDB part relayed in 700 KB parts through the guest agents (`w7/e11/relay.sh`) to lab-load `/srv/lab-backups/e11-20261126T012246Z.tgz`, **sha256 `25e8823b…` identical** at source, host and lab-load; relay copies removed |
| Headroom (RAM, disk) | New requests ≈ 14.5 GiB (CNPG 3 × 2 Gi, silo-ha 4 × 1 Gi, Vault 3, Temporal 4 roles × 2) against free allocatable 16 / 17 / 7.7 GiB on lab-cpu-1/2/4 (lab-cpu-3: 1.3 GiB, takes only its pinned silo-ha pod). Host: 40 GiB available. local-lvm 84.3 % before (gate 86.5 %), 84.9 % after commit A. medisk images are **fully allocated** (`qemu-img` actual = virtual for VMs 620–623), so silo-ha writes add nothing on `/mnt/medish`; silo-ha capacity 4 drives of 38–59 GB free against 25 GiB of data. **Fits** |
| Seal Vault | lab-load `10.10.1.80:8200` unsealed, health 200; transit token period 32 d, expires 2026-12-23, test encrypt OK |
| LM Studio (E11-D5) | scaled 1 → 0 at 02:11:54Z (it had come back since 11-22) |
| Postgres §3 (E11-D4, owner-approved) | Secret `hope-pg-migration-source` (`password`, `openssl rand`, kept in `/root/lab-secrets`), role `streaming_source` REPLICATION LOGIN, `pg_hba` lines 129–130, `wal_keep_size` 8GB (a same-session `show` reads 0 before the reload lands; a new session reads 8GB) |

### 9.2 Commit A: what was applied, and why not the whole render
- **Defect 1 (fixed, deployment 06d6eb7): CNPG refuses `imageName` with a bare digest** ("Can't use just the image sha as we can't detect upgrades") and a non-numeric tag (`pg18`: "invalid version tag"). Now `timescale/timescaledb-ha:18.4@sha256:4e57…` (the digest unchanged; 18.4 / TimescaleDB 2.29.2 read from the S server).
- **Defect 2 (fixed, 06d6eb7): the lab's `hope-m-a` was `../hope-m` + migrations**, so commit A carried profile-m's `redis-ha/clients`:
  - `REDIS_MODE=sentinel` + Sentinel endpoints in the platform ConfigMap for every client, pointing them at an **empty** Sentinel set;
  - a `$patch: delete` of the live `hope-redis` StatefulSet and Service (Argo prune would delete the Redis in use);
  - plus the gateway KEDA ScaledObject.
  Rebuilt as the plan says: `profile-s` + `data-tier-ha` + `lab-app` + the two migrations (hope-m's component order) + the seal and silo-ha patches. Its delta against `hope-s` is **22 new + 7 changed objects**, no Redis change.
- **Lab drift:** the live lab is ahead of the repo render (images sha-6dee185f, E-16 Prometheus config and alert rules, HPA pins, STT env), so a whole-render apply would roll those back. Applied: exactly the 29-object delta (`commit-a.yaml`, sha `1aea2e5e…`), server-side, field manager `lab-w7` (the manager of the live objects: with another manager SSA keeps the old `minAvailable` next to the new `maxUnavailable` and the PDB is invalid). Jobs are left out by hand (immutable; Argo treats them as hooks).
- Server dry run of all objects except the Vault StatefulSet passed before the window. It also answers the postgres runbook §4 "verify on lab": the webhook accepts `synchronous.dataDurability: required` with `replica.enabled: true`.

### 9.3 Vault window
**Window 1 (02:14:08–02:16:58Z): ABORTED and rolled back.**
- The migrate Job failed before migrating: `error setting migration lock: open /vault/file/core/_migration…: read-only file system`. `vault operator migrate` writes a lock key into its **source**, and the runbook mounted the source read-only.
- Rolled back by runbook §7 (before §4.3): Job deleted, the S StatefulSet re-applied from its saved spec, `hope-vault-0` back on file/Shamir, unsealed by its sidecar. **Fingerprint identical** (5 mounts, 2 auth, 4 policies, transit 5 keys, 3 AppRole roles, 18 KV secrets, each hashed; `w7/e11/vault-fp.sh`).
- Vault down **170 s** (1 s probe from a harness pod, `w7/e11/vprobe.sh`). Logs: Vault errors in hope-api 82 lines, hope-checkpoint-worker 22, hope-model-publisher 22, all retryable; no restarts, no live sessions.
- **Fix (deployment 236eb09):** an init container copies the read-only S store (724 KB, 112 files) into an `emptyDir`; migrate reads the copy, so the S store is never written (a writable source would get the lock, which a failed run leaves behind). Runbook §4.1 updated, with the retry note.

**Window 2 (owner: "Yes, delete and retry"), 02:25:37–02:31:50Z: DONE.**
| Time (UTC) | Step |
|---|---|
| 02:25:37 | Leftover PVC `data-hope-vault-0` (failed attempt's raft init only) and its ConfigMap deleted; pre-window fingerprint unchanged |
| 02:25:38 | S StatefulSet orphan-deleted, pod deleted: **Vault down** |
| 02:26:09–02:26:28 | Fixed Job: copy 112/112 files, `vault-raft-migrate OK` (`vault.db` + `raft/raft.db`, root 0600 = the server's uid: the server command bypasses the entrypoint) |
| 02:27:11 | Commit A applied (29 objects, §9.2) |
| 02:27:13 | Pod 0: Raft, "entering seal migration mode … from shamir to transit", Sealed |
| 02:28:19–02:29:25 | **Runbook defect:** `vault operator unseal -migrate -` does not read stdin (it sends `-` as the key: "'key' must be a valid hex or base64 string"); `vault write sys/unseal key=- migrate=true` sends `migrate` as a string (refused). Nothing changed (progress 0) |
| 02:29:49–02:30:05 | Working form: inside the pod `read -r K; printf '{"key":"%s","migrate":true}' "$K" \| vault write sys/unseal -` (share never on argv). Progress 1/3, 2/3, then **unsealed, Seal Type transit, Recovery Seal Type shamir, HA active** |
| 02:30:05 | Probe 200 again: **Vault down 267 s** |
| 02:30:39 | 3/3 pods 2/2; `raft list-peers`: vault-0 leader, 1 and 2 follower voters; Service endpoints 3 |
| 02:30:46 | **Fingerprint identical** to before the window |
| 02:31:11–02:31:48 | Acceptance: `hope-vault-1` deleted, back Ready in 37 s, auto-unsealed, sidecar "joined … idling" |
| 02:31:49 | AppRole `hope-vault-approle` login → `transit/encrypt/hope-phi` → decrypt round trip OK |

- Not done (owner decisions, runbook §6): `hope-vault-unseal` is now the recovery keys and stays in-cluster; old PVC `hope-vault-data` kept.
- To fix in the runbook (§4.3 block): replace the `unseal -migrate -` loop with the JSON-on-stdin form above.

### 9.4 After commit A
- **CNPG:** `hope-pg-1` (designated primary, in recovery) streams from `hope-postgres-0` (`pg_stat_replication`: `hope-pg` streaming, lag 0 bytes; replay delay ~50 ms); `hope-pg-2` joining at 02:34Z. `hope-postgres-rw` still the S pod (`10.42.2.46`). `hope-minio` still the S silo.
- **SILO-HA:** 4/4 Running (lab-cpu-2/1/4/3), empty.
- **Temporal:** frontend ×2, history ×2, matching ×2, worker ×2; `cluster health` SERVING, `historyShardCount: 512`. `HarnessPingWorkflow` **COMPLETED**, result `binary/encrypted`.
  - **Defect 3 (fixed, deployment 3bb1b44):** the worker role serves no gRPC in 1.25.1 (only membership 6939 and metrics listen), so its `:grpc` probes failed for 5 min and restarted a polling worker. Probes now on `membership`; re-applied, Ready.
  - Each new history/matching/worker pod restarted once on first start (`no usable database connection found`) and then stayed up. Watch on the next roll.
- Image-pull-secret warnings (`hope-registry-creds` not found) are pre-existing lab noise; the images were already on the nodes.

### 9.5 Postgres cutover (commit B), 2026-11-26 03:10:48–03:33:59Z
- **Before:**
  - `hope-pg` 3/3 healthy at 03:10Z. Getting there needed a runbook fix, defect 4 below: `hope-pg-2` waited 30 min at join on `FATAL: role "streaming_replica" does not exist`. In a replica cluster every role comes from the source, and the S server had none.
  - Owner: "Yes, create it". `CREATE ROLE streaming_replica WITH REPLICATION LOGIN` (no password; CNPG uses TLS client certs) at 03:05:47Z, and the join went through 6 s later.
- **Commit B** = lab overlay `hope-m-b` (`hope-m-a` without `postgres-from-statefulset`). Delta: 6 objects (`commit-b.yaml`):
  - `hope-pg` without its replica and bootstrap stanzas;
  - `hope-postgres-rw`/`-ro` selecting the CNPG primary/replicas;
  - `hope-postgres` to 0;
  - pgBackRest CronJobs suspended.
  Server dry run OK. Script `w7/e11/pg-cut.sh` (gated).

| Time (UTC) | Step |
|---|---|
| 03:10:48 | Window start: 17 writer Deployments scaled to 0 (api, checkpoint-worker, guardrail, harness ×2, harness-worker ×2, mlflow, model-publisher, nlp ×2, stt ×2, stt-batch-temporal, text ×2, tts ×2, postgres-exporter, temporal roles ×2 each) |
| 03:16:10 | "Writers gone": in fact the wait loop timed out (see the correction below); client backends on S: **none** |
| 03:16:10–03:17:00 | S fingerprint, writers stopped (`w7/e11/pg-fp.sh`): hope 127 tables / 215 072 rows, temporal 36 / 1 373, temporal_visibility 3 / 72, mlflow 59 / 3 (combined `5a7e77f4…`) |
| 03:17:00 | `CHECKPOINT; pg_switch_wal()` → LSN `5/D6000000`; `hope-pg-1` replay diff **0** |
| 03:17:00–03:17:02 | `hope-postgres` scaled to 0 (point of no automatic return) |
| 03:17:02 | Commit B applied (6 objects) |
| 03:17:08 | `hope-pg-1` promoted (`pg_is_in_recovery` f); `hope-postgres-rw` = its IP; `synchronous_standby_names` = `ANY 1 (…)`; TimescaleDB 2.29.2; `_prisma_migrations` 91, last 2026-11-23 12:32 |
| 03:17:09–03:17:43 | M fingerprint **incomplete**: CNPG restarted the instances right after promotion ("Postgres needs a restart to apply some configuration changes") and **switched the primary to hope-pg-2**; `hope-pg-1` answered "the database system is shutting down". The script held: clients stayed out |
| 03:17–03:26 | `hope-pg-1` would not rejoin: `pg_rewind … permission denied for function pg_read_binary_file` (defect 5). The cluster stayed "Upgrading cluster" on 2 instances |
| 03:24:55–03:25:46 | M fingerprint on `hope-pg-2`: **identical** to S (225 tables, `5a7e77f4…`) |
| 03:26:58 | Gate passed (identical data, promoted primary, quorum standby `hope-pg-3`): **clients readmitted**; all 17 rolled out by 03:29:48 |
| 03:28:26 | Owner: "Yes, grant them". `GRANT EXECUTE` on `pg_ls_dir`, `pg_stat_file`, `pg_read_binary_file` ×2 to `streaming_replica`; `hope-pg-1` rewound; **healthy 3/3** at 03:29:28, both standbys quorum |
| 03:29:55–03:30:56 | First backup on the new path, `hope-pg-cutover` (barman-cloud plugin): **completed**; ContinuousArchiving True; `s3://hope-backups/cnpg/` 25 objects, 130 MiB |
| 03:33 | Smoke: hope-api `/health/ready` 200 healthy; `HarnessPingWorkflow` COMPLETED (`binary/encrypted`) |

- **Correction (found in the MinIO window):** the 5 min 22 s was not a drain. My wait loop counted pods by `app` label, and an old **Completed** pod `hope-mlflow-85f9f65b84-nsf22` carries that label, so the loop ran to its timeout. The writers were in fact gone within seconds, and the S check showed 0 client backends. Runbook §5 step 2 now says to count only non-Succeeded pods.
- **Downtime:** writes stopped 03:10:48 → readmitted 03:26:58 = **16 min 10 s**; API back by 03:29:48. Where the time went:
  - 5 min 22 s of my wait-loop artefact (above);
  - 50 s S fingerprint;
  - 8 s drain and promotion;
  - about 9 min waiting out CNPG's restart and switchover (stuck behind defect 5), plus a second fingerprint.
  With the runbook fixes, the same window is about 7 min: the drain, two 50 s fingerprints, and a ~1 min restart.
- **Defects found (fixed in the runbook, deployment 10205b8 and cce4278):**
  4. The replica cluster needs `streaming_replica` on the OLD server (§3).
  5. That role needs CNPG's four `pg_rewind` grants (§3), or the old primary never rejoins after the post-promotion switchover.
  6. Step 6 must wait for "Cluster in healthy state" and re-resolve the primary: CNPG restarts and may switch over right after promotion.
  7. ~~Writer drain time~~ (withdrawn: it was the Completed-pod artefact). The fix: count only non-Succeeded pods when waiting for writers.
  8. `kubectl get backup` resolves to Longhorn's kind on clusters with Longhorn; use `backups.postgresql.cnpg.io`.
  9. `kubectl create job --from=job/…` is not supported; `--from` needs a CronJob.
- Collation versions read `-` (NULL) on M; the S-side value was not captured before the stop. The physical copy uses the same image digest, so they match by construction. Not separately verified.
- **Left for later:**
  - Owner decisions: the S PVC `data-hope-postgres-0` is kept, and the `temporal_pre512` DBs came along in the copy.
  - E11-D4, after the soak: drop role `streaming_source` and Secret `hope-pg-migration-source`.
  - The smoke Job was not re-run (defect 9); the API health, the ping workflow and the readmitted services stand in for it.

### 9.6 MinIO mirror and cutover (commit C), 2026-11-26 03:36:05–03:56:30Z
- **Before:**
  - `hope-silo-ha` showed 4 drives online, 0 offline, EC:2. Both silos run `2026-09-16T00:00:00Z`.
  - The `hope-silo-ha-tls` SANs include `hope-minio` and `hope-minio.hope-v2.svc` (valid to 2027-12-23).
  - `allow-intra-platform` admits pods labelled `part-of: project-hope`, which the Job has.
- **Job copy:** an untracked copy of `out-of-band/silo-migrate.yaml`. OLD `https://hope-minio:9000`, NEW `https://hope-silo-ha:9000`, both versions `2026-09-16`, no `hostAliases`, `environment: lab`. Script `w7/e11/mcut.sh` (gated).
- **Commit C** = lab overlay `hope-m-c` (`hope-m-b` without `minio-side-by-side`). Delta: 2 objects, the `hope-minio` selector set to `app: hope-silo-ha` and `hope-silo` scaled to 0. Server dry run OK.

| Time (UTC) | Step |
|---|---|
| 03:36:05–03:42:05 | **Pass 1** online (6 min 0 s): 15 buckets, 25 GiB; `hope-models` 23 GiB / 151 = 151; 14/15 diff 0, `hope-backups` 11 790 vs 11 789 (CNPG WAL arriving live) |
| 03:43:27 | **Freeze start**: api, stt ×2, stt-worker (0), stt-batch-temporal, harness ×2, harness-worker ×2, checkpoint-worker, model-publisher, mlflow, loki, tempo scaled to 0 |
| 03:43:40 | **My error, caught:** the "strict" copy still had `STRICT: 'false'` (my `sed` did not match the quoted YAML value), and the gate keyed only on "pass OK", which a non-strict pass also prints. Script stopped before pass 2; nothing had been mirrored or switched |
| 03:44:14 | Restarted with `STRICT` "true" (set and verified in the Job) and a tighter gate: "pass OK" **and** 15 buckets listed **and** 0 differ. Replica counts kept from the first start |
| 03:44:14–03:53:08 | The same wait-loop artefact: 2 old Completed pods (`hope-mlflow-85f9f65b84-nsf22`, `loki-85cc6c67bc-jrtdc`) kept the count at 2 until timeout |
| 03:53:08–03:53:37 | **Strict pass 2 (29 s): 15/15 buckets `diff lines=0`**, `hope-backups` 11 793 = 11 793, `hope-loki-logs` 1 656 = 1 656, `=== pass OK ===`, Job STRICT=true |
| 03:53:37 | Commit C applied; old silo pod gone |
| 03:53:38 | Through `hope-minio` with TLS **verified** against the internal CA: 15 buckets, 25 GiB / 13 709 objects; put → get → rm of a test object OK. Endpoints: the 4 silo-ha pods (one was mid-update in the first read, all 4 ready at 03:56) |
| 03:53:39–03:55:36 | Writers readmitted, all Running |
| 03:56:30 | CNPG: forced `pg_switch_wal()`, segment `0000000300000005000000DE` archived to `s3://hope-backups/cnpg/hope-pg/` on **hope-silo-ha**; ContinuousArchiving True. `pg_stat_archiver` failed_count 13, the last at 03:17:42 (`00000003.history`, during the Postgres switchover), none since |

- **Freeze:** 03:43:27 → 03:55:36 = **12 min 9 s**. Without the wait artefact (8 min 54 s) and my stopped start (47 s): about **2 min 28 s** (strict pass 29 s, switch 1 s, verification 2 s, readmission 1 min 57 s).
- **Defects (runbook fixed, deployment a9bb0d4):**
  10. The silo image has no `grep` (the §5 verify ran it inside the pod); filter outside `kubectl exec`.
  11. `stt-batch-temporal` writes recordings and was missing from the freeze list.
  12. The writer wait must skip Completed pods (shared with the Postgres runbook).
- **Not done here (runbook §5 step 5 smoke):** "upload a recording, play it back, open an MLflow artefact" was not run end to end. The TLS-verified put/get through `hope-minio` and the readmitted services (no errors) stand in for it. An STT session through the platform comes with the Valkey step's live session.
- **Kept:** old StatefulSet `hope-silo` at 0, its volume `data-hope-silo-0` (`medisk-silo-s`, 25 GiB on VM 621's medisk disk). Job and ConfigMap `hope-silo-migrate` expire with the Job TTL (24 h).

### 9.7 Valkey (redis-ha), 2026-11-26 04:00:09–04:40:36Z — ROLLED BACK
The component README wins over the runbook: copy keys, not `REPLICAOF` (Sentinel would fail a replicating primary over).
- **Prerequisites present** (W6 prep): Secret `hope-valkey-auth` (`default` = hope-secrets `REDIS_PASS`, `sentinel` = `REDIS_SENTINEL_PASS`, compared by hash, both equal).
- **Step 1** (lab overlay `hope-m-v1` = `hope-m-c` + `components/redis-ha` + profile-m's local-strict patch; 12 new objects, 0 changed):
  - `hope-valkey` ×3 (Valkey 9.1.3) and `hope-valkey-sentinel` ×3, one per node;
  - `SENTINEL get-master-addr-by-name hope` → `hope-valkey-0`, 2 replicas, 2 other Sentinels, quorum 2;
  - `INFO replication`: 1 master + 2 slaves, links up, empty.
  - Sentinel commands need `--user sentinel` (an ACL user); the password alone is refused.
- **Window** (`w7/e11/vk-cut.sh`):

| Time (UTC) | Step |
|---|---|
| 04:07:52 | 14 Redis clients (every Deployment reading the platform ConfigMap, minus vLLM) scaled to 0 |
| 04:08:30 | All gone (wait now counts only non-Succeeded pods); 2 connections left on `hope-redis` (exporter + probe) |
| 04:08:31–04:08:38 | Sentinel primary resolved (`hope-valkey-0`); **copy:** `MIGRATE … COPY REPLACE AUTH … KEYS` in batches of 200 from `hope-redis-0`: 13 440 keys, 68/68 batches OK, **1 s** |
| 04:08:38–04:08:49 | Fingerprint (`w7/e11/vk-fp.sh`: per key type, length, TTL flag; target read from the source pod). Try 1 differed (TTL keys expiring between the two reads); try 2 **identical**: hash 2 947, list 6, stream 858 (41 722 entries), string 9 611, zset 6, 12 519 with TTL, sha `261ad685…` |
| 04:08:49 | Switch: new ConfigMap `hope-platform-config-d55g8d5mmg` (`REDIS_MODE=sentinel`, the 3 Sentinel endpoints, `REDIS_SENTINEL_NAME=hope`), exporter on Sentinel, +26379 on 7 egress policies; the 14 Deployments patched **only** in their ConfigMap reference (lab images kept) |
| 04:08:54 | Readmitted in Sentinel mode |
| 04:08:54–04:34:22 | **api, guardrail, stt, stt-batch-temporal, text never Ready.** ioredis: `All sentinels are unreachable … WRONGPASS invalid username-password pair`; redis-py: `MasterNotFoundError: No master found for 'hope'`. The script waited its 300 s per Deployment before reporting |
| 04:35:26 | Diagnosis read from the logs; rollback started 04:35:59 |
| 04:35:59–04:39:54 | **Rollback** (README): the 14 references back to `hope-platform-config-2bffg4tfb2`, exporter back to `redis://hope-redis:6379` / `REDIS_PASS`. All 14 Running, 27 connections on `hope-redis` (every BullMQ queue), api ready **200** |
| 04:40:36 | Sentinel `ACL LIST`: `user default off …`, `user sentinel on … +@all`. Valkey keys 13 422 (TTL expiry only); no client wrote to it |

- **Root cause (contract mismatch, not data):**
  - The redis-ha chart creates one Sentinel ACL user, `sentinel`, and turns `default` off.
  - The W1 connection spec (dev-2.3 `redis-connection-spec.ts`; `hope_env/redis_connection.py`) passes only `sentinelPassword` / `sentinel_kwargs["password"]` and no username, so every client authenticates to Sentinel as `default` and is refused.
  - The component README's client contract lists `REDIS_SENTINEL_PASS` and no username.
  - Render checks could not catch it; only a live client could.
- **Fix options (owner / L-W6 decision; nothing changed yet):**
  - **(a) chart:** also enable Sentinel's `default` user with the Sentinel password (`user default on >… +@all`, or `requirepass` in sentinel.conf). Deployment-repo only, testable on the lab at once; but it gives the password-only path every Sentinel command.
  - **(b) client spec:** a `REDIS_SENTINEL_USERNAME` (default `sentinel`) passed as ioredis `sentinelUsername` and redis-py `sentinel_kwargs["username"]`. Least privilege, but needs an app build and a lab image roll.
  - **(c)** a narrower Sentinel ACL user for clients (`+sentinel|get-master-addr-by-name +sentinel|sentinels +subscribe …`) plus (b).
- **Outage:** clients stopped 04:07:52 → back 04:39:54 = **32 min**. Of that, 25 min 28 s was the script waiting 300 s for each of five Deployments that would never become Ready. **Script defect:** the readmit step must fail fast on the first client that is not Ready in about 60 s and roll back.
- **Left in place, harmless (nothing reads them):** ConfigMap `hope-platform-config-d55g8d5mmg`, the 7 egress policies with 26379, the `hope-valkey` set with the 04:08 copy. `hope-redis` never stopped.
- **Pending with the Valkey re-run:** `lab-settings.sh m` (durability `replica`), scaling `hope-redis` to 0, and the live STT session (with the MinIO app check the orchestrator asked for).

### 9.8 MinIO app check (orchestrator), 2026-11-26 05:13–05:38Z — Postgres and MinIO on M, Valkey on S
- **Session:** one real-ASR session (`realasr-wrap.sh`: ENGINE-CHECK PASS, vLLM +64 requests; synthetic engine restored): `01a21648-5786-7f9d-aaa0-25310d2fad1d`, 90 s of speech-0.wav, 1 126 frames, 0 unacked, 0 resumes. `TranscriptionJob` COMPLETED, its row on the CNPG primary.
- **On hope-silo-ha** (listed through `hope-minio`, TLS verified): `hope-recordings-arcaai/2026/11/26/streams/01a21648…/`, **8 objects, 7.3 MiB**:
  - 4 processed PCM chunks (121 + 786 + 772 + 630 KiB);
  - `processed/complete.wav` 2.3 MiB and `raw/complete.wav` 2.7 MiB;
  - `transcript.json` 2.7 KiB and `metadata.json` 422 B.
- **Playback through the API: not done.** The only playback routes are `GET /consultations/{id}/recording` (and the admin history one) and `/media/{mediaId}`. The probe streams without a consultation (`consultationId` and `mediaId` null on the job), so there is nothing to play back through the API. Closing it needs a consultation-bound session driver (create, start, stream, stop); none exists in `/opt/loadgen`.
- **MLflow artefact:** MLflow has no runs or artefacts on the lab (Default experiment, 0 runs; `mlflow` bucket empty since before the cutover). Tested instead with a throwaway run:
  - PUT `e11-check.txt` through the MLflow artefact proxy;
  - `artifacts/list` shows it, and GET returns the content;
  - the object is in `mlflow/artifacts/0/<run>/` on silo-ha.
  Then removed and the run deleted.
- **Cleanup:** the session's 8 objects deleted (standing rule), and the MLflow test artefact and run removed.

### 9.9 Valkey window 2, 2026-11-26 06:32:45–06:41:50Z — ABORTED at the gate, no switch

**Setup.** All clients rolled to `sha-e8ca4e26` first (Ready on S, api 200), with the deployment cherry-pick of `a62c235` (fix (b): `REDIS_SENTINEL_USERNAME=sentinel` in the new platform ConfigMap `hope-platform-config-d5h5gck2g5`; the exporter gets `REDIS_USER=sentinel`). `w7/e11/vk-cut.sh` now readmits fail-fast: 90 s per client, then automatic rollback by `vk-rb.sh`. local-lvm 85.05 % at the start.

**Procedure and process.**
| Time (UTC) | Step |
|---|---|
| 06:32:47 | Window start; 14 client Deployments scaled to 0 |
| 06:33:27 | Clients stopped (0 live pods). 4 connections left on `hope-redis` (exporter, probes) |
| 06:33:28 | Sentinel primary `hope-valkey-0`; MIGRATE COPY REPLACE, 13 491 keys in 68 batches, all OK, 1 s |
| 06:33:35 / 06:33:46 | Fingerprints differ on try 1 and try 2 |
| 06:33:51 | **GATE FAIL**, rollback before the ConfigMap switch (step 4): clients scaled back on the OLD ConfigMap |
| 06:40:08 | `hope-nlp` not rolled out within the 300 s restore wait (it came up after) |
| 06:41:49 | Clients readmitted, `VKCUT-ABORTED` |

**Results.**
| Fingerprint | hash | list | stream | string | with-ttl | other |
|---|---|---|---|---|---|---|
| source (hope-redis) | 2 952 / 95 048 | 8 / 571 | 864 / 42 006 | 9 653 / 1 012 960 | 12 567 | zset 7 / 21 |
| target (hope-valkey-0) | 2 953 / 95 055 | 8 / 571 | 864 / 42 006 | 9 650 / 1 012 958 | 12 565 | zset 7 / 21, `none` 1 |

A read-only key diff after the abort (prefixes only): **only on the target**, 2 × `bull:{AiUsageOutboxDrain}` hashes, no TTL — BullMQ keys written while the clients ran briefly on Valkey in window 1. MIGRATE REPLACE overwrites keys that exist on both sides, but never removes a target-only key. **Only on the source**: rate-limit/lease keys (`{<hash>:default}`, `stt:worker`, `vllm:residency`, `hope:platform`) with TTLs under 60 s, plus 3 `{stt:admission}` keys written since. The `none` entry is a key that expired between the target's SCAN and its TYPE.

After the abort: every client on `hope-platform-config-2bffg4tfb2`, available = desired; api health 200; local-lvm 85.46 %. Sessions affected: none was running (lab, no load). The S data was not touched.

**Analysis.** The copy itself works (both windows: 1 s). The gate is right to refuse. It caught two defects in the procedure, not data loss:
1. **The target is not emptied before the copy.** Any window after a failed one inherits its writes.
2. **The gate compares two scans taken seconds apart**, while keys with short TTLs still expire on the stopped source and on the target. With clients stopped, the drift can only be expiry, but the gate cannot tell expiry from loss.

**Findings → guide (proposed; need the owner before window 3).**
- (a) Empty the target before MIGRATE: `FLUSHALL` on the Valkey primary after the clients stop and before the copy (lab test data only; it deletes data on the new store, so it needs the owner's word).
- (b) Gate on keys that should survive: fingerprint only keys with no TTL or a TTL above the window length (e.g. PTTL > 300 000 ms or -1), from ONE key list scanned once on the source; report short-TTL keys as a count.
- (c) The 300 s restore wait still dominates the outage (6 min of 9): the restore should use the same 90 s fail-fast wait and report the laggard, not block.

**Caveats.** Key names were not printed (prefixes only). The source kept changing after the clients came back, so the post-abort diff shows today's TTL keys, not exactly those from 06:33.

### 9.10 Valkey window 3, the vLLM pools and the live session, 2026-11-26 06:47:50–07:12Z — DONE

**Setup.** Three fixes from §9.9, approved by the owner ("Yes, flush and re-run"), all in deployment a7c23a3:
- `vk-cut.sh` runs `FLUSHALL SYNC` on the Valkey primary after the clients stop and before MIGRATE.
- Gate v2, `w7/e11/vk-gate.sh`, scans the source once and compares TYPE, length and TTL flag only for keys with PTTL -1 or above 300 s. It counts the short-TTL keys and also requires that the target holds no long-lived key the source lacks.
- The restore path uses the same 90 s fail-fast budget as readmit.

A dry run of the gate before the window failed as expected on the 2 window-1 BullMQ keys (37 short-TTL keys skipped).

**Procedure and process.**
| Time (UTC) | Step |
|---|---|
| 06:47:51 | Window start; 14 client Deployments scaled to 0 |
| 06:48:30 | Clients stopped |
| 06:48:31 | Target flushed: dbsize 13 478 → 0 |
| 06:48:31–38 | MIGRATE 13 489 keys, 68 batches OK, 1 s; gate v2 **GATE-OK** on try 1 |
| 06:48:38–43 | New platform ConfigMap, exporter, 7 egress netpols; 14 Deployments repointed |
| 06:49:57 | **All clients Ready in 71 s**: client outage 06:47:51–06:49:57 = **2 min 6 s** |
| 06:50:17 | `VKCUT-SWITCHED`. On the Valkey primary: 167 ioredis, 92 hope-bullmq, 34 hope-cache, 24 redis-py, 19 STT transcript subscribers, 3 Sentinels |
| 06:5x | Durability: 2 replicas online lag 0, `min-replicas-to-write 1`, AOF on ×3, `WAITAOF 1 1` → `1 2`; `lab-settings.sh m`: `sttStreaming.audioDurabilityLevel` none → **replica** (SYSTEM, v3) |
| 06:56:50–07:00:53 | Live session (`realasr-wrap e11vk`), below |
| 07:07:43–07:11:24 | vLLM pools to Sentinel: gpu0 Ready 07:09:29, then gpu1 07:11:24 |
| 07:12 | hope-redis scaled 1 → 0; PVC `data-hope-redis-0` Bound, kept |

**Results.**
| Check | Result |
|---|---|
| Gate v2 | 13 489 source keys; 13 476 compared; 11 short-TTL skipped; 2 expired during the scan; both sides `stream 864/41 956, hash 2 952/95 048, string 9 645/998 370, list 8/571, zset 7/23, with-ttl 12 560`, sha `4ad9f024cc405ef2`; 0 target-only keys |
| Live session on M | `e11-lab-clinician`, consultation `01a21675-13c5…` (reused), session `01a216a4-9320-70cd-a721-90a320994cdf`: 751 frames, 12 live finals, stop `finalTranscript complete`; **ENGINE-CHECK PASS** (+43 vLLM requests). This session's part, through its presigned URL (`admin.hope.invalid`): HTTP 200, **155 085 B fetched = 155 085 B stored on silo-ha**, header `OggS` → **PB-PASS**. The two earlier parts of the reused consultation answer 404: their objects were deleted in the dry-run cleanups (not judged) |
| vLLM after the roll | Heartbeat keys `vllm:residency:asr:<pod>` for both new pods on the Valkey primary, 0 on hope-redis; each vLLM pod holds 2 connections on Valkey and 0 on hope-redis |
| hope-redis before scale-down | 0 clients left |
| After | Every Deployment available; api health 200 |
| Cleanup (standing rule) | `hope-recordings-arcaai/2026/11/26/`: 9 objects, 5.3 MiB, this session only; bucket 0 |

**Analysis.**
- **The copy and the gate now work together.** Emptying the target makes the copy exact, and gate v2 compares what must survive without counting expiry as loss.
- **The outage fell from 32 min (window 1) and 9 min (window 2) to 2 min 6 s.** Readmit (71 s) was most of it; the key copy took 1 s.
- The live session ran on every M store together: Postgres CNPG, silo-ha, Valkey Sentinel at durability replica, and Vault Raft.

**Runbook defect 13: the vLLM pools render outside the redis-ha component.**
- `vk-cut.sh` listed the clients as every Deployment that reads the platform ConfigMap, minus `hope-vllm*`, so both ASR pools stayed on hope-redis after the switch.
- Effect: their residency heartbeats and the effective-config invalidation pub/sub were split from api and STT. Transcription itself was unaffected (STT calls vLLM over HTTP).
- `apps/vllm` does support Sentinel (its clients come from `hope_env.create_redis(redis_spec_from_env(...))`, `effective_config.py:259`, `residency_heartbeat.py:191`). The gap was deployment wiring, fixed in deployment 04a5163 (lab cherry-pick 393f75a): `vllm-pool` takes `REDIS_SENTINEL_PASS` (optional) and egress on 26379, and the redis-ha README now has the cutover step for the pools.
- On the lab, `vllm-lab` now names the switched ConfigMap and the live sha-e8ca4e26 vLLM digest (the pin was stale at sha-b8eb99e5; no image pull was needed). The pools roll one at a time (maxSurge 0, one GPU each), so ASR keeps serving.

**Findings → guide.**
- Empty the target before the copy.
- Gate on long-lived keys from one source scan.
- Restore with the same fail-fast budget as readmit.
- Move every Redis client, the vLLM pools included, in the same window, or as a follow-up roll before hope-redis is scaled down. Check CLIENT LIST on hope-redis is empty before the scale-down.

**Caveats.**
- The vLLM pools ran split for 21 min (06:50–07:11) while the other clients were on Valkey.
- The live session ran before the vLLM roll.
- local-lvm read **86.87 %** at 07:11Z, up from 85.46 % at 06:43Z, with no image pulled by this lane. The growth is not attributed yet: the largest thin volumes at 07:12Z were vm-200-disk-2 (dev, not touched), vm-402, vm-411 (runner, 121 GB) and vm-620 (lab-cpu-1, 57 GB).


## Scripts and how to reproduce
- Scripts and operator steps: hope-v2-deployment: `deployment/k8s/overlays/lab-multinode/w7/e11/README.md`.
- Entry scripts (on lab-srv-1, from `/root/e11/`): `e11-backup.sh` (backup), `pg-cut.sh` (Postgres), `mcut.sh` (MinIO), `vk-cut.sh` (Valkey; rollback `vk-rb.sh`, gate `vk-gate.sh`); `relay.sh` runs on pve-node1.
- Raw data: none; evidence is inline above (logs stayed in `/root/e11/` on lab-srv-1).

# E-11 — data tier Profile S to Profile M migration on the lab

## Summary
- Tests the runbook `docs/data-tier-ha-s-to-m.md` end to end on the lab: Vault file to Raft, Postgres StatefulSet to CNPG `hope-pg`, MinIO `hope-silo` to 4-drive EC:2 `hope-silo-ha`, Valkey `hope-redis` to Sentinel `hope-valkey`.
- Verdict (2026-11-26): all four windows DONE on M after rollbacks/aborts of Vault window 1, Valkey window 1 (rolled back) and window 2 (aborted at the gate). Fingerprints identical for Vault, Postgres, MinIO, Valkey.
- Result doc: hope-v2: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/E-11-s-to-m-migration.md`. No raw dir (evidence is inline in the doc; see the Runs section).
- Most scripts run on lab-srv-1 from `/root/e11/` (the run's working dir) and are applied by hand per window.

## What it tests and the pass bars
- Targets from the result doc: Postgres write outage **< 5 min** (measured 16 min 10 s, 5 min 22 s of it a wait-loop artefact); MinIO write freeze **< 10 min** (measured 12 min 9 s; work itself 2 min 28 s).
- Pass criteria used per window: Vault fingerprint identical before/after (5 mounts, 2 auth, 4 policies, transit 5 keys, 3 AppRole roles, 18 KV secrets); Postgres fingerprint identical (225 tables, 216 520 rows, combined `5a7e77f4...`); MinIO strict pass 15/15 buckets `diff lines=0`; Valkey gate v2 identical on long-lived keys with 0 long-lived target-only keys, all clients Ready within 90 s.
- Other numeric bars are not recorded in the result doc beyond the above.

## Files
All files are in this folder. "Runs on" lists where the operator executes the script.

| File | Purpose | Inputs / args / env vars | Runs on |
|---|---|---|---|
| `e11-backup.sh` | Backup of the S data tier: `pg_dump -Fc` of hope, temporal, temporal_visibility, mlflow, globals, row counts; Vault file-store tar; Valkey RDB + DBSIZE; `mc mirror` (silo image's own `mcli`, via port-forward, creds from Secret `hope-minio-root` into `MC_HOST_*`) of the buckets; SHA256SUMS + timings.txt | `e11-backup.sh [buckets...]` (default `hope-backups hope-audio`). Writes `/root/lab-backups/e11-<UTC>/` | lab-srv-1 (VM 610), as a systemd unit |
| `mirror-resume.sh` | Resume the incremental mirror of one bucket into an existing backup dir (up to 20 passes), recompute SHA256SUMS | `mirror-resume.sh <backup dir> <bucket>`; reads `/root/lab-backups/.mcli`, Secret `hope-minio-root` | lab-srv-1 |
| `relay.sh` | E11-D3 off-cluster copy: DB/Vault/RDB part of a backup tarred on lab-srv-1, relayed in 700 KB parts through the guest agents to lab-load `/srv/lab-backups/<name>.tgz`, sha256 per part and end to end, relay copies removed | Hardcoded backup name `B=e11-20261126T012246Z` (edit for another backup); calls `/root/gx.sh` (610, 630) and `/root/push.sh 630` | pve-node1 |
| `pg-prep.sh` | Postgres runbook §3 on the S server: Secret `hope-pg-migration-source` (random value kept only in `/root/lab-secrets/hope-pg-migration-source.password`), role `streaming_source`, two `pg_hba` lines, `wal_keep_size` 8GB + reload. Idempotent | none; kubectl on hope-v2 | lab-srv-1 |
| `vault-fp.sh` | Vault fingerprint (hashes of mounts, auth, policies, transit keys, AppRole roles, every KV secret; counts). Root token goes via stdin into the pod from Secret `hope-vault-init`; nothing secret printed | `vault-fp.sh [pod=hope-vault-0]` | lab-srv-1 |
| `vprobe.sh` | Vault window probe: once a second HTTP status of `hope-vault:8200/v1/sys/health?standbyok=true` from inside a `hope-harness` pod, for up to 5400 s | none; writes `/root/e11/vault-probe.txt` | lab-srv-1 (runs inside a harness pod) |
| `pg-fp.sh` | Postgres fingerprint: per user table exact row count and order-independent md5, per-DB totals and a combined hash (databases hope, temporal, temporal_visibility, mlflow) | `pg-fp.sh <pod> <container> <outfile>` | lab-srv-1 |
| `pg-cut.sh` | Postgres cutover (runbook §5, commit B): scale 17 writer Deployments to 0, S fingerprint, `CHECKPOINT; pg_switch_wal()`, replay gate on `hope-pg-1`, stop `hope-postgres`, apply `/root/e11/commit-b.yaml`, promote check, M fingerprint compare, readmit on identical, else HOLD. Aborts and restores before the old server stops if replay does not reach the drained LSN | needs `/root/e11/{pg-fp.sh,commit-b.yaml}`; writes `/root/e11/pg-cut.log`, `pg-replicas.before`, `pg-fp-{S,M}.txt` | lab-srv-1 |
| `mcut.sh` | MinIO cutover (runbook §5, commit C): freeze 11 writers, strict pass 2 Job `hope-silo-migrate` from `/root/e11/silo-migrate.s2m.strict.yaml`, gate (Job succeeded, `=== pass OK`, 0 differing buckets, >= 15 buckets), apply `/root/e11/commit-c.yaml`, verify through `hope-minio` with mc, readmit, wait for CNPG ContinuousArchiving | needs `/root/e11/{silo-migrate.s2m.strict.yaml,commit-c.yaml}`; writes `/root/e11/minio.log`, `minio-replicas.before`, `minio-pass2.txt` | lab-srv-1 |
| `vk-cut.sh` | Valkey window: stop 14 Redis clients, `FLUSHALL SYNC` on the Sentinel primary (window 3 onwards), `MIGRATE COPY REPLACE` of every key in batches of 200, gate v2, apply `/root/e11/v2-small.yaml` (new ConfigMap `hope-platform-config-d5h5gck2g5`, exporter, egress 26379), repoint each client's ConfigMap reference, readmit with fail-fast (`READY_S`, default 90 s) and automatic rollback via `vk-rb.sh` | env `READY_S` (90); needs `/root/e11/{vk-gate.sh,vk-rb.sh,v2-small.yaml}`; writes `/root/e11/valkey.log`, `valkey-replicas.before`. The client list excludes `hope-vllm*` (D-10) | lab-srv-1 |
| `vk-gate.sh` | Gate v2: one source key list, compare TYPE + length + TTL flag only for keys with PTTL -1 or > `MIN_TTL_MS`, count short-TTL keys, require 0 long-lived target-only keys; last line `GATE-OK` / `GATE-FAIL` | `vk-gate.sh <target host>`; env `MIN_TTL_MS` (300000) | lab-srv-1 (runs inside `hope-redis-0`) |
| `vk-fp.sh` | Valkey fingerprint (older gate, windows 1 and 2): per key type + length + TTL flag, per-type counts, sha | `vk-fp.sh <pod> <container> <password env var> [target host]` | lab-srv-1 |
| `vk-rb.sh` | Valkey rollback: every client's ConfigMap reference back to `hope-platform-config-2bffg4tfb2`, exporter back on `hope-redis`; prints `VKRB-DONE` | needs `/root/e11/valkey-replicas.before`; log `/root/e11/valkey.log` | lab-srv-1 |
| `storage-pub.sh` | Set the platform-default storage `publicEndpoint` to `http://admin.hope.invalid` (or `revert`, or `show`) as the bootstrap super admin through a `kubectl port-forward` to `hope-api`; reads credentials from `/root/lab-secrets/values.env` (path only) | `storage-pub.sh set\|revert\|show`; saves the row to `/root/e11/storage-platform-before.json` | lab-srv-1 |
| `pb-verify.sh` | Playback check: every presigned part of this run's session fetched by `consult-playback.mjs` must match the object size on silo-ha and carry an audio header; prints `PB-PASS` / `PB-FAIL` | `pb-verify.sh <playback.json on lab-load>`; calls `/root/gx.sh 630` and `610` | pve-node1 |

Shared helpers outside this folder: `bootstrap/pve/gx.sh` (installed as `/root/gx.sh`), `/root/push.sh`, `w7/w9/realasr-wrap.sh` and `e4-run.sh` (live sessions), `bootstrap/guest/lab-e11-clinician.sh` and `lab-e11-clinician-remove.sh` (test identity, not in this folder), `bootstrap/guest/lab-settings.sh m` (durability replica).

## How to run
Order as recorded in the result doc (2026-11-22 prep, 2026-11-26 run; approval: the owner's "Yes, run E-11" in the L-LAB session, plus the per-step owner words below).
1. Gate: `local-lvm` < 86.5 % (`pvesm status` on pve-node1); LM Studio scaled to 0 (E11-D5); seal Vault on lab-load unsealed.
2. Backup: `e11-backup.sh` on lab-srv-1 as a systemd unit; `mirror-resume.sh` if a bucket pass fails; `sha256sum -c SHA256SUMS`. Relay: `relay.sh` on pve-node1 (set `B`).
3. Postgres §3: `pg-prep.sh` (approval: owner-approved in the L-LAB session).
4. Commit A: `kubectl apply --server-side --field-manager=lab-w7 -f commit-a.yaml` (the 29-object delta, not the whole render), Jobs left out by hand.
5. Vault window: the runbook §4 Job `vault-raft-migrate`, `vault-fp.sh` before/after, `vprobe.sh` in the background. Window 2 needed "Yes, delete and retry".
6. Postgres window: `pg-fp.sh` is called by `pg-cut.sh`; approvals "Yes, create it" (role `streaming_replica`) and "Yes, grant them" (four `pg_rewind` grants) during the window.
7. MinIO: pass 1 online (Job `hope-silo-migrate`), then `mcut.sh`.
8. Valkey: apply the redis-ha overlay, then `vk-cut.sh`; window 3 approval "Yes, flush and re-run".
9. App checks: `storage-pub.sh set`, a live session through `realasr-wrap.sh`, `pb-verify.sh <playback.json>`; later `storage-pub.sh revert`.
10. Pull: results are the doc's inline evidence; per-window logs are in `/root/e11/*.log` on lab-srv-1 (no raw dir was pulled).

## Outputs and where results land
- lab-srv-1: `/root/lab-backups/e11-<UTC>/` (e11-20261121T170834Z rehearsal; e11-20261126T012246Z fresh), `/root/e11/{pg-cut.log,minio.log,valkey.log,vault-probe.txt,pg-fp-S.txt,pg-fp-M.txt,vk-gate.txt,*.before}`; secrets only under `/root/lab-secrets/` (path only).
- lab-load: `/srv/lab-backups/e11-20261121T170834Z.tgz`, `/srv/lab-backups/e11-20261126T012246Z.tgz` (mode 600).
- hope-v2: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/E-11-s-to-m-migration.md`. Raw dir: none.

## Cleanup and restore
- Each cut script restores replicas from its `*.before` file on a gate fail (`pg-cut.sh` before the old server stops, `mcut.sh` before commit C, `vk-cut.sh` via `vk-rb.sh`).
- Kept by owner decision: S Postgres PVC `data-hope-postgres-0` (owner decision, kept), Vault PVC `hope-vault-data` (E11-D8), `temporal_pre512` DBs (E11-D9), old silo volume `data-hope-silo-0`, Secret `hope-vault-init` and its root token (E11-D10).
- Done: `hope-redis` scaled to 0 with its PVC kept (2026-11-26 07:12Z); recording objects of each test session deleted; MLflow test run removed; lab clinician and consent removed (2026-11-26T07:16:51Z); E11-D4 role `streaming_source` and Secret `hope-pg-migration-source` dropped 2026-11-27T07:38Z (user's word "Yes, drop both"); recovery keys copied off-cluster and Secret `hope-vault-unseal` deleted 2026-11-26 07:21Z (E11-D7).
- `storage-pub.sh revert` restores `publicEndpoint` (LAB-DRIFT 2026-11-26T06:13Z set it for the playback checks).
- Lab prune plus `fstrim` after each run applies.

## Runs
| Run | Date (UTC) | Verdict | Note |
|---|---|---|---|
| Prep: render check, backup rehearsal, Temporal 4 to 512 rebuild | 2026-11-21/22 | DONE | `historyShardCount: 512`; backup 5772 files sha OK; E11-D2 approved |
| Vault window 1 | 2026-11-26 02:14:08-02:16:58 | ABORTED, rolled back | Job could not write the migration lock into the read-only source; down 170 s |
| Vault window 2 | 2026-11-26 02:25:37-02:31:50 | PASS | Raft + transit auto-unseal, 3 voters, down 267 s, fingerprint identical |
| Postgres cutover (commit B) | 2026-11-26 03:10:48-03:33:59 | PASS | write outage 16 min 10 s vs target < 5 min; fingerprint identical |
| MinIO cutover (commit C) | 2026-11-26 03:36:05-03:56:30 | PASS | strict pass 15/15 diff 0; freeze 12 min 9 s vs < 10 min |
| Valkey window 1 | 2026-11-26 04:00:09-04:40:36 | ROLLED BACK | clients refused by Sentinel (`default` user off); 32 min client outage |
| MinIO app check | 2026-11-26 05:13-05:38 | PASS (storage); playback not done | 8 objects on silo-ha; MLflow artefact round trip OK |
| Valkey window 2 | 2026-11-26 06:32:45-06:41:50 | ABORTED at the gate | target not flushed, 2 window-1 keys; no switch |
| Valkey window 3 | 2026-11-26 06:47:50-07:12 | PASS | outage 2 min 6 s; PB-PASS; vLLM pools moved after (D-10) |

## Known script bugs and deviations
- D-1: Vault migrate Job mounted the source read-only; `vault operator migrate` writes a lock there. Fixed (deployment 236eb09: init container copies the store).
- D-2: `vault operator unseal -migrate -` does not read stdin; use `vault write sys/unseal -` with JSON on stdin. Runbook fix still listed as to do in §9.3.
- D-3: Postgres wait loop counted old Completed pods by `app` label (timed out, 5 min 22 s artefact); same in `mcut.sh`. Runbook now counts non-Succeeded pods; `vk-cut.sh` uses `live()` with that filter. `pg-cut.sh` and `mcut.sh` in this folder still count by label only (not recorded as changed).
- D-4: replica cluster needs `streaming_replica` on the old server plus four `pg_rewind` grants (runbook fixed, deployment 10205b8 / cce4278); CNPG restarts and may switch over right after promotion (step 6 must wait for healthy). `kubectl get backup` resolves to Longhorn: use `backups.postgresql.cnpg.io`; `kubectl create job --from=job/...` unsupported.
- D-5: `mcut.sh` first start used the non-strict Job copy (`STRICT: 'false'`) and the gate keyed only on "pass OK"; stopped before pass 2, restarted with a tighter gate (pass OK + 15 buckets + 0 differ). Fixed in the script.
- D-6: silo image has no `grep`/`tar`/`find`; filter outside `kubectl exec`; `stt-batch-temporal` was missing from the freeze list (deployment a9bb0d4).
- D-7: Valkey window 1: Sentinel ACL user mismatch (client sends no username). Fixed by client fix (b) `REDIS_SENTINEL_USERNAME=sentinel` (deployment cherry-pick `a62c235`), image sha-e8ca4e26.
- D-8: `vk-cut.sh` readmit waited 300 s per Deployment (25 min 28 s lost); now fail fast 90 s with `vk-rb.sh` rollback. Fixed.
- D-9: Valkey window 2 abort: target not emptied before copy, and the gate compared two scans with expiring TTL keys. Fixed in window 3 (`FLUSHALL SYNC`, `vk-gate.sh` gate v2, owner "Yes, flush and re-run"). `vk-fp.sh` is the superseded gate.
- D-10: `vk-cut.sh` excludes `hope-vllm*` (defect 13): both ASR pools stayed on `hope-redis` after the switch; fixed in deployment wiring (04a5163) and moved by hand after the window.
- D-11: Postgres collation versions on M read `-` (not captured on S); not separately verified. The MinIO and playback "upload, play back, open an MLflow artefact" smoke was not run end to end through the API (no consultation-bound driver at that time; closed later in window 3, PB-PASS).
- D-12: `relay.sh` has the backup name hardcoded; parts must stay <= 1 MB (a 6 MB part came back truncated through the guest agent).

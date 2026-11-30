# E-14 — data-tier HA on Profile M (Postgres CNPG, Vault Raft, SILO), runs r1 to r4

## Summary
- Tests OD-20: what a pod kill and a VM stop of the data-tier leader do to live STT sessions, API writes, batch jobs, RPO and alerts, for Postgres (CNPG `hope-pg`), Vault (Raft, transit seal) and SILO (`hope-silo-ha`).
- Verdict: r1 (2026-11-26) RPO 0 everywhere but found F-E14-1/2/3 (about 17 min of API impairment after a Postgres VM stop); r2 invalid for the api fix; r3 confirmed F-E14-1/2/3 and found F-E14-7/8/9; r4 (sha-da09747b) passes every item of the bar.
- Result doc: hope-v2: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/E-14-data-tier-ha-profile-m.md`; raw `.../results/E-14-raw/`.

## What it tests and the pass bars
- Per case: 80 synthetic STT sessions x 200 s (450 ms stagger), API writes from T0+40 (1 worker, 1.5 s apart, each with an AuditLog row), SILO puts (~2/s), 2 batch jobs at T0+60, a Postgres committed-writes probe. Failure at +90 s: `podkill` (force-delete the leader) or `vmstop` (`qm stop`, `qm start` 60 s later).
- Measured bars: Postgres RPO 0 (every commit acked is present); app audit: every 2xx write leaves exactly one AuditLog row; failover time (pod kill 24.5 s, VM stop 102 s in r1); Vault leader change; SILO 0 failed writes.
- r4 bar (brief, items quoted from the doc's §10.1): recovery about 1 s after the CNPG switch; 0 x 401; creates 503 and 0 x 500; `/health/ready` 503 only inside the DB outage; all 80 STREAMING rows COMPLETED, 0 left PROCESSING; RPO 0. The r3 bar table is in doc §9.3.
- VM-stop victim must be lab-cpu-1 (620) or lab-cpu-4 (623) (621 = Traefik, 622 = probe pod).

## Files
All run from pve-node1 (chains, `e14-case.sh`) or lab-srv-1 (helpers, driven through `/root/gx.sh`). Files live under `/root/e14/` on both. Shared helpers called: `/root/gx.sh`, `/root/quiet.sh`, `/root/lab-entitlement.sh`, `/root/hope-prom.py`, `w7/e10/e10-setting.py` (as `/root/e10-setting.py`, sets `stt.batch.engine`), `/root/e17/e17-driver.py`, `/root/e17/e17t-submit.py`, `/root/e2d/e2d-keyclean.sh`, probe `e4-probe-e9` on lab-load, `w7/deploy-build.sh` (r2-r4 builds). `e14-analyse.py` is not in this folder: it exists only in the hope-v2 raw dir (`E-14-raw/e14-analyse.py`).

| File | Purpose | Inputs / args / env vars | Runs on |
|---|---|---|---|
| `e14chain.sh` | r1 chain: cases pg, vault, silo x podkill, vmstop; prep (trim, gate local-lvm < 86.5 %, entitlement 600, `stt.batch.engine` temporal, `e14-pg-setup.sh up`), after each case closed sessions UNLINKed and SILO test data deleted, EXIT trap restore | none | pve-node1 |
| `e14chain-r2.sh` | r2: `pg:vmstop` re-run on the W11 fix build (own log and run names `e14r2-*`) | build sha-8e08086a deployed beforehand | pve-node1 |
| `e14chain-r3.sh` | r3: r2 with hope-api pinned off the stopped node (temporary REQUIRED nodeAffinity In [lab-cpu-2, lab-cpu-3], saved to `/root/e14r3-api-affinity.saved.json`, restored by the EXIT trap) | none | pve-node1 |
| `e14chain-r4.sh` | r4: r3 on the W12 build sha-da09747b; after the case waits 180 s, then `e14-streamrows.sh` and the `stt_stream_job_closed_without_summary_total` query | none | pve-node1 |
| `e14-case.sh` | One case: leaders, load (probe, API driver, SILO writer, batch), failure at +KAT, collection (RPO, audit, alerts, logs, members) | `e14-case.sh <run> <pg\|vault\|silo> <podkill\|vmstop>`; env `N_STREAMS` (80), `DUR` (200), `KAT` (90), `DOWN_S` (60), `LOAD_S` (330) | pve-node1 |
| `e14-pg-setup.sh` | Postgres committed-writes probe: role and database `e14_probe` (table `w`), Secret `e14-probe`, pod `e14-pgprobe` on lab-cpu-3; one row per transaction, client-side `timeout 6`, resumes from `max(seq)+1`; `down` drops pod, Secret, db, role and `/root/lab-secrets/e14-probe.env` (path only) | `e14-pg-setup.sh up\|down` | lab-srv-1 |
| `e14-isolate.sh` | Before a VM stop move every other leader off the node (Valkey `SENTINEL FAILOVER`, CNPG switchover via `status.targetPrimary`, Vault graceful delete of the active pod) | `e14-isolate.sh <node> <svc: pg\|vault\|silo>` | lab-srv-1 |
| `e14-lead.sh` | One line per data-tier leader (pg, vault, valkey) with its node | none | lab-srv-1 |
| `e14-watch.sh` | Every 2 s CNPG status and pg pods, each Vault pod sealed / leader / raft index, `/api/v1/health`; every 5th tick SILO servers and drives | `e14-watch.sh <outfile> <seconds>` | lab-srv-1 |
| `e14-check.sh` | One-line cluster check (CNPG 3/3 + 2 quorum standbys, Vault 3 unsealed + 3 voters, SILO 4/4, Valkey 2 replicas, pods and nodes not ready); also used by E-12, E-13, E-15 | none | lab-srv-1 |
| `e14-rpo.py` | RPO: probe log lines in [t0, t1] versus rows in `e14_probe.w` on the current primary; `in_doubt_present` allowed | `e14-rpo.py <probe.log> <t0> <t1>` | lab-srv-1 |
| `e14-audit.py` | For each 2xx create/delete in the driver output, count the AuditLog rows (copy of E-17 `e17-audit.py`, queries the CNPG primary) | `e14-audit.py <driver.jsonl> <report.txt>` (header says `e17-audit.py`) | lab-srv-1 |
| `e14-alerts.sh` | Alerts firing in a window, first / last sample (15 s resolution), and whether still firing | `e14-alerts.sh <t0> <t1>` | lab-srv-1 |
| `e14-logs.sh` | Per client pod log lines since a time: total, error level, data-tier lines, top 6 templates | `e14-logs.sh <since-rfc3339> <outdir>` | lab-srv-1 |
| `e14-silo-writer.sh` | SILO write probe: object `e14-probe/<run>/<i>` every ~0.4 s via `silo-ha-0` | `e14-silo-writer.sh <run> <seconds> <out>` | lab-srv-1 |
| `e14-silo-clean.sh` | Delete E-14's SILO test data (probe prefix, day recordings, batch uploads); day prefix = today UTC (fixed from r2); prints before/after | `e14-silo-clean.sh [run]`; env `DAY` | lab-srv-1 |
| `e14-streamrows.sh` | READ-ONLY: STREAMING `TranscriptionJob` rows since an epoch, counts by status / errorCode, rows still PROCESSING | `e14-streamrows.sh <epoch>` | lab-srv-1 |

## How to run
1. Push the scripts to `/root/e14/` on pve-node1 and lab-srv-1 (`/root/push.sh`, one at a time); deploy the build for r2-r4 with `deploy-build.sh` (KEEP = every other image).
2. Gate: local-lvm < 86.5 % (`quiet.sh`; trim `/` and `/data` on 620-623).
3. Start on pve-node1, e.g. `systemd-run --unit=e14chain-r4 bash /root/e14/e14chain-r4.sh` (r1: `e14chain.sh`; per-case: `e14-case.sh <run> <svc> <mode>`).
4. Wait for the chain's restore line (cluster check green).
5. Pull `/root/e14/<run>` dirs and chain logs, `e14-analyse.py`, gitleaks, store `e14*.tgz` and `*-analysis.txt`.
- Approvals (user's own words in the L-LAB session): r1 "Yes, create and drop" (probe role/db/Secret/pod, dropped at the end) and "Yes, delete test data"; r1 follow-up "List them first" and "Yes, mark cancelled" (82 stale STREAMING job rows set cancelled, 2026-11-26 13:49Z, ids in `E-14-raw/inflight-transcription-jobs-2026-11-26T1328Z.txt`); r2 and r3 "Yes, create and drop", plus "Yes, mount and restart" (`mount /data` on VM 620 after F-E14-7); r4 "Yes, run r4 with auto-mount" and "Yes, drop both" (E11-D4 role and Secret, 07:38Z).

## Outputs and where results land
- pve-node1 `/root/e14/<run>/` and `e14*-chain.log`; lab-srv-1 `/root/e14/` (probe logs `pgprobe`, watcher, rpo, audit, alerts, logs).
- hope-v2: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/E-14-data-tier-ha-profile-m.md`; raw `results/E-14-raw/`: `e14.tgz` + `analysis.txt` (r1), `e14r2.tgz` + `e14r2-analysis.txt`, `e14r3.tgz` + `e14r3-analysis.txt` + `e14r3-mount.txt` + `e14r3-stuck-streaming-rows.txt`, `e14r4.tgz` + `e14r4-analysis.txt` + `e14r4-stt-previous.txt.gz`, `e14-analyse.py`, `inflight-transcription-jobs-2026-11-26T1328Z.txt`.

## Cleanup and restore
- EXIT trap: probe stopped and dropped (`e14-pg-setup.sh down`: db, role, Secret, pod = 0), `stt.batch.engine` back to dramatiq, entitlement cleared, SILO E-14 data cleaned, trim, cluster check. r3/r4: hope-api temporary nodeAffinity restored from the saved copy.
- Per case: closed synthetic sessions UNLINKed (`e2d-keyclean.sh`), SILO test data deleted ("Yes, delete test data").
- Manual: after F-E14-7 (r3) `mount /data` on VM 620 at 04:16:43Z and restart of Vault-2, pg-2, valkey-1, Prometheus, Grafana, Alertmanager; stray root-disk directories under `/data` on lab-cpu-1 kept until teardown. r1's 82 stuck job rows were kept, then marked cancelled by the user's word.
- Lab prune plus `fstrim` of `/` and `/data` on 620-623 after each run.

## Runs
| Run | Date (UTC) | Verdict | Note |
|---|---|---|---|
| r1 pg podkill | 2026-11-26 12:39 | PASS (RPO 0) | new primary at +24.5 s, writes failed 21 s |
| r1 pg vmstop | 2026-11-26 12:46 | RPO 0, FAIL on API recovery | primary +102 s; F-E14-1/2 (about 17 min of API errors, 160 x 401) |
| r1 vault podkill | 2026-11-26 12:56 | PASS | leader +3.1 s; session impact not measurable (F-E14-1/2) |
| r1 vault vmstop | 2026-11-26 13:03 | PASS | leader +12.8 s; no member sealed |
| r1 silo podkill | 2026-11-26 13:11 | PASS | 0 failed writes; 4/4 at +31 s |
| r1 silo vmstop | 2026-11-26 13:18 | PASS (0 failed writes) | 4/4 at +114 s; `SttRecordingsLost` fired |
| r2 | 2026-11-27 03:31-03:41 | INVALID for the api fix | the only hope-api pod was on the stopped VM |
| r3 | 2026-11-27 03:44-04:18 | PASS on F-E14-1/2/3; new F-E14-7/8/9 | CNPG switch +74.7 s, api recovered about 8 s after; 10 rows left PROCESSING |
| r4 | 2026-11-27 07:38-07:52 | PASS (every bar item) | api back about 1 s after the switch; 80/80 COMPLETED; new F-E14-10/11 |

## Known script bugs and deviations
- D-1 (r1 pg podkill): the API driver slug contained hyphens (192 x 400) and the batch submit failed because `systemd-run` starts in `/`. Fixed from pg vmstop on (driver and batch started by hand for pg vmstop).
- D-2 (r1 pg vmstop): the probe hung on a dead TCP connection (`statement_timeout` is server-side); pod recreated twice; the failover gap is not captured by the probe. Fixed: client-side `timeout 6` and resume from `max(seq)`.
- D-3 (r1 vault podkill): RPO script failed on the probe's `start-from` line and the database was dropped before a re-run; driver produced no output. Not fixed.
- D-4 (r1): all batch submits refused 429 (F-E14-3), so batch and Temporal impact not captured; the Vault cases' session probe could not authenticate (F-E14-2). Fixed in the api (W11).
- D-5 (r1): before the pg VM stop the primary is moved by a planned switchover (19 s).
- D-6 (r2): hope-api single pod on the stopped node; `e14chain-r3.sh` pins it away. `e14-silo-clean.sh` day prefix was fixed at 2026/11/26; now today's UTC date.
- D-7 (r3): lab-cpu-1 booted without `/data` (F-E14-7); manual mount. r4 ran with auto-mount; no fix needed.
- D-8 (r4): `logs.tgz` holds only the restarted STT containers; pre-restart logs fetched with `--previous`.

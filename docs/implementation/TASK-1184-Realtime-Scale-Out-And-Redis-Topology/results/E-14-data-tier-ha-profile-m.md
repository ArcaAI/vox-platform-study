# E-14: data-tier HA on Profile M — Postgres (CNPG), Vault (Raft), SILO (lab, 2026-11-26, OD-20)

## 1. Summary
- **Postgres RPO is 0 in every case that measured it.**
  - The probe committed 16 949 rows across 5 measured windows; none was lost after a failover.
  - The app-level check agrees: every 2xx API write left exactly one AuditLog row (0 lost, 0 duplicated).
  - Synchronous replication is live as deployed: `ANY 1 (hope-pg-1, hope-pg-3, hope-pg-2)`, `synchronous_commit on`, `dataDurability: required`.
- **Postgres failover time depends on the failure:**
  - **Pod kill: 24.5 s** to a new primary. Writes failed for 21 s, and the longest gap between commits was 25.7 s.
  - **VM stop: 102 s.** CNPG waits for the node to be declared lost before it promotes a replica.
- **Defect: after a VM stop, every API path that touches the database was impaired for about 17 minutes (F-E14-1).**
  - Errors ran from 12:49:57 to 13:06:57; the new primary was in place at +102 s.
  - hope-api connects directly to `hope-postgres-rw`. Its pool keeps connections to the dead primary until the kernel gives up on the TCP connection (node `tcp_retries2=15`, about 15–16 min). Every new query then times out waiting for a connection ("timeout exceeded when trying to connect").
  - Effects seen:
    - API-key authentication failed. Every one of the 160 session creates in the next two cases got **401 "Invalid API key"** (F-E14-2).
    - Logins failed with 503, and 37 API writes got 503.
    - 80 streaming job rows were never completed (§4.6).
  - The pod kill does not show this, because the server resets the connections.
- **Vault (Raft, transit seal): leadership moved in 3–13 s, and no member sealed.**
  - Pod kill: new leader at +3.1 s. VM stop: new leader at +12.8 s.
  - The old member rejoined unsealed, with the raft index spread back to 0.
  - Effect on clients was **not measurable**: the session probe could not authenticate in either Vault case, because of F-E14-1/2 from the preceding Postgres VM stop.
- **SILO (4 symmetric pods, no leader):** 0 failed writes in either case (1 213 object puts).
  - Pod kill: all 4 servers back at +31 s. VM stop: all 4 back at +114 s.
  - The VM stop fired **`SttRecordingsLost`** (artifact `raw_wav`) at +156 s; it was still firing at the case end.
- **Batch and Temporal impact: NOT CAPTURED.**
  - Every batch submit was refused with 429 "N transcription job(s) in progress (maximum 5)". The cap counts the same owner's live **streaming** sessions as in-flight jobs, and the 80 probe sessions belong to that owner (F-E14-3).
  - Temporal still logged errors through each Postgres failover (§4.4).
- **Lab state:** everything restored at 13:26:20Z and the cluster check is green. The probe database, role, Secret and pod are dropped. local-lvm is at 84.16 % after the trim.

## 2. Setup
| Item | Value |
|---|---|
| Build | `sha-e8ca4e26` (lab build); code references below are at `e8ca4e26` |
| Postgres | CNPG `hope-pg` ×3, timescaledb-ha 18.4, required anti-affinity; `synchronous: {method: any, number: 1, dataDurability: required, failoverQuorum: true}`, `failoverDelay 0`, `switchoverDelay 3600`; live `synchronous_standby_names = ANY 1 ("hope-pg-1","hope-pg-3","hope-pg-2")`, both standbys `streaming / quorum`. Pooler ×2 (PgBouncer). hope-api uses `hope-postgres-rw:5432` directly (no pooler, no pool or connect-timeout settings in env) |
| Vault | 1.18.3, Raft ×3, seal `transit`, recovery seal shamir. The root token and hope-vault-init were not used (D10); raft peer listing needs a token, so the peer list is NOT CAPTURED and status per pod is used instead |
| SILO | `hope-silo-ha` ×4 (one per lab-cpu node), no leader |
| Placement at start | pg-1 lab-cpu-2, pg-2 lab-cpu-1 (primary), pg-3 lab-cpu-4; vault-0 lab-cpu-2 (leader), vault-1 lab-cpu-4, vault-2 lab-cpu-1; silo-ha-0/1/2/3 on lab-cpu-2/1/4/3; Valkey primary hope-valkey-1 (lab-cpu-1); hope-api ×1 (lab-cpu-2), STT ×2 (lab-cpu-3, -2) |
| Node | `tcp_retries2 = 15`, `tcp_keepalive_time = 7200` (read in the hope-api container) |
| Load per case | 80 synthetic STT sessions × 200 s (450 ms stagger) via `e4-probe-e9`; from T0+40, API writes (1 worker, 1.5 s apart, `e17-driver`: create + delete a ConsultationContextSchema, each with an AuditLog row in Postgres); SILO puts (~2/s, `e14-probe/<run>/`); 2 batch jobs at T0+60 (refused, F-E14-3); the Postgres probe throughout |
| Postgres probe | Role and database `e14_probe` (user: "Yes, create and drop"); pod `e14-pgprobe` on lab-cpu-3 commits one row per transaction through `hope-pg-rw` and logs ok/fail per seq with the answering server. From 12:58 each attempt has a client-side `timeout 6` |
| Temporary changes | entitlement 600; `stt.batch.engine` dramatiq → temporal (hope-stt-worker is at 0); all restored |
| Scripts | deployment repo `w7/e14/`: `e14chain.sh`, `e14-case.sh`, `e14-pg-setup.sh`, `e14-rpo.py`, `e14-watch.sh`, `e14-lead.sh`, `e14-isolate.sh`, `e14-check.sh`, `e14-audit.py`, `e14-logs.sh`, `e14-alerts.sh`, `e14-silo-writer.sh`, `e14-silo-clean.sh` (commits f869949, 8fdd532) |

## 3. Procedure (reproducible)
1. **Prep:**
   - Trim `/` and `/data` on 620–623, then gate local-lvm < 86.5 %.
   - Entitlement 600, batch engine temporal.
   - `e14-pg-setup.sh up`: create the role, database, table `w(seq pk, client_ts, server_ts, srv)`, Secret and probe pod.
2. **Per case** (`e14-case.sh <run> <pg|vault|silo> <podkill|vmstop>`):
   - Record the leaders and run the cluster check.
   - **VM stop only:**
     - The victim node must be lab-cpu-1 or lab-cpu-4 (lab-cpu-2 hosts Traefik, lab-cpu-3 the probe). Otherwise the leader is moved first: a CNPG switchover via `status.targetPrimary`, or a graceful delete of the Vault active pod.
     - `e14-isolate.sh` then moves every *other* leader off the node, so that only one service fails per case. Valkey uses `SENTINEL FAILOVER`.
   - **T0:**
     - Take the alert baseline.
     - Start the watcher on lab-srv-1. Every 2 s it records the CNPG status, pg pod readiness and role, each Vault pod's sealed/leader/raft index and `/health`; every 10 s, SILO servers and drives online.
     - Start the load.
   - **+90 s, the failure:**
     - **podkill:** `kubectl delete pod --grace-period=0 --force` of the leader (silo-ha-2 for SILO).
     - **vmstop:** `qm stop` of its VM, then `qm start` 60 s later.
   - **After the load:**
     - Wait for the node to be Ready, collect the probe and batch poll, and loop the cluster check to green.
     - RPO: `e14-rpo.py` compares the probe log in [T0, T1] with the rows in `w`.
     - Audit: `e14-audit.py`, AuditLog rows per 2xx operation.
     - Alerts: `e14-alerts.sh`, first and last firing sample per series in the window, and whether it still fires at T1.
     - Logs: `e14-logs.sh`, lines, errors and data-tier lines per pod of api, stt, harness(-worker), text, temporal*, stt-batch-temporal and the pooler.
     - Members after the case.
3. **After each case:** delete that run's closed synthetic sessions (Valkey) and its SILO test data (user: "Yes, delete test data").
4. **Restore** (EXIT trap): stop the units, `e14-pg-setup.sh down`, batch engine dramatiq, clear the entitlement, clean SILO, trim, cluster check.

### 3.1 UTC timeline
| Time (Z) | Event |
|---|---|
| 12:38:58 | chain start, local-lvm 85.70 % → 84.93 % after the trim |
| 12:39:52 | **pg podkill** run; 12:41:35 force-delete hope-pg-2 (lab-cpu-1) → primary hope-pg-1 at +24.5 s |
| 12:46:55 | **pg vmstop** run; 12:47:05–12:47:24 CNPG switchover hope-pg-1 → hope-pg-2 (off lab-cpu-2); 12:47:29 Valkey SENTINEL FAILOVER off lab-cpu-1 |
| 12:49:51 | `qm stop 620` (lab-cpu-1, primary hope-pg-2) → primary hope-pg-1 at +102.1 s; 12:50:53 `qm start`; node Ready 12:54:11 |
| 12:49:57–13:06:57 | hope-api Prisma "timeout exceeded when trying to connect" (F-E14-1) |
| 12:56:14 | **vault podkill** run; 12:57:50 force-delete hope-vault-0 → leader hope-vault-1 at +3.1 s |
| 12:57–12:58 | probe pod recreated twice (it hung at the VM stop; §5) |
| 13:03:21 | **vault vmstop** run; 13:03:32 Valkey failover off lab-cpu-4; 13:05:56 `qm stop 623` (lab-cpu-4, leader hope-vault-1) → leader hope-vault-0 at +12.8 s; Ready 13:10:14 |
| 13:11:19 | **silo podkill** run; 13:12:59 force-delete hope-silo-ha-2 → 4/4 servers at +31 s |
| 13:18:20 | **silo vmstop** run; 13:20:31 `qm stop 623` (lab-cpu-4, silo-ha-2) → 4/4 at +114 s; Ready 13:24:50 |
| 13:25:52–13:26:20 | restore; cluster check green |

## 4. Results

### 4.1 Failover and recovery (s from the failure)
| Case | Failover (new leader / primary) | Fully healthy again | Old member back | Health `/health` non-200 |
|---|---|---|---|---|
| pg podkill | **+24.5 s** (hope-pg-2 → hope-pg-1); pg ready < 3 from +2.5 to +54.6 s | 3/3 at +56.6 s | hope-pg-2 rejoined as a replica (sync standbys 2) | 0 |
| pg vmstop | **+102.1 s** (hope-pg-2 → hope-pg-1); ready < 3 from +55.0 to +122.8 s | 3/3 at +124.8 s; node Ready +259.6 s | hope-pg-2 rejoined as a replica after the node came back | 0 |
| vault podkill | **+3.1 s** (vault-0 → vault-1), no leader from +1.1 s | all 3 up at +7.1 s | vault-0 unsealed follower; raft spread 0 | 0 |
| vault vmstop | **+12.8 s** (vault-1 → vault-0), no leader from +0.5 s | vault-1 back at +88.7 s | unsealed follower; raft spread 0 | 0 |
| silo podkill | — (no leader) | servers 3/3 at +18 s, 4/4 at +31 s | silo-ha-2 online, drives 4/4 | 0 |
| silo vmstop | — | 3/3 at +99 s, 4/4 at +114 s | silo-ha-2 online, drives 4/4 | 0 |

The SILO watcher read `0/0` (admin info failed) from about +1 s or +18 s until the first 3/3 sample in each SILO and pg-vmstop window. That is the admin API on the surviving pods not answering; the data path stayed up (0 failed puts).

### 4.2 RPO (Postgres probe, `e14-rpo.py`)
| Case | Attempts | Committed (acked) | **Lost (acked, absent)** | Failed | In doubt (failed, present) | Longest commit gap | Server |
|---|---|---|---|---|---|---|---|
| pg podkill | 3 772 | 3 742 | **0** | 30 (+1.4 … +22.5 s) | 0 | 25.7 s from +1.3 s | 10.42.5.69 (pg-2) → 10.42.6.179 (pg-1) at +27.1 s |
| pg vmstop | 1 014 | 1 014 | **0** | 0 | 0 | — (the probe hung at the stop, §5) | pg-2 until the stop |
| vault podkill | — | — | NOT CAPTURED (the script tripped on the probe's restart line; the database was dropped before a re-run) | | | | |
| vault vmstop | 4 223 | 4 223 | **0** | 0 | 0 | 0.21 s | pg-1 |
| silo podkill | 3 942 | 3 942 | **0** | 0 | 0 | 0.31 s | pg-1 |
| silo vmstop | 4 028 | 4 028 | **0** | 0 | 0 | 0.26 s | pg-1 |

App level (`e14-audit.py`), every 2xx op against its AuditLog row:
- pg vmstop: 34 + 34 ok; 37 creates got 503 `GATEWAY.DOWNSTREAM_UNAVAILABLE` from +2.0 to +236.5 s.
- vault vmstop: 171 + 171 ok.
- silo podkill: 187 + 187 ok.
- silo vmstop: 186 + 186 ok.
- Lost or duplicated: **0** in every case.
- pg podkill: INVALID (the driver slug had hyphens: 192 × 400). vault podkill: NOT CAPTURED (no driver output).

### 4.3 Live sessions (80 × 200 s, synthetic)
| Case | Created | Finished | Resumes | Closes | Unacked at end |
|---|---|---|---|---|---|
| pg podkill | 80 | 80 | 0 | — | 467 |
| pg vmstop | 80 | 80 | 1 | 1013 × 1 | 1 065 |
| vault podkill | **0** (80 × 401 "Invalid API key", F-E14-2) | — | — | — | — |
| vault vmstop | **0** (same) | — | — | — | — |
| silo podkill | 80 | 80 | 1 | 1013 × 1 | 653 |
| silo vmstop | 80 | 80 | 0 | — | 589 |

Postgres, Vault and SILO are not on the streaming audio path, so a data-tier failure barely touches live sessions.

The failures that did reach users:
- creates and logins, through F-E14-1;
- the recording upload after the SILO VM stop (`SttRecordingsLost raw_wav`). STT logged "Session recordings uploaded" × 80 on the surviving pod, so which artifact was lost is not established.

### 4.4 Client errors by service (log lines in the case window: total / error level / naming the data tier)
| Service | pg podkill | pg vmstop | vault podkill | vault vmstop | silo podkill | silo vmstop |
|---|---|---|---|---|---|---|
| hope-api | 1463 / 469 / 281 | 4192 / 2717 / 2425 | 940 / 912 / 876 | 2140 / 900 / 416 | 1565 / 0 / 5 | 3273 / 551 / 321 |
| hope-stt | 7571 / 0 / 449 | 6437 / 13 / 371 | 13 / 13 / 11 | 15 / 2 / 2 | 7583 / 0 / 467 | 6445 / 5 / 408 |
| hope-harness (+worker) | 2 / 2 / 2 | 54 / 29 / 17 | 587 / 24 / 17 | 574 / 6 / 5 | — | — |
| hope-text | 83 / 83 / 0 | 102 / 102 / 10 | 99 / 99 / 10 | 97 / 93 / 1 | 83 / 83 / 0 | 98 / 94 / 0 |
| hope-temporal (frontend) | 165 / 129 / 165 | 604 / 599 / 180 | 1545 / 1545 / 445 | 1281 / 1281 / 365 | 333 / 333 / 92 | 661 / 661 / 180 |
| temporal-history | 46 / 28 / 0 | 28 100 / 727 / 18 | 11 297 / 717 / 0 | 41 154 / 641 / 2 | 24 744 / 420 / 0 | 54 403 / 1 030 / 0 |
| temporal-matching | 452 / 309 / 450 | 143 / 94 / 86 | — | 35 / 15 / 0 | — | — |
| temporal-worker | 230 / 179 / 230 | 136 / 92 / 1 | 110 / 108 / 0 | 109 / 109 / 0 | 106 / 106 / 0 | 108 / 108 / 0 |

Notes on the table:
- **hope-api Prisma errors by target:**
  - pg vmstop: 1 934 (`transcriptionJob.findMany` 1 495, `aiUsageOutbox.create` 71, `tenantStorageConfig.findMany` 62).
  - vault podkill: 481 (`apiKey.findFirst` 80).
  - vault vmstop: 191 (`apiKey.findFirst` 80).
  - silo podkill: 0.
- hope-text logs 83–102 error lines in every window, including the quiet ones; that is a baseline (TextProviderUnhealthy lm-studio).
- **Temporal** logged frontend and history errors in every window. They are highest in the Postgres and Vault windows (persistence on hope-pg). They are not separated from the baseline rate, so the Temporal effect is noted, not measured.
- **STT pod j9j77** (lab-cpu-3, never stopped) restarted once during pg vmstop and once during silo vmstop (`stt.effective_config.fetch_error`). The cause is not established.
- **hope-stt-batch-temporal** shows 5 restarts from the first window; `PodCrashLooping` became new in the vault podkill window and was still firing at the end.

### 4.5 Alerts not in the case's own baseline (first / last firing sample, s from the failure)
| Case | Alerts |
|---|---|
| pg podkill | ContainerWaitingOnError gpu-process-exporter (pre-existing pod) +196 … +256, still firing |
| pg vmstop | ResidencyAdmissionRejections (`no_size`, hope-api) −76 … +284, still firing; **NodeRebooted lab-cpu-1** +113 … +293, still firing |
| vault podkill | **GatewayErrorRateHigh** −28 … +242, still firing (F-E14-1, carried over); **PodCrashLooping hope-stt-batch-temporal** −4 … +236; GatewayLatencyHigh +242 |
| vault vmstop | ResidencyAdmissionRejections (`insufficient_memory`) +100 … +250; **NodeRebooted lab-cpu-4** +109 … +259 |
| silo podkill | none |
| silo vmstop | **NodeRebooted lab-cpu-4** +103 … +253; **SttRecordingsLost (raw_wav)** +156 … +246, still firing |

- No alert names a **Postgres primary change**, a **Vault leader change** or a **SILO server down** in any window.
- `PostgresWalArchiveStalled` and its Critical variant were firing before E-14 started (baseline) and still are.
- "Still firing" means firing at the case end, T1. Whether each one cleared later is NOT CAPTURED.

### 4.6 Stale "in-progress" transcription jobs (read-only listing, 13:28Z; orchestrator: "List them first")
The 429 at 12:49 said "89 in progress".

**The 13:28 listing: 82 rows,** all `jobType STREAMING`, status `PROCESSING`, owner `70000000-…-00ff`, tenant `50000000-…-0001`:
- created 12:48:22–13:19:08;
- `progress 0`, `startedAt` = `createdAt`, `updatedAt` = `createdAt`;
- no `dispatchEnvelope`, no `consultationId`, no `mediaId`;
- `streamSessionId` set, agent `realtime-transcription-en`.

**What they are:** every row's `streamSessionId` is an E-14 probe session.
- 80 are from **pg vmstop**: all 80 of that case's sessions. They ended while F-E14-1 stopped the gateway from writing to Postgres.
- 2 are from **silo vmstop**.
- None is from an earlier experiment. The other 7 counted at 12:49 had completed by 13:28.

The full per-row list (ids, timestamps, session ids; no PHI, no result or error text) is in `E-14-raw/inflight-transcription-jobs-2026-11-26T1328Z.txt`.

**Live work behind them:** none.
- STREAMING rows have no Temporal workflow and no Dramatiq message: there is no envelope, and the batch engine paths are not used.
- Every session has finished on the client (80/80 per case).
- Their Valkey session keys were deleted as test data after each case, as approved.

**What "clear" would mean:**
- An UPDATE of these 82 rows in `core."TranscriptionJob"`: `status` PROCESSING → `CANCELLED` (or `FAILED`), plus `completedAt`, `errorCode` (for example `E14_ABANDONED_STREAM`) and `updatedAt`. Nothing deleted.
- A quick search of the code at e8ca4e26 found no reconciler that closes a STREAMING row whose session has ended. The rows stay PROCESSING, and they keep counting against the owner's batch cap until someone closes them.

**Least destructive option:** mark them `CANCELLED` with an errorCode, by id, from this list only. Not done: it needs the owner's word.

## 5. Cleanup and deviations
**Cleanup** (user: "Yes, delete test data"):

| Case | Valkey test sessions UNLINKed | SILO deleted |
|---|---|---|
| pg podkill | 80 / 560 keys / 8.3 MB | e14-probe 639 objects; recordings 898 objects, 1.4 GiB |
| pg vmstop | 80 / 561 keys / 11.9 MB | 577 objects; 740 objects, 1.2 GiB |
| vault podkill | 0 (no sessions) | 646 objects |
| vault vmstop | 0 | 573 objects |
| silo podkill | 80 / 560 keys / 8.3 MB | 636 objects; 896 objects, 1.4 GiB |
| silo vmstop | 80 / 560 keys / 7.0 MB | 577 objects; 738 objects, 1.2 GiB |
| restore | — | all E-14 prefixes empty |

The probe database, role, Secret and pod were dropped (`db=0 role=0 secret=0 pod=0`). The 82 job rows above were **kept**: they are not deleted test data.

**Deviations:**
1. **pg podkill:** the API driver slug contained hyphens (192 × 400), and the batch submit failed because `systemd-run` starts in `/`. Both fixed from pg vmstop on; for pg vmstop the fixed driver and batch were started by hand.
2. **The probe hung at the pg VM stop.** psql waited on a dead TCP connection, and `statement_timeout` is enforced by the server.
   - So the pg-vmstop RPO covers only commits up to the stop, and its failover gap is NOT CAPTURED by the probe; the watcher has it.
   - The pod was recreated twice: the first restart started from 0 and produced only duplicate-key failures, no rows. The second carried `timeout 6` and started from `max(seq)`.
3. **vault podkill:** the RPO script failed on the probe's `start-from` line, and the database had been dropped before it could be re-run. The API driver produced no output.
4. **Batch submits were all refused (429)**, so batch and Temporal job impact is NOT CAPTURED (F-E14-3).
5. **The Vault cases' session probe could not authenticate** (F-E14-2), so Vault's effect on live sessions is not measured.
6. **Before the pg VM stop, the primary was switched over** to hope-pg-2 so that it sat on a stoppable node. That adds one planned switchover (19 s) before the case.

## 6. Analysis
- **RPO 0 holds** with `ANY 1` quorum replication and `dataDurability: required`.
  - Pod kill: of the 30 failed attempts, none was in doubt.
  - VM stop: every commit acked before the stop is present on the new primary.
  - CNPG's `failoverQuorum` waited for a quorum standby, so promotion was safe.
- **Failover time is dominated by detection.**
  - Pod kill: the instance manager reports the loss at once, giving 24.5 s, of which about 21 s is failed writes.
  - VM stop: CNPG promotes only after the kubelet stops reporting, giving 102 s.
  - This is in line with k8s node-loss detection plus CNPG's own checks. It is a design bound on M, not a fault.
- **F-E14-1 is the main production risk.** A data-tier VM loss leaves the gateway's DB pool waiting on dead sockets for about 16 minutes, far longer than the database's own 102 s failover.
  - Readiness stayed 200 throughout (0 non-200 probes), so nothing removed or restarted the pod.
  - The same mechanism hit the probe client: an unbounded `psql`.
  - Fix direction: TCP keepalive on DB sockets (keepalives_idle and similar, or `net.ipv4.tcp_retries2` of about 5–8 on nodes), plus a pool `connectionTimeoutMillis` / `idleTimeoutMillis` and a query timeout, plus readiness that reflects DB reachability. Or route through the PgBouncer pooler with `server_check_*` and short timeouts.
- **F-E14-2:** an API-key lookup that fails for an infrastructure reason is logged internally as "a fault, not a bad key" but returned as **401 Invalid API key**. Clients and SDKs then treat a platform outage as a credential problem and do not retry. It should be 503 with `Retry-After`.
- **F-E14-3:** the batch cap ("maximum 5 in progress") counts the same owner's STREAMING rows. Machine callers that both stream and upload get refused, and stuck streaming rows (§4.6) block batch permanently.
- **Vault and SILO are healthy HA.**
  - Vault: a Raft leader in ≤ 13 s with no seal event, so transit auto-unseal held.
  - SILO: 0 write failures with one of four nodes down.
- **What alerting misses:**
  - There are no alerts for "Postgres primary changed", "Vault leader changed" or "SILO server offline". Only NodeRebooted and downstream symptoms fire.
  - SttRecordingsLost after the SILO VM stop needs a follow-up: what was lost, and whether a retry would have saved it.

## 7. Findings → guide
| ID | Finding | Production lesson |
|---|---|---|
| F-E14-1 | After a Postgres primary's node is lost, hope-api's DB pool waits ~16 min on dead TCP connections ("timeout exceeded when trying to connect"); creates, logins and job updates fail while `/health` stays 200 | TCP keepalive + pool/query timeouts on every DB client; readiness that reflects DB reachability; consider the PgBouncer pooler as the only route |
| F-E14-2 | An API-key lookup fault returns 401 "Invalid API key" | Return 503 + Retry-After on lookup faults; 401 only for a key that is really absent |
| F-E14-3 | The batch concurrency cap counts STREAMING jobs; stuck STREAMING rows (80 + 2 here) never close | Count BATCH rows only; add a reconciler that closes STREAMING rows whose session ended (or on the session's finalize retry) |
| F-E14-4 | CNPG failover: 24.5 s on pod kill, 102 s on node loss; RPO 0 in every measured case | Sync quorum replication as deployed meets RPO 0; set T_fo(pg) ≈ 30 s on pod loss and ≈ 2 min on node loss, or tune node-loss detection |
| F-E14-5 | Vault Raft leader in 3–13 s, no seal; SILO 0 failed puts with a node down (recovery 31–114 s) | Fit for M |
| F-E14-6 | No alerts for a PG primary change, Vault leader change or SILO server offline; `SttRecordingsLost raw_wav` after the SILO VM stop | Add data-tier leadership/availability alerts; investigate the lost raw_wav |

## 8. Caveats
- One run per case, synthetic STT, modest load (80 sessions, about 80 API ops/min).
- The Vault cases' effect on clients is masked by F-E14-1/2 from the preceding Postgres VM stop. A Vault-only re-run with a healthy gateway would isolate it.
- Batch and Temporal job impact is NOT CAPTURED (F-E14-3). Temporal logs are reported but not separated from their baseline.
- Alert clear-times after T1 are NOT CAPTURED. The Vault raft peer list is NOT CAPTURED (no token used).
- Raw data:
  - `E-14-raw/e14.tgz`: per case, events, watcher, probe log, RPO, API driver and audit, alerts and baseline, per-pod logs, members after; plus the chain log.
  - `E-14-raw/analysis.txt` (output of `e14-analyse.py`).
  - `E-14-raw/inflight-transcription-jobs-2026-11-26T1328Z.txt`.

## 9. r2 and r3: Postgres primary VM stop on the W11 fix build (2026-11-27)

### 9.1 Setup (differences from §2)
| Item | Value |
|---|---|
| Build | hope-api, checkpoint-worker, model-publisher on `sha-8e08086a` (cicd 8e08086a7 = dev-2.3 3b421fc49, pipeline 1787), digest `sha256:a7aa425d2b2ffabd650586015841f80fe94bd8814528d619286c1cdafff0a337`. W11 fixes: 7e386afcd (F-E14-1 DB pool keepalive, `query_timeout`, DB-aware `/health/ready`) and 6ef78d982 (F-E14-2 API-key fault → 503; F-E14-3 batch cap counts only batch rows, stranded-STREAMING reaper). Every other image on its pin (`deploy-build.sh`, KEEP = all others), rolled out 03:14–03:15:53Z |
| Reaper | `stt.streaming.staleMinutes` default **60**, cron `*/5 * * * *`: a STREAMING row is only examined once it is 60 min old; STT is asked first, and a session STT no longer has is failed as `STT_SESSION_GONE` |
| Case | `pg:vmstop` only, same load and procedure as §3 (80 × 200 s synthetic sessions, API driver, SILO writer, Postgres probe, 2 batch jobs at +60 s; the pg primary is switched to a stoppable node, then its VM is stopped at +90 s and started 60 s later) |
| Chains | `w7/e14/e14chain-r2.sh` (r2), `e14chain-r3.sh` (r3 = r2 + hope-api pinned off the stopped node), lab repo b0ea87b / ac07f3f |
| Approvals | User (L-LAB session, 2026-11-27): "Yes, create and drop" (probe role/db/Secret/pod, this run's test data); "Yes, mount and restart" (§9.5) |

### 9.2 UTC timeline
| Time (Z) | Event |
|---|---|
| 03:31:38 | **r2** start; local-lvm 83.58 %; probe up on lab-cpu-3 |
| 03:32:38–03:33:04 | pg switchover hope-pg-1 (lab-cpu-2) → hope-pg-2 (lab-cpu-1); isolate moved the Valkey primary off lab-cpu-1 |
| 03:35:32.097 | `qm stop 620` (lab-cpu-1, holding hope-pg-2 **and the only hope-api pod**) |
| 03:37:01.9 | CNPG primary hope-pg-1 (+89.9 s) |
| 03:37:19–03:37:28 | hope-api container restarted on lab-cpu-1 after the node came back |
| 03:39:52 | probe done; 2 batch jobs COMPLETED |
| 03:40:50–03:41:19 | r2 restore: probe dropped (db=0 role=0 secret=0 pod=0), batch engine dramatiq, entitlement cleared, SILO test data deleted; check green |
| 03:43:56–03:44:00 | r2's 80 STREAMING rows (PROCESSING since 03:34) become COMPLETED while r3's prep replaces the api pod |
| 03:44:18 | **r3** start; hope-api pinned to lab-cpu-2/3 (on lab-cpu-2); probe up |
| 03:45:51–03:46:18 | pg switchover → hope-pg-2 (lab-cpu-1); isolate |
| 03:46:54–03:47:30 | 80 sessions created |
| 03:48:24.217 | `qm stop 620` (lab-cpu-1, holding hope-pg-2) |
| 03:48:46–03:49:28 | hope-api readiness probe 503 (23 events) |
| 03:49:38.9 | CNPG primary hope-pg-1 (+74.7 s) |
| 03:49:35 | lab-cpu-1 boots; `/data` fsck killed, **`/data` not mounted** (§9.5) |
| 03:49:46.6 | last API driver error (+82.4 s) |
| 03:50:14–03:51:15 | 10 sessions' teardown waits ~61 s on STT's tail flush; gateway finalize times out at 30 s; rows stay PROCESSING (§9.4.3) |
| 03:52:44 | probe done; 2 batch jobs COMPLETED |
| 04:14:34 | cluster check after 1 306 s: pg 2/3, 1 Valkey replica, 4 pods not ready |
| 04:15:26–04:18:43 | r3 restore (probe dropped, settings, SILO, api affinity restored) |
| 04:16:43 | `mount /data` on VM 620 (user's word); 04:16:58–04:18:20 Vault-2, pg-2, valkey-1, Prometheus, Grafana, Alertmanager restarted on the real volumes; 04:18:43 restore check green |

### 9.3 Results
| Measure | r2 | **r3** | r1 (§4) | Bar |
|---|---|---|---|---|
| hope-api on the stopped node | **yes** (invalid for the api fix) | no (lab-cpu-2) | no | — |
| CNPG new primary after the stop | +89.9 s | **+74.7 s** | +102.1 s | — |
| Probe commits / lost / failed / in doubt | 2 847 / **0** / 69 / 0 | 17 588 / **0** / 64 / 3 present | 1 014 / 0 / 0 / 0 | — |
| Probe failures window; longest commit gap | +3.0…+134.4 s; 91.3 s | +2.9…+99.2 s; 100.4 s | — | — |
| API driver non-2xx | 56 × 503, 2 × 504, 1 timeout, +1.1…+136.7 s | **34 × 503, 1 × 500, +1.3…+82.4 s** | 37 × 503 to +236.5 s; DB errors ~17 min | — |
| **API recovered after the CNPG switch** | n/a (pod restart) | **≈ 7.7 s** ✓ | ~15 min ✗ | ≤ ~30 s |
| **401 "Invalid API key"** | 0 | **0** ✓ (api log, 60 min: 0 lines) | 160 | 0 |
| hope-api DB errors (`Prisma client error`) | — | +0…+80 s only | ~17 min | — |
| **`/health/ready` 503** | 3 (03:45, pod replacement) | **23 kubelet probe failures, 03:48:46–03:49:28 (+22…+64 s)**, then 200 ✓ | always 200 | DB outage only |
| `/api/v1/health` non-200 (watcher, 2–3 s timeout) | 36 × `000`, +9…+136 s | 15 × `000`, +26…+77 s | 0 | — |
| Audit check (2xx write ↔ AuditLog row) | 98 / 98 ok | 123 / 123 ok | 34 / 34 | — |
| Sessions: unacked at end / probe errors | 10 917 / 160 | 1 175 / 0 | 1 065 / 0 | — |
| Batch jobs | 2 / 2 COMPLETED | 2 / 2 COMPLETED | refused 429 (F-E14-3) | — |
| **STREAMING rows left PROCESSING** | 80 (closed at 03:43:56–03:44:00, ~9 min) | **10** (§9.4.3) ✗ | 80 | 0 |
| SILO writer | 579 / 579 ok | 575 / 575 ok | 577 / 577 | — |

Verdict for r3 against the brief's bar:
| Bar item | r3 |
|---|---|
| hope-api recovers within ~30 s of the CNPG switch | **PASS** (≈ 7.7 s; DB errors end at +80 s, switch +74.7 s) |
| No 401 "Invalid API key" | **PASS** (0; failed creates are 503, one 500 `INTERNAL.UNEXPECTED`) |
| `/health/ready` 503 only during the DB outage | **PASS** (+22…+64 s, inside the outage window +2.9…+80 s) |
| No stuck STREAMING rows | **FAIL**: 10 rows PROCESSING for 63 min (a different path from F-E14-1, §9.4.3), then closed by the reaper as FAILED `STT_SESSION_GONE` (§9.4.5) |

### 9.4 Analysis
#### 9.4.1 r2 is not a test of the api fix
The single hope-api pod was on lab-cpu-1, the VM the case stopped (the isolate step moves the pg, Vault and Valkey leaders, not hope-api). Its outage, +1.1 s to +136.7 s, was the pod's own node loss: the container restarted at 03:37:28Z once the node was back. r2 does show RPO 0 and a +89.9 s CNPG switch, and no 401s (the failures are 503/504/timeouts).

#### 9.4.2 r3: F-E14-1 and F-E14-2 fixed
- hope-api's DB errors (`Prisma client error`, "Database is unreachable", "timeout exceeded when trying to connect") run from the stop to +80 s and stop ~5 s after the CNPG switch. In r1 they ran ~17 min. The keepalive and query timeout release the dead connections.
- `/health/ready` reported 503 from +22 s to +64 s (kubelet: 23 failures), so the pod left the Service during the outage and came back after it (F-E14-1's readiness part).
- No 401 in the API log or the probe; the failed creates are 34 × 503 (the driver recorded no error code for them) and one 500.
- One `create` returned 500 `INTERNAL.UNEXPECTED` during the outage: not mapped to 503. Its request is in `api.jsonl.gz`.
- 2 batch jobs submitted at +60 s, during 80 live sessions, were accepted and COMPLETED: the batch cap no longer counts streaming rows (F-E14-3, cap part).

#### 9.4.3 New: 10 STREAMING rows never completed (F-E14-8)
- The 10 earliest sessions (created 03:46:54–03:47:02, all served by STT pod r98wp) ended at 03:50:14. STT's `Removing streaming session via API` waited for a tail flush already claimed for the session (`Tail flush already claimed …; waiting for it`) until 03:51:15, about 61 s.
- The gateway's finalize call has a 30 s timeout: `Session cleanup failed on finalize: timeout of 30000ms exceeded` → `Session removal failed — parked for retry (P1-3)`. The retry succeeded at 03:51:15 but STT returned `teardown_stash_claimed after_wait`, and the gateway logged `Streaming teardown returned no usage summary — no transcribe.stream row was emitted`. The TranscriptionJob row was not updated after creation (updatedAt = createdAt).
- So a teardown slower than 30 s leaves the job row PROCESSING. This is a different path from F-E14-1 (the database was healthy from +80 s; the teardowns were at +110…+171 s). Why the 10 tail flushes took ~61 s is not established; SILO, which takes the recordings, was back to 4/4 at +109 s.
- Row ids: `E-14-raw/e14r3-stuck-streaming-rows.txt`.

#### 9.4.4 Reaper
- r2's 80 rows were closed as COMPLETED at 03:43:56–03:44:00, without an error code, when r3's prep replaced the api pod. The reaper was not involved (rows were 9 min old; window 60 min). The mechanism (finalize retry on shutdown or startup) is not established.
- r3's 10 rows reached the 60-min window at 04:47–04:48Z and were reaped at 04:50:00Z (§9.4.5).

#### 9.4.5 Reaper result for r3's 10 rows
- At the first 5-min tick after the rows turned 60 min old, 04:50:00Z, hope-api logged `Stranded STT streaming jobs closed` with `eligible 10, reaped 10, failed 0, live 0, unknown 0`.
- Database at 04:52Z: all 10 rows `FAILED`, errorCode `STT_SESSION_GONE`, updatedAt 04:50:00.042–04:50:00.186.
- So the F-E14-3 reaper works, but a stranded row stays PROCESSING for **63 min** (03:46:54 → 04:50:00), and it ends as FAILED although the session itself finished and its recording was uploaded (F-E14-8).

### 9.5 F-E14-7: lab-cpu-1 rebooted without `/data`; pods started on empty directories
- lab-cpu-1 booted at 03:49:35Z. Its boot fsck of `LABEL=lab-data` (`/data`, the VM's own local-lvm data disk) replayed the journal, reported `clean`, and was killed by SIGTERM (`Failed with result 'signal'`), so the `nofail` mount was skipped. The same thing happened to lab-cpu-4's medisk disk in E-6 r6 (F-E6-10).
- The local-path volumes then pointed at empty directories on the root disk. Kubelet created them, and two pods started on them:
  - **hope-vault-2** started with an empty raft store (2.6 MB), rejoined, and was unsealed at raft index 1743, the same as the leader: it took a full copy from the leader.
  - **Prometheus** started with an empty database.
  - hope-pg-2 crash-looped; hope-valkey-1, Grafana and Alertmanager could not start (`path … does not exist`).
- Recovery with the user's word ("Yes, mount and restart"): `mount /data` on VM 620 (existing fstab line, no fsck) at 04:16:43Z, which hides but keeps the stray root-disk directories; restart of Vault-2 first (back at index 1704 from its real data, 1743 within ~30 s), then hope-pg-2, hope-valkey-1, Prometheus, Grafana, Alertmanager. At 04:18:43Z: pg 3/3, 2 sync standbys, Vault 3 unsealed with 1 leader and raft spread 0, Valkey 2 replicas, SILO 4/4, 0 pods not ready.
- Prometheus samples from ~03:50Z to 04:17Z went to the root-disk directory, now hidden: those metrics are not in the normal store.

### 9.6 Cleanup and deviations
- r2: probe dropped (db=0 role=0 secret=0 pod=0); SILO deleted: `e14-probe/e14r2-pg-vmstop/` 579 objects (4.4 KiB), `2026/11/27/` 196 MiB / 200, `2026/11/jobs/` 38 MiB / 2. Valkey: 0 keys deleted by the chain (80 sessions not closed then); once closed, 560 keys of the 80 sessions (3.4 MB) unlinked at ~04:23Z (`e2d-keyclean.sh` on r2's window).
- r3: probe dropped (db=0 role=0 secret=0 pod=0); Valkey 560 keys of 80 closed sessions (8.0 MB) unlinked; SILO deleted: `e14-probe/e14r3-pg-vmstop/` 575 objects (4.4 KiB), `2026/11/27/` 1.4 GiB / 854, `2026/11/jobs/` 38 MiB / 2.
- `e14-silo-clean.sh` now uses today's UTC date for the day prefixes (it was fixed at 2026/11/26).
- hope-api's temporary nodeAffinity (r3) restored at 04:16Z.
- Host/guest change with the user's word: `mount /data` on VM 620.
- Stray root-disk directories under `/data` on lab-cpu-1 (hidden by the mount): kept; delete at teardown.
- Disk: pipeline 1787 (api only) grew runner VM 411 by ~39 GB (thin LV 50.18 → 65.87 %); local-lvm 84.38 % before the deploy, 83.80 % after the r3 restore trim.

### 9.7 Findings → guide (r2/r3)
| ID | Finding | Production lesson |
|---|---|---|
| F-E14-1 (r3) | hope-api recovers ≈ 8 s after the CNPG switch; `/health/ready` 503 during the outage only | Fix confirmed for node loss |
| F-E14-2 (r3) | 0 × 401 through the outage | Fix confirmed |
| F-E14-3 (r3) | Batch jobs accepted with 80 live sessions; the reaper only looks at rows ≥ 60 min old | Cap fix confirmed; a stranded row is invisible for an hour by design |
| F-E14-7 | A hard stop can leave a node's local-path data disk unmounted after boot; pods start on empty directories (Vault rejoined from scratch, Prometheus empty) | Never `nofail` a disk that holds PV data without a gate: a systemd mount dependency for k3s (`RequiresMountsFor=/data`), or a node condition that keeps the node NotReady until the mount is there |
| F-E14-8 | A streaming teardown slower than the gateway's 30 s finalize timeout leaves the TranscriptionJob row PROCESSING, even though the retry later closes the session | Complete the job row on the finalize retry (with or without a usage summary), or on the STT session-closed event; find why STT's tail flush took ~61 s |
| F-E14-9 | One `create` got 500 `INTERNAL.UNEXPECTED` during the DB outage | Map it to 503 like the rest |

### 9.8 Caveats (r2/r3)
- One run each; r2 invalid for the api fix.
- `/health/ready` comes from kubelet events (count, first and last), not a per-second watcher.
- The 500's request body and error are in `api.jsonl.gz`; not analysed further.
- Raw data: `E-14-raw/e14r2.tgz`, `E-14-raw/e14r3.tgz` (run dirs and chain logs), `E-14-raw/e14r2-analysis.txt`, `E-14-raw/e14r3-analysis.txt`, `E-14-raw/e14r3-stuck-streaming-rows.txt`, `E-14-raw/e14r3-mount.txt`.

## 10. r4: Postgres primary VM stop on the W12 fix build (2026-11-27)

### 10.1 Summary
**r4 passes every item of the bar.**
- **Recovery:** hope-api recovered about 1 s after the CNPG switch. The switch came at +89.3 s; the last driver error was at +90.3 s and the last `Prisma client error` at +89.4 s.
- **Auth and creates:** 0 × 401. Creates got 47 × 503 and **0 × 500**, so F-E14-9 is fixed.
- **Readiness:** `/health/ready` returned 503 only inside the DB outage (+23…+47 s).
- **STREAMING rows:** **all 80 are COMPLETED and 0 are left PROCESSING**, so F-E14-8 is fixed for this run.
- **RPO 0:** 2 896 commits, 0 lost, 0 in doubt.

**The new 120 s teardown timeout came into play.** 13 finalize calls and 20 removal retries ended with `timeout of 120000ms exceeded`. 22 sessions were parked for retry, and every one succeeded, at attempts 1–5, by 07:46:27Z.

**`stt.stream.job_row_closed_without_summary`:** 0 log lines. `stt_stream_job_closed_without_summary_total` returned no series. Every row closed through the normal path, with a summary.

**New finding (F-E14-10): both STT pods were restarted by their liveness probe during the DB outage.** Neither pod was on the stopped node (lab-cpu-3 and lab-cpu-4).
- The probes failed from 07:43:40 to 07:44:10 with `context deadline exceeded`, and both pods were killed at 07:44:40.
- That restart is what gave the removals `ECONNREFUSED` to `hope-stt` (22 retries, 9 finalizes) and the 120 s timeouts.
- Sessions were unaffected: 80/80 finished, 0 resumes, 0 unacked at the end, 0 errors.

### 10.2 Setup (differences from §9.1)
| Item | Value |
|---|---|
| Build | hope-api, hope-checkpoint-worker, hope-model-publisher on `sha-da09747b` (cicd da09747b7 = dev-2.3 ad8e272ca, pipeline 1788, api-only build), digest `sha256:c9190fcf0f7cc8856d66fca27c671ec1b4f37742cbbe116e078ed078371ddf37`. W12: F-E14-8 teardown timeout setting (120 s) + finalize retry closes the job row; F-E14-9 create 500 → 503. Rolled out 07:32–07:34:37Z by `deploy-build.sh`, KEEP = every other image; lab pin committed (lab repo 69cbd54) |
| Case | `pg:vmstop`, same load and procedure as r3: 80 × 200 s synthetic sessions, API driver, SILO writer, Postgres probe, 2 batch jobs at +60 s. hope-api is pinned with a REQUIRED nodeAffinity In [lab-cpu-2, lab-cpu-3] (it ran on lab-cpu-3) |
| Added | 180 s after the case, a read-only listing of this run's STREAMING rows (`w7/e14/e14-streamrows.sh`) and `stt_stream_job_closed_without_summary_total` (`w7/e14/e14chain-r4.sh`) |
| Approvals | User (L-LAB session, 2026-11-27): "Yes, run r4 with auto-mount": probe role/db/Secret/pod created and dropped, VM stop, this run's test data deleted, and a mount + pod restart if a disk mount was skipped (not needed) |

### 10.3 UTC timeline
| Time (Z) | Event |
|---|---|
| 07:38:40 | Chain start; local-lvm 83.96 %; hope-api pinned (lab-cpu-3); probe up on lab-cpu-3 |
| 07:40:51–07:41:22 | pg switchover hope-pg-1 (lab-cpu-2) → hope-pg-2 (lab-cpu-1); isolate: Vault leader hope-vault-0 (lab-cpu-2), Valkey primary hope-valkey-2 (lab-cpu-4) |
| 07:41:48 | T0: 80 sessions created over ~36 s; driver from +40 s, batch at +60 s |
| 07:43:20.6 | `qm stop 620` (lab-cpu-1, holding hope-pg-2) |
| 07:43:26.7 | first hope-api `Prisma client error` (+6.1 s) |
| 07:43:40–07:44:10 | both STT pods: liveness `context deadline exceeded` |
| 07:43:43–07:44:07 | hope-api readiness 503 (14 kubelet probe failures) |
| 07:44:25 | `qm start 620`; lab-cpu-1 boots, fsck clean, `/data` and `/data-medisk` mounted |
| 07:44:40 | both STT pods killed by liveness; restarted (07:45:11, 07:46:41 started) |
| 07:44:49.9 | CNPG new primary hope-pg-1 (+89.3 s) |
| 07:44:50.0 / 50.9 | last `Prisma client error` (+89.4 s) / last driver error (+90.3 s) |
| 07:45:38.9–07:46:11.3 | 22 session removals parked (P1-3); 07:46:09.6–07:46:27.4 all 22 retries succeeded |
| 07:47:48 | 2 batch jobs COMPLETED |
| 07:48:34 | case done; cluster check green |
| ~07:51:30 | STREAMING rows listed: 80 COMPLETED, 0 PROCESSING |
| 07:51:48–07:52:59 | restore: probe dropped, settings, SILO, api affinity restored; check green |

### 10.4 Results
| Measure | **r4** | r3 (§9.3) | Bar |
|---|---|---|---|
| CNPG new primary after the stop | +89.3 s | +74.7 s | — |
| Probe commits / lost / failed / in doubt | 2 896 / **0** / 68 / 0 | 17 588 / 0 / 64 / 3 present | — |
| Probe failures window; longest commit gap | +2.9…+88.4 s; 92.3 s | +2.9…+99.2 s; 100.4 s | — |
| API driver non-2xx | **47 × 503** (4 `GATEWAY.DOWNSTREAM_UNAVAILABLE`, 43 without a code), +1.1…+90.3 s; 126 creates + 126 deletes 2xx | 34 × 503, **1 × 500** | — |
| **API recovered after the CNPG switch** | **≈ 1.0 s** ✓ | ≈ 7.7 s | ≤ ~30 s |
| hope-api DB errors (`Prisma client error`) | 224 lines, +6.1…+89.4 s | +0…+80 s | — |
| **401 "Invalid API key"** | **0** ✓ (api log: 0 lines) | 0 | 0 |
| **500 on creates** | **0** ✓ (api log: 0 `INTERNAL.UNEXPECTED`) | 1 | 0 |
| **`/health/ready` 503** | **14 kubelet failures, 07:43:43–07:44:07 (+23…+47 s)** ✓ | +22…+64 s | DB outage only |
| `/api/v1/health` non-200 (watcher) | 18 × `000`, +26…+91 s | 15 × `000` | — |
| Audit check (2xx write ↔ AuditLog row) | 252 / 252 ok | 123 / 123 | — |
| Sessions: finished / resumes / unacked at end / errors | 80 / 0 / 0 / 0 | 80 / – / 1 175 / 0 | — |
| Batch jobs | 2 / 2 COMPLETED | 2 / 2 | — |
| **STREAMING rows left PROCESSING** | **0** ✓ (80 COMPLETED, listed 180 s after the case) | 10 | 0 |
| `stt.stream.job_row_closed_without_summary` / metric | 0 lines / no series returned | — | — |
| Teardown: finalize failures | 13 × `timeout of 120000ms`, 9 × `ECONNREFUSED 10.43.181.78:8861` | 10 × 30 s timeouts | — |
| Teardown: parked / retries failed / retries succeeded | 22 / 42 (20 × 120 s timeout, 22 × ECONNREFUSED) / **22** (attempt 1: 5, 2: 3, 3: 7, 4: 3, 5: 4) | 10 parked, closed without summary | — |
| STT pods restarted by liveness | **2 of 2** (07:44:40) | not seen | — |
| SILO writer | 586 / 586 ok | 575 / 575 | — |
| Disk mounts after the hard stop | both mounted | `/data` skipped (F-E14-7) | — |

Verdict against the brief's bar:
| Bar item | r4 |
|---|---|
| hope-api recovers within ~30 s of the CNPG switch | **PASS** (≈ 1 s) |
| No 401 | **PASS** (0) |
| `/health/ready` 503 only during the DB outage | **PASS** (+23…+47 s, inside +2.9…+88.4 s) |
| 0 STREAMING rows left PROCESSING | **PASS** (0 of 80) |
| 0 × 500 on creates | **PASS** (0; 47 × 503) |

### 10.5 Analysis
- **F-E14-8 fixed in this run.** Teardowns again ran long, but this time because STT was restarting (F-E14-10).
  - The gateway waited up to 120 s, parked what failed, and its retries all succeeded within ~50 s.
  - Every job row was completed with a usage summary; the closed-without-summary path was not needed.
  - The fallback path, a retry that closes the row with no summary, was therefore not exercised.
- **F-E14-9 fixed.** Every failed create is a 503; there were no 500s.
- **Readiness is a little optimistic.** `/health/ready` went back to 200 at about +47 s, roughly 42 s before Postgres accepted writes again (+89 s). Creates in that interval still got 503 from the handlers, so clients saw a correct error, but the pod was in the Service while it could not serve writes.
  - A likely cause is a readiness check that a non-writable path satisfies. This was not investigated.
- **F-E14-10 (new): both STT pods failed liveness during the DB outage and were restarted.** The probe is `/api/v1/health/live`, 30 s period, 5 s timeout, threshold 3.
  - Neither pod was on the stopped node, and there was no kernel lockup on lab-cpu-4.
  - The cause is **not established**:
    - Pod cm4z5 logged `stt.effective_config.fetch_error` at 07:44:46, close to the restart.
    - Pod 9xr59's log is silent from 07:42:39 to its restart (`E-14-raw/e14r4-stt-previous.txt.gz`).
    - Hypothesis: the liveness handler waits on work blocked by the database outage, either a configuration fetch through hope-api or a DB-backed check.
  - Impact here: no session loss, but a DB outage restarts the whole STT tier, and a liveness probe should not depend on downstream health.
- **CNPG took +89.3 s** to promote, against +74.7 s in r3 and +102 s in r1: node-loss detection dominates, as before.

### 10.6 Cleanup and deviations
- **Probe:** dropped at restore (db=0 role=0 secret=0 pod=0); batch engine back to dramatiq; entitlement override removed.
- **Valkey:** this run's 80 closed sessions, 622 keys (265.7 MB), unlinked.
- **SILO deleted:**
  - `e14-probe/e14r4-pg-vmstop/`: 586 objects (4.5 KiB)
  - `2026/11/27/` recordings: 216 MiB, 217 objects
  - `2026/11/jobs/`: 38 MiB, 2 objects
  - `hope-audio/2026/11/27/`: 680 MiB, 400 objects
- **hope-api:** its temporary nodeAffinity was restored at 07:52Z, rolled out.
- **Mounts:** no fix was needed.
- **Disk:** local-lvm 84.08 % after the restore trim. Pipeline 1788 grew runner VM 411 by about 39 GB (thin LV 50.29 → 65.95 %).
- **Deviation:** `logs.tgz` holds only the restarted STT containers. The pre-restart logs were fetched afterwards with `--previous`.
- **E11-D4,** done in the same session on the user's word ("Yes, drop both", 07:38Z): role `streaming_source` dropped (0 left on pg-1/2/3) and Secret `hope-pg-migration-source` deleted, after checking there were no references (no externalClusters, 0 sessions, 0 owned objects).

### 10.7 Findings → guide (r4)
| ID | Finding | Production lesson |
|---|---|---|
| F-E14-8 (r4) | With the 120 s teardown timeout and the closing retry, 0 of 80 STREAMING rows were left PROCESSING after a node loss; 22 parked removals all succeeded | Fix confirmed. The no-summary fallback was not exercised |
| F-E14-9 (r4) | 0 × 500 on creates during the DB outage (47 × 503) | Fix confirmed |
| F-E14-10 | Both STT pods failed liveness (5 s timeout) during a Postgres outage and were restarted; cause not established | Liveness must not depend on the DB or on hope-api; check what `/health/live` waits on in STT (event-loop blocking during the effective-config fetch is the first suspect) |
| F-E14-11 | hope-api `/health/ready` returned 200 ~42 s before Postgres accepted writes | Make readiness check the writable primary (or the pool's ability to get a write connection), or accept it as designed and document it |

### 10.8 Caveats (r4)
- One run.
- `/health/ready` comes from kubelet events, not a per-second watcher.
- The closed-without-summary metric returned no series: either it was not incremented or it is not exported. 0 log lines supports "not incremented".
- STT's own view of the 22 slow teardowns comes from the restarted containers only.
- **Raw data:**
  - `E-14-raw/e14r4.tgz`: the run dir and the chain log
  - `E-14-raw/e14r4-analysis.txt`
  - `E-14-raw/e14r4-stt-previous.txt.gz`: the pre-restart STT logs

## Scripts and how to reproduce
- Scripts and operator steps: hope-v2-deployment: `deployment/k8s/overlays/lab-multinode/w7/e14/README.md`.
- Entry scripts (pve-node1): `systemd-run --unit=e14chain-r4 bash /root/e14/e14chain-r4.sh` (r1 `e14chain.sh`, r2 `e14chain-r2.sh`, r3 `e14chain-r3.sh`); one case: `e14-case.sh <run> <pg|vault|silo> <podkill|vmstop>`.
- Raw data: `E-14-raw/` (`e14.tgz`, `e14r2.tgz`, `e14r3.tgz`, `e14r4.tgz` with analysis files; `e14-analyse.py`).

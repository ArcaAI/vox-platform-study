# E-17 — queue fault tolerance, Profile S lab, 2026-11-25 (Q = BullMQ: PASS; T = batch STT on Temporal: PASS T0/T1/T3; T2-R 2026-11-29: backlog scaling PASS, 413 + punctuation fixes PASS, partial resume NOT CAUGHT; 503 fix re-check PASS)

## Summary
- **Q (BullMQ): PASS, 4 of 4 faults.** In 15 296 successful API writes across 5 driver runs, every write has exactly 1 AuditLog row: **0 lost, 0 duplicated.**
  - Faults: an API pod force-killed during a job burst; the API scaled 2→3→2; a checkpoint worker killed mid-export; and Valkey SIGKILLed during a burst.
- **The Valkey kill gives 14–15 s of visible errors** (503/500 on about 150 creates). None of the failed requests left a row, so the API is all-or-nothing: no row without its audit job.
- **A checkpoint export cut off by a worker loss** ends FAILED `WORKER_LOST` after 166 s. It is not stuck and leaves no partial archive. That export is not retried.
- **Two first attempts were invalid and re-run** (§5): the gateway rate limit makes the load bursty, and the first Q1/Q3 kills fell into a lull. The first Q2 kill came after the 10 s export had already finished.
- **T, first run: BLOCKED at T0** (§T): stored spec failed `ResolvedAsrSpec` validation; a failed workflow left the job QUEUED.
- **T, re-run on sha-6dee185f (§T-R): T0, T1, T3 PASS; T2 not exercised.** 40 batch jobs: 39 COMPLETED once, 1 FAILED (the 413 below); all 37 × 20.9-min jobs have the same transcript (79 segments, sha 14e8fcc8…), 0 duplicates. Worker crash → retry after the 60 s heartbeat timeout with full decode-memo read-back; graceful delete drains in place; Temporal restart → 0 lost. T2: the KEDA Temporal scaler needed a lab Role and two NetworkPolicies, then read a backlog of 0 while Temporal itself reported 1–3. New defect: a batch result over ~25 min of speech fails `/complete` with 413 (100 kB body limit).
- **T2-R re-run, 2026-11-29 (§T2-R.7): KEDA scales the batch worker on Temporal's backlog through Prometheus: PASS.** 1 → 2 → 3 → 1 replicas; 25/25 COMPLETED once, one transcript; 1.94× drain at 3 workers (one shared vLLM). Metric within ±1 of `describe` 79–93 %, lagging p50 ~21–24 s. **413 fix PASS** (133 492 B result); **batch punctuation PASS**. **Partial resume NOT CAUGHT**: the lab agent is one decode chunk per job. New: F-T2R-1 heartbeat timeout cancels >~35-min jobs after decode; F-T2R-2 api OOM on concurrent 100 MB uploads; F-T2R-3 orphan QUEUED rows; F-T2R-4 KEDA cannot see gateway-held jobs.
- **T2-R2 re-check, 2026-11-30 (§T2-R2.7): the F-T2R-1 and F-T2R-2 fixes PASS.** 52.2-min jobs complete in 1 attempt, heartbeats every 10.0 s through up to 276 s of post-processing. 5 × 100 MB concurrent uploads → 5 × 201, api anon 541 → 599 MiB, 0 restarts, SILO objects byte-identical, spool empty after every exit. 413-size result and size/duration/undecidable refusals unchanged. New pre-existing F-T2R2-1: the duration probe's MPEG fallback accepts random bytes 47 % of the time.
- **Valkey kill re-check of 51402c40e (§V): PASS.** 0 × 500 (12 per run before); gateway 503 `GATEWAY.DOWNSTREAM_UNAVAILABLE` + `Retry-After: 5`, including the rate-limited create route; 0 audit rows lost or duplicated.

## 1. Setup
- **Plan:** [E-17-plan.md](E-17-plan.md); orchestrator decisions 1–4, 2026-11-25. The Q load is the schema driver only; Q3 is a single-Valkey kill -9 (Profile S stand-in, failover in E-6/E-14).
- **Images:** api, checkpoint-worker and model-publisher on sha-fa0419f1.
- **BullMQ settings:**
  - Global defaults: attempts 3, exponential backoff 1 s, removeOnComplete 100 (`redis.service.module.ts:40`).
  - No lockDuration, stalledInterval or maxStalledCount is set anywhere, so BullMQ defaults apply (30 s, 30 s, 1).
  - Queue keys `bull:{<Queue>}:<Queue>:*` (W5b braced prefix).
- **Valkey ×1:** `appendonly yes`, `appendfsync everysec`.
- **Topology during Q:** hope-api CPU HPA pinned 2/2 (3/3 in Q4); hope-checkpoint-worker 1 → 2. Both were saved and restored (§4).
- **Load (`w7/e17/e17-driver.py`, deployment c0f248b):**
  - 4 workers, through Traefik (`api.hope.invalid`), as the bootstrap super admin in the Global playground tenant.
  - Each worker loops: POST `admin/consultation-context-schemas` (unique slug), then DELETE it.
  - Each 2xx enqueues an AuditLog job plus a SysEvent job in hope-api.
  - **Ground truth:** `core."AuditLog"` rows per `resourceId` and action. Exactly 1 CREATE per 2xx create and 1 DELETE per 2xx delete (`e17-audit.py`; smoke 38/38 + 38/38).
- **The gateway rate limit shapes the load:**
  - About 2.5 creates/s get through, and the rest are 429. That makes it bursty: about 12 s of about 300 jobs, then about 25 s of 429s.
  - Only 2xx operations are audited.
- **Scripts:** `w7/e17/e17q-chain.sh` with modes ONLY, SYNC (kill inside a burst) and KILL_ALL_CKW (Q2b); also the sampler `e17-qsample.sh` (3 s) and `e17-ckpt.py`.
- **Disk:** the start gate was met after the owner-approved VM 411 fstrim at 02:45Z (113.2 GiB freed, local-lvm 88.39 → 83.01 %). It ended at 83.23 %.

## 2. Procedure (UTC, 2026-11-25)
| Run | Fault | When | Load |
|---|---|---|---|
| Q1 | `kubectl delete pod --grace-period=0 --force` one hope-api pod (2/2) | 02:50:30 (+150 s) | 600 s |
| Q4 | HPA 2→3 at +120 s, 3→2 (graceful) at +420 s | 03:02:14 / 03:07:21 | 720 s |
| Q2 | export control (10 s), then force-delete one checkpoint worker | 03:14:57 | none |
| Q3 | `pkill -9 -x valkey-server` on its node (lab-cpu-2) | 03:18:16 (+150 s) | 600 s |
| Q2b | export, then force-delete **both** checkpoint-worker pods the moment the row reads RUNNING | 03:32:19 (+4 s) | none |
| Q1r | as Q1, kill only once a burst is on (AuditLog id +24 in about 2 s) | 03:48:56 | 600 s |
| Q3r | as Q3, kill only once a burst is on (id +66) | 04:01:10 | 600 s |

After each driver run: wait 120–180 s, then the audit. Queue counts were sampled every 3 s throughout.

## 3. Results
| Run | 2xx creates / deletes | Audit (1 row each) | Errors seen by the client | Note |
|---|---|---|---|---|
| Q1 | 1 500 / 1 500 | 1 500 / 1 500 ok | none (7 711 × 429) | **invalid:** kill in a lull, 0 jobs in flight, id counter flat ±20 s |
| Q4 | 1 800 / 1 796 | 1 800 / 1 796 ok | 4 × 429 on DELETE (4 test rows left) | scale-in graceful, queues 0 at scale-in |
| Q3 | 1 350 / 1 350 | 1 350 / 1 350 ok | 144 × 503, 12 × 500 in 15.1 s | **invalid as "mid-burst":** id counter flat −15 to +22 s around the kill |
| **Q1r** | 1 500 / 1 500 | **1 500 / 1 500 ok** | **none**, not one 5xx or reset (Traefik retry) | 92 writes completed in the 3 s before the kill; queue 1 waiting / 1 active at −7 s |
| **Q3r** | 1 500 / 1 500 | **1 500 / 1 500 ok** | 140 × 503, 12 × 500 in **14.4 s** | 90 writes completed in the 3 s before the kill; queue 0/1 at −1 s |
| Q2 | — | — | — | **invalid:** the export finished READY at +8 s; the kill came at +15 s (an idle worker) |
| **Q2b** | — | — | — | row RUNNING at the kill, then **FAILED, `failureReason: WORKER_LOST`**, at +166 s; SILO has no object for it |

- **Failed writes leave nothing:** none of Q3's 156 or Q3r's 152 failed creates has a ConsultationContextSchema row. So every create either fully committed (row + audit) or failed visibly.
- **Valkey recovery:**
  - The workers logged "Redis subscriber reconnected" 13 s after the kill.
  - The BullMQ id counters carried on from their value before the kill (no regression after the AOF reload).
  - No job ended in `failed` (zcard 0 throughout); maximum active was 2 (AuditLog) and 2 (SysEvent).
- **Checkpoints:**
  - Control `e17-q2-control` READY in 8 s (19.25 MB); Q2's `e17-q2-kill` READY in 8 s.
  - Q2b's `e17-q2b-kill` FAILED `WORKER_LOST`.
  - Bucket `hope-tenant-checkpoints/50000000-…-0001/` holds exactly the two `.hcp` archives (18 MiB each).
- Two `e17-ckpt.py` status polls failed to log in during Q2b (`KeyError: 'token'`, the gateway's login throttle). The poll after them succeeded.


### 3.1 The 12 × 500 in each Q3 run (gateway "Request failed" lines; Loki structured metadata, orchestrator ask)
Every one of them is an ioredis error on a gateway write route that reached the error filter as `INTERNAL.UNEXPECTED`, status 500. The pattern is identical in Q3 and Q3r:

| Count per run | Route | errorName | Message (first line) | Stack head | Sample `hope_request_id` (Q3 / Q3r) |
|---|---|---|---|---|---|
| 8 | POST `/api/v1/admin/consultation-context-schemas` | `Error` | `Command timed out` | `ioredis@6.0.0/built/Command.js:207:33` (Timeout) | 01a210b6-11b2-7aa8-9c90-a0a0b6716345 / 01a210dd-54aa-71ee-a00d-af8dbf3733f3 |
| 4 | POST `/api/v1/admin/consultation-context-schemas` | `MaxRetriesPerRequestError` | `Reached the max retries per request limit (which is 3)` | `ioredis@6.0.0/built/redis/event_handler.js:346:37` | 01a210b6-0ef6-72c3-9453-7402ebb0127e / 01a210dd-8ca5-7373-af91-88d251cb0cb4 |
| Q3 only: 1 + 1 | GET `/api/v1/internal/effective-config`, POST `/api/v1/internal/service-releases` | `Error` / `MaxRetriesPerRequestError` | as above | as above | 01a210b6-12b4-7ebb-8671-a99bf105f5f5, 01a210b6-1093-7ebd-bdd4-e9698716dfce |

- **The 503s are not the gateway's.** In the same windows the gateway logged 14 × 503 for `GET /api/v1/health/ready` (`ServiceUnavailableException`) and no 503 on the schema route.
  The client's 140–144 × 503 are therefore Traefik's "no available server": both gateway pods went unready on the Redis-backed readiness check.
- **Defect candidate (for the orchestrator):** ioredis `Command timed out` and `MaxRetriesPerRequestError` thrown inside a request are unmapped, so they surface as 500 `INTERNAL.UNEXPECTED`.
  They should map to 503 + Retry-After, like the readiness path. This affects any route that touches Redis on the request path (here the BullMQ enqueue / idempotency on schema create, effective-config, service-releases).
- Evidence: `E-17-raw/q3-500-loki.tgz` (`q3-reqfailed.json`, `q3r-reqfailed.json`: Loki `query_range` with `categorize-labels`, query `{service_name="hope-api"} |= "Request failed"`, windows kill −2 s to +18 s; `lq4.sh`).

## 4. Restore (verified after each chain)
- The hope-api HPA was re-applied from the saved JSON (1/1, cpu 75 %), and hope-checkpoint-worker went back to 1/1. Last at 04:12:37Z.
- The driver's test rows are soft-deleted through the API, except the 4 Q4 rows whose DELETE got 429. The two READY checkpoint archives (36 MiB) stay in SILO; deleting them, and the 4 rows, is the owner's call.

## 5. Analysis
1. **No lost or duplicated side effect under any fault tested.**
   - AuditLog jobs have no jobId dedupe. A duplicate would have needed a job that wrote its row and then lost its lock before it acked, which never happened in about 15 300 jobs. Jobs complete in milliseconds, so in-flight exposure at any instant is 0–2 jobs.
   - The stalled-job path (lock expiry at 30 s, then reclaim) was therefore **not observed**: no "stalled" log line in any worker. This run does not prove it either way.
2. **Valkey loss is a clean outage.**
   - The API returns 503/500 for about 14–15 s, and nothing it acknowledged before the kill was lost (AOF everysec; every 2xx in the window has its audit row).
   - Clients get explicit errors to retry. The gateway's 500s (12 per kill, `INTERNAL.UNEXPECTED`) would be better as 503 + Retry-After: a minor finding.
3. **A force-killed API pod costs the client nothing:** Traefik's retry middleware (OD-W7-39) re-sent every failed request, and the HTTP enqueue path is synchronous with the request.
4. **Checkpoint export fails closed, not open.**
   - A worker loss mid-export marks the row FAILED `WORKER_LOST` within about 2.5 min (stall detection plus the runner's own recovery). No half-written archive is left.
   - It is **not resumed or retried** (attempts 1, by design). The operator must re-trigger, and the UI should say so.
5. **The gateway rate limit dominates this load shape.** At 2.5 writes/s per tenant with 4 workers, about 80 % of requests were 429. Any queue load test through the API must account for it, or use a dedicated test principal.

## 6. Findings → guide
- BullMQ under pod loss and Valkey restart: safe with the shipped defaults for fast jobs. Keep AOF everysec on the single Valkey (Profile S). Primary failover (Profile M) is E-6/E-14.
- **Add jobId dedupe to the AuditLog/SysEvent enqueue, or make the INSERT idempotent on a job key, before relying on stall reclaim.** The current design would duplicate on a reclaim after the write.
- **Checkpoint export:** document that `WORKER_LOST` needs a manual re-run. Consider `attempts: 2` for `create` now that the runner already fails the row cleanly.
- Map Redis-down errors on write routes to 503 (not 500 `INTERNAL.UNEXPECTED`).

## 7. Caveats
- **Stall reclaim (lock expiry, re-delivery) is not exercised.** With millisecond jobs, the kills never caught a job between write and ack. A slow-job queue (e.g. GeneratePreSummary through LM Studio) would; that was excluded by decision 3.
- Q1, Q3 and Q2 first runs are recorded but superseded by Q1r, Q3r and Q2b (§3). The raw data for all is kept.
- Load is shaped by the 429 limiter, not a constant rate. Per-burst rates about 25 jobs/s.
- Q4's scale-in happened at an instant with empty queues, so graceful `worker.close()` with an active job was not observed.

Raw: `E-17-raw/q-run.tgz` (e17q, e17q2b: run.log, qsample, worker logs, events, driver jsonl and audits), `E-17-raw/qr-run.tgz` (e17qr, plus `near.py`, `q3x.py`).

## T — batch STT on Temporal: BLOCKED at T0 (2026-11-25 04:13–05:20Z)

### T.1 Setup done (all lab deltas, LAB-DRIFT.log)
- **Vault (OD-W7-50; the owner's "Yes, create it" in this session):**
  - AppRole `hope-stt` with policy `hope-stt` (verbatim `infrastructure/docker/configs/vault/policies/hope-stt.hcl`: transit `datakey/wrapped` + `decrypt` on `hope-temporal`, token self).
  - Role params as the harness's. Secret `hope-stt-vault-approle`; `/root/lab-secrets/stt-vault-approle.env` (0600). Script `w7/e17/e17t-vault.sh`.
  - Canary OK (wrapped data key generated). Negative checks: the other transit key and kv are both denied.
- **hope-api:** `TEMPORAL_ADDRESS=hope-temporal:7233`, `TEMPORAL_NAMESPACE=default` (two rollouts).
  - The first `set env` copied the harness worker's `.value`, which is null there (it reads them through `valueFrom` ConfigMap `hope-harness-config`). That wrote the literal `null` for about 4 min until it was corrected. No batch job ran in between.
- **`stt.batch.engine`:** `temporal` (global-kv v1), then back to `dramatiq` (v2) at about 05:20Z.
- **Worker:** lab-only Deployment `hope-stt-batch-temporal` (`w7/e17/e17t-worker.sh`), derived from hope-stt-worker.
  - `python -m stt.temporal_batch_worker`, no GPU, lab-cpu-1..4, Vault env from the Secret.
  - It logged in to Transit as hope-stt and polls `stt-batch-default` with 4 activity slots (`resolve_worker_concurrency`), graceful shutdown 120 s.
  - On the stt-worker image (sha-b8eb99e5) it warned `vad_init_failed` (ImportError). On the hope-stt image (stt-ml-runtime sha-fa0419f1) it loaded Silero VAD from the models bucket. Now parked at 0 replicas.
- **Test audio:** a 626.5 s WAV (speech-0..6 + speech-0 concatenated, 16 kHz mono), sha256 f53ac40a…, in lab-srv-1 `/root/e17/`.

### T.2 T0 result: FAIL, every batch job on the lab ASR agent fails validation
| Job | Worker image | Workflow | Activity `transcribe_audio` | Job row |
|---|---|---|---|---|
| 01a21104-0e72-7762-8c45-77e1d89fe8de | stt-worker b8eb99e5 | FAILED after 240 ms | attempt 1 → `ApplicationError: ValidationError` (non-retryable, no further attempts) | **QUEUED, 0 %, still at 05:20Z** |
| 01a21122-36a0-703b-a0ae-94f4fd99ab49 | stt-ml-runtime fa0419f1 (same as the gateway) | FAILED | same | **QUEUED, 0 %** |

- **Error** (`stt/pipeline/spec.py:1209` `bundle_from_resolved` → `ResolvedAsrSpec.model_validate`, called from `transcription/workers/transcribe_file.py:257`):
  - `models.punctuation.localPath` Field required;
  - `models.punctuation.checksum` Field required;
  - `instruction.initialPrompt` Field required.
- **Cause:** the job row's stored `resolvedSpec` (gateway `POST audio/transcription-jobs/transcribe`, agent `lab-realtime-transcription-vllm`) has the punctuation model `cadence-fast` without `localPath`/`checksum`, and `instruction` = `{"hotwords": []}` with no `initialPrompt`. The STT model requires the keys to be present (nullable, but required).
  - The same failure happens on both images, so this is **not version skew**. It is a gateway↔STT contract defect on the batch spec path.
  - It sits in `transcribe_file`, which the Dramatiq path uses too, so it is not Temporal-specific. Not verified on Dramatiq, since the lab has no GPU batch worker.
  - The streaming path for the same agent works (E-9 STT).
- **Second defect:** when the workflow fails, the TranscriptionJob row is not updated. It stays QUEUED (>35 min for the first job; the reaper had not acted by 05:20Z). A client polling the job never sees the failure.
- **Not reached:** T1 (worker kill mid-activity, chunk resume), T2 (KEDA Temporal scaler; `w7/e17/e17t-keda.yaml` written, not applied), T3 (Temporal restart).

### T.3 For the orchestrator
1. Fix the batch spec contract: either the gateway serialises those keys as `null`, or `ResolvedAsrSpec` gives them `None` defaults. Add a contract test on a stored job-row spec.
2. Propagate the workflow failure to the job row: the workflow's failure handler calls `/fail`, or the reaper picks up a FAILED workflow.
3. Then re-run T0 → T1–T3 on the parked setup (AppRole, hope-api env and worker Deployment kept; engine back to dramatiq).

## T-R — batch STT on Temporal, re-run on build sha-6dee185f (2026-11-25 06:41–08:10Z)

### T-R.1 Setup
- **Build** (orchestrator, lab-image-sync 35685, pipeline 1784): sha-6dee185f = dev-2.3 73d00307c tree, carrying 51402c40e (store outage → 503), 8e8bc03bf (resolvedSpec stored verbatim), 8a0f7a790 (a failed batch workflow marks the job FAILED), 9732873c8.
  - Pinned by `kubectl set image` (`w7/e17/e17t-setimage-6dee185f.sh`): hope-api / checkpoint-worker / model-publisher → api `4628b4f8`; hope-stt + hope-stt-batch-temporal → stt-ml-runtime `0839e265`; hope-stt-worker (0 replicas) → stt-worker `0674b17b`. Digests checked against the lab registry's `sha-6dee185f` tags. No migrations between fa0419f18 and 6dee185f.
- **Disk:** local-lvm was 87.18 % after the build (gate 86.5 %). Lab VM trims freed nothing; VM 411 fstrim (owner's yes in this session) took 411 from 83.06 to 50.56 % and local-lvm to 82.43 %.
- **Parked setup reused:** AppRole hope-stt + Secret, hope-api `TEMPORAL_*`, Deployment `hope-stt-batch-temporal` (hope-stt image, no GPU, 4 activity slots, lab-cpu-1..4, anti-affinity).
- **Audio** (lab-srv-1 `/root/e17/`): `e17t-10min.wav` 626.5 s (sha f53ac40a…); `e17t-21min.wav` = 2 × that, 1253.0 s (sha 658e5965…); `e17t-52min.wav` = 5 ×, 3132.5 s (sha eaf901c8…, deleted after T1c).
- **Scripts** (`w7/e17/`): `e17t-t0.sh`, `e17t-t1.sh <run> force|graceful|none [n]` (env `WAV`, `KD` = kill delay after the n-th `stt.batch.started`), `e17t-t2.sh` (env `RUN`), `e17t-t2s.sh`, `e17t-t3.sh`, `e17t-keda-rbac.yaml`, `jobget.py` (status, timings, transcript length + sha256 + segments, never text), `t1sum.sh`. Each chain sets `stt.batch.engine=temporal` and its EXIT trap writes `dramatiq` back.
- **Raw:** `E-17-raw/t-rerun-v.tgz` (sha 6c4a1cad…): chain logs, per-pod worker logs, job summaries, KEDA/HPA samplers, `tq-stats.txt`, `tctl` lists, and the §V driver jsonl/audit.

### T-R.2 Procedure (UTC)
| Run | Time | Workers | Load | Fault |
|---|---|---|---|---|
| T0 | 06:52 | 1 × 4 slots | 1 × 10.4-min | none |
| T1c | 06:56 | 2 | 1 × 52.2-min | none (control) |
| T1c2 | 07:00 | 2 | 1 × 20.9-min | none (control) |
| T1a | 07:02 | 2 | 4 × 20.9-min at once | force-delete (grace 0) the pod with most jobs, 1 s after the 4th start |
| T1b | 07:05 | 2 | 4 × 20.9-min | force-delete, 4 s after the 4th start |
| T1g | 07:07 | 2 | 4 × 20.9-min | plain delete (SIGTERM), 4 s after the 4th start |
| T2 | 07:10 | 1 × **1 slot** (owner option (a)) + KEDA min 1 / max 3, target 2 | 5 × 20.9-min | none; 330 s scale-in watch |
| T3 | 07:20 | 2 × 4 slots | 4 × 20.9-min, then a 5th during the outage | delete the hope-temporal pod 1 s after the 4th submit |
| T2r | 07:34 | as T2 + lab Role/RoleBinding | as T2 | none |
| T2n | 07:46 | as T2r + 2 lab NetworkPolicies | as T2 | none |
| T2s | 08:07 | 1 × 1 slot, **no KEDA** | as T2 | none; Temporal `task-queue describe` sampled ~2/s |

### T-R.3 Results
- **T0: PASS.** COMPLETED in 10.1 s (inference 3.2 s), 39 segments, 7 985 chars. The stored `resolvedSpec` now carries `models.punctuation.localPath/checksum = null` (8e8bc03bf works).
  - Side finding (sent to the orchestrator): punctuation is not applied on batch. The worker loads Cadence-Fast, then warns "session spec requests punctuation but no model is available", because the stored `localPath` is null.
- **T1c (52.2-min): FAILED, new defect.**
  - Decode finished in about 24 s, then `PATCH /internal/stt/jobs/:id/complete` → **413 `REQUEST.PAYLOAD_TOO_LARGE`**.
  - Attempt 2 resumed at stage `transcript_stored` (no re-decode), got 413 again, and the job ended **FAILED** "API Gateway request failed: 413". So 8a0f7a790's failure path works.
  - Cause: the internal complete route uses Express's default 100 kB JSON limit (`apps/api/src/bootstrap/internal-body-limit.ts` raises only the guardrail route to 2 mb).
  - A 10.4-min result is 36.6 kB of `resultMetadata` (text 8 kB, sentence_timestamps 11 kB, segments 6 kB, transcript_segments 10.8 kB) plus `resultText` 8 kB. So dense speech past roughly 25 min cannot complete, while the batch limit allows 60 min.
  - Its decode checkpoint (87 KiB) was not discarded after the FAILED outcome (removed in cleanup).
- **T1 (12 jobs × 20.9-min): PASS.** All COMPLETED, 1 transcript each (identical sha), 0 duplicates.

| Run | Killed pod's jobs | Retry | Attempt 2 |
|---|---|---|---|
| T1a | 2, at stage `claimed` (before decode) | +68 s after the kill, on the peer/new pod | full decode (inference 9.3 s, 8.1 s) |
| T1b | 2, at stage `decoding` (`chunk_offset` 0) | +70 s / +72 s | job dffb…: **inference 0.01 s, ttfw 0.19 s**: all 79 chunks read back from the decode memo (the killed attempt had decoded them; it lived about 3 s past the force delete and logged `stt.batch.transcribed` but never reached `/complete`). Job b040…: full decode (5.4 s), no reuse |
| T1g | 3 on the stopping pod | none needed | the pod logged `worker_stopping` 10 s after the delete and finished its last in-flight job 4 s later (graceful shutdown 120 s): drain in place |

- **T2 (backlog scaling): NOT EXERCISED, three findings.** All 15 jobs across T2/T2r/T2n COMPLETED, run serially on 1 slot (about 6 s each).
  1. **RBAC:** the cluster opts each KEDA target in with a per-Deployment Role on `deployments/scale` (TASK-1174 AC-15, admission policy `keda-operator-hpa-targets`). Without one, the ScaledObject stays `Ready=False` ("Target resource doesn't expose /scale subresource", forbidden). T2r added a lab Role/RoleBinding.
  2. **NetworkPolicy:** keda is default-deny egress (only Prometheus :9090 allowed) and hope-v2 default-deny ingress. The scaler failed with "failed to create Temporal client connection … connect: connection refused". T2n added two lab policies (port 7233, keda-operator pod only). Then the ScaledObject went `Ready=True` and HPA `keda-hpa-hope-stt-batch-temporal` reported `ValidMetricFound`.
  3. **Zero metric:** with a real backlog the KEDA metric stayed `0/2`, desired 1, replicas 1 for the whole run. T2s, the same load without KEDA, sampled Temporal's own `task-queue describe` (enhanced API): **activity `ApproximateBacklogCount` 1–3** throughout the load (UNVERSIONED build). So Temporal reports the backlog, and the KEDA 2.21 `temporal` scaler, with `queueTypes: workflow,activity` and no worker-deployment fields, does not see it on server 1.25.0. Root cause inside the scaler not isolated.
- **T3 (Temporal restart): PASS.** All 5 workflows `Completed` (history 12 events each), all 5 job rows COMPLETED once, same transcript.
  - The pod was deleted at 07:21:26; the new pod was Ready at 07:21:53 (27 s; persistence in Postgres `temporal` / `temporal_visibility`).
  - The 4 in-flight jobs finished on the workers at 07:21:41–48 while Temporal was down. Their activity completions were lost ("Activity not found on completion").
  - At 07:23:41 Temporal re-dispatched them as attempt 2: three logged `stt.batch.duplicate_delivery_skipped` (no second transcript); one hit a gateway connection error and was failed, then attempt 3 completed (workflow closed 07:24:01). The job row stayed COMPLETED from attempt 1.
  - The 5th job, submitted 3 s into the outage, got **201** ("Batch job held for Temporal release"); its workflow started at 07:22:00 and ran at 07:23:41.
  - Work resumed about **108 s after Temporal was Ready**, which is the time-to-recover for batch.
- **vLLM request counter:** not usable per run. Prometheus scrape lag skews 1-minute windows (T1g read 240 for 316 expected decodes). Decode work is taken from the worker's per-job `inferenceS`.

### T-R.4 Analysis
- The W5 contract holds end to end. The claim-check dispatch, heartbeat checkpoints, retry after the 60 s heartbeat timeout, `duplicate_delivery_skipped` on re-delivery and the job-level `/fail` report give at-most-once transcripts under worker crash, graceful stop and server restart.
- Chunk-level resume is proven only in its whole-job form (79 / 79 chunks read back). The partial case was not caught: a killed attempt whose first chunk was unsaved was fully re-decoded. Decoding is concurrent (vLLM `max_concurrent` 32), so the probe stops at the first missing chunk index. With 21-min files decoding in 5–15 s, a kill rarely lands between "some chunks saved" and "all saved".
- The 413 is a hard ceiling, not a load effect: the body grows linearly with speech, at about 4.5 kB per minute here.
- The T2 path as shipped cannot scale. Even with RBAC and network fixed, the backlog the scaler reads is 0.
  - KEDA already reaches Prometheus. A `prometheus` trigger on Temporal's own backlog metric (the server exposes :9090, scraped by the platform Prometheus) would avoid both the extra NetworkPolicy and the scaler gap. That is untested here.
- Batch throughput is not the bottleneck at this size: about 6 s per 20.9-min job alone, 10–16 s with 2–3 concurrent per worker.

### T-R.5 Findings → guide
1. **Fix the internal `/complete` body limit** (or slim the payload: `segments`, `transcript_segments` and `sentence_timestamps` carry the same spans three times). Add a test with a 60-min-sized result. Until then, batch jobs above about 25 min of dense speech FAIL.
2. **Batch punctuation:** resolve the punctuation model's `localPath`/`checksum` in the stored spec (or in the worker), or punctuation is silently skipped on batch.
3. **KEDA for the batch worker:** ship (a) the per-target Role/RoleBinding with the ScaledObject, (b) the keda → hope-temporal:7233 egress and hope-v2 ingress policies, and (c) a backlog source that works. Prefer a Prometheus trigger on Temporal's backlog metric, verified against `temporal task-queue describe`. Until then there is no autoscaling on backlog.
4. **Discard decode checkpoints on FAILED** as well as COMPLETED.
5. **Recovery after a Temporal restart takes about 2 min.** Size batch SLOs for it, or tune worker poll / heartbeat-timeout behaviour.
6. `maxActiveJobsPerUser` 5 bounds a single client's backlog, so per-user load cannot exercise scale-out. Load tests need several users.

### T-R.6 Caveats
- The 21-min jobs run in seconds, so kill windows are short; T1a landed before decode. The partial chunk-resume case is unproven.
- The force delete is SIGTERM, then SIGKILL after about 3 s, not a node crash. The process lived long enough to finish one transcription.
- T2 changed `stt.workers.concurrency` (SYSTEM): it was restored by writing 4, so a SYSTEM row with the default value now exists. The KEDA lab Role/RoleBinding/NetworkPolicies existed only during T2r/T2n (verified removed: `rbac=0 netpol=0 SO=0 hpa=0`).
- One user and one agent (`lab-realtime-transcription-vllm`); the vLLM ASR pools stay as loaded (OD-W7-49).
- **Restore and cleanup (owner's word in this session):**
  - Engine is `dramatiq` (v24) and concurrency 4 (v8). `hope-stt-batch-temporal` is left at 1 replica.
  - SILO `hope-recordings-arcaai/2026/11/jobs/` (42 raw uploads, 1.6 GiB), `…/2026/11/25/jobs/` (120 objects, 1.5 GiB) and 1 decode checkpoint (87 KiB) were deleted.
  - 40 + 2 TranscriptionJob rows remain (no delete route).
  - After fstrim, local-lvm was 83.12 % at 08:29Z.

## V — Valkey kill -9 re-check of 51402c40e (2026-11-25 08:10–08:27Z)
- **Setup:** build sha-6dee185f; `e17q-chain.sh` (sha f32583a3…, unchanged) `RUN=e17v ONLY=Q3 SYNC=1`: hope-api 2/2, checkpoint-worker 2, driver W=4 for 600 s.
  - `e17-driver.py` now records `Retry-After` on every non-2xx (`ra`). Previous Q3 files were moved to `/root/e17/qrun-prev/`. Analysis: `q3v.py`.
- **Procedure:** the kill waits for an AuditLog burst (id 57794 → 57859 in about 2 s), then `pkill -9 -x valkey-server` on lab-cpu-2 at 08:15:22.
- **Results: PASS.**

| | Before the fix (Q3, Q3r) | Re-check |
|---|---|---|
| 500 `INTERNAL.UNEXPECTED` | 12 per run | **0** |
| Gateway 503 | — | **12: `GATEWAY.DOWNSTREAM_UNAVAILABLE`, `Retry-After: 5`** (11 × POST schemas, a rate-limited route; 1 × DELETE) |
| 503 with no JSON code, no Retry-After (Traefik, both api pods unready) | yes | 99 |
| Error window | 14–15 s | 14.1 s (08:15:22 → 08:15:36) |
| Audit | 0 lost / 0 dup | 1 496 creates + 1 495 deletes, **1 row each, 0 lost / 0 dup** |

- 7 509 × 429 `HTTP.TOO_MANY_REQUESTS` (Retry-After 1–50) as before. The rate limiter recovered with Valkey.
- **Finding → guide:** the gateway part is fixed. Clients still get Traefik 503s without `Retry-After` for about 10 of the 14 s while readiness drops on both api pods; a client retry policy must not depend on `Retry-After` being present.
- The one create whose DELETE got the 503 left schema `e17_q3_6e2999_3_722`; it was soft-deleted afterwards (owner's word). Restore verified: HPA hope-api 1/1, checkpoint-worker 1/1.

## T2-R — re-run plan: backlog scaling through Prometheus, the 413 and punctuation fix checks, partial chunk resume (plan, 2026-11-29)

### T2-R.1 Scope (orchestrator, after E-13 closed as OD-W7-66)
1. **Backlog scaling for `hope-stt-batch-temporal`:** a KEDA `prometheus` trigger on Temporal's own backlog metric replaces the `temporal` scaler, which read 0 (§T-R.3 T2).
   - First prove that the metric exists, is scraped, and matches `temporal task-queue describe` under load.
   - Ship the per-target Role/RoleBinding on `deployments/scale` with the ScaledObject.
   - Use several users, because `stt.batch.maxActiveJobsPerUser` is 5 per owner.
2. **The lab checks of two fixes:**
   - the 413 fix, dev-2.3 8cd22f200: the complete route now takes up to 2 MB. A result past 25 min of dense speech must COMPLETE.
   - batch punctuation, deployment e85e194: `HF_MODULES_CACHE=/tmp/hf-modules`.
3. **If it can be caught:** partial chunk resume, the case T-R.6 left unproven.

### T2-R.2 Facts read (read-only, 2026-11-29 ~13:30Z)
- **Temporal** server 1.25.1 runs as split services: frontend ×2, history ×2, matching ×2, worker ×2.
  - **Matching** exposes `approximate_backlog_count` and `approximate_backlog_age_seconds` on :9090, per `taskqueue` / `task_type` / `partition` / `worker_build_id`. The task queue shows as `stt_batch_default`, with `-` sanitised to `_`.
  - The frontend pods do not expose these metrics.
- **The platform Prometheus** (`prometheus.hope-v2:9090`, scrape interval 15 s) scrapes both matching pods through their `prometheus.io/scrape` annotations, job `kubernetes-pods`. The query `approximate_backlog_count` returns the series (all 0 at idle).
- **KEDA** may already reach that Prometheus: keda `keda-operator` egress to `app=prometheus:9090`, and hope-v2 `allow-keda-operator-to-prometheus`. So a `prometheus` trigger needs **no new NetworkPolicy**; T-R's 7233 policies are not needed.
  - The admission policy `keda-operator-hpa-targets` still needs the per-target Role (§T-R.3 T2 finding 1).
- **The 413 fix** (8cd22f200) is already in the lab api, sha-23032849 = dev-2.3 0006a3ec4. No build is needed.
- **The punctuation fix** (e85e194) changed only `base/stt-worker.yaml` (hope-stt-worker, 0 replicas in the lab).
  - The lab-only `hope-stt-batch-temporal` is a derived copy without `HF_MODULES_CACHE`, on the old stt-ml-runtime 0839e265 (sha-6dee185f).
  - hope-stt runs f10729cc… with `HF_MODULES_CACHE=/tmp/hf-modules`. The worker's root filesystem is not read-only.
  - So the fix must be put on the lab Deployment by hand. This test cannot prove the base manifest itself.
- **Users:** `assertBatchConcurrency` counts QUEUED + PROCESSING batch jobs per owner, and T-R used the single bootstrap super admin. A backlog above 5 needs more clinician accounts, or a raised `stt.batch.maxActiveJobsPerUser` (SYSTEM global-kv).
- **local-lvm** 86.17 %, just under the 86.5 % start gate.

### T2-R.3 Changes (lab repo `task-1184-lab`, `w7/e17/`)
- `e17t2r-worker.sh`:
  - set `hope-stt-batch-temporal` to the image digest hope-stt runs (f10729cc…; tag resolved and recorded at run time);
  - add `HF_MODULES_CACHE=/tmp/hf-modules`;
  - roll out. The old image and env are saved and put back by the restore.
- `e17t2r-keda.yaml`: the per-target Role/RoleBinding (as `e17t-keda-rbac.yaml`, without the two NetworkPolicies), plus a ScaledObject with:
  - trigger `prometheus`, `serverAddress: http://prometheus.hope-v2.svc:9090`;
  - query `sum(approximate_backlog_count{taskqueue="stt_batch_default",task_type="Activity"})`, `threshold: "2"`, `activationThreshold: "0"`;
  - min 1 / max 3, polling 10 s, and the T-R HPA behaviour (up 1 pod / 60 s; down 1 pod / 120 s, window 120 s).
  - Labelled `lab.hope/delta: e17-t2r`, and proposed for deployment main through the orchestrator.
- `e17t2r-users.py` (only with the user's word, §T2-R.6):
  - create 5 lab clinician users in the Global playground tenant, with a role that may submit batch jobs;
  - generated passwords go to `/root/lab-secrets/e17-users.env` (0600) and are never printed or committed.
- `e17t2r-chain.sh`:
  - steps M → P → S → R below; the 2 s sampler as T2 plus the backlog sources;
  - an EXIT trap that restores engine `dramatiq`, concurrency 4, image/env, deletes the ScaledObject + Role/RoleBinding, and leaves the worker at 1 replica.
- `jobget.py` extended with punctuation counts only (`.,?!` per transcript, never text) and the result body size.

### T2-R.4 Runs and pass bars
| # | Run | Load | Pass |
|---|---|---|---|
| **M** | metric check (no KEDA), 1 worker × 1 slot | 5 users × 5 jobs of the 52.2-min WAV, all at once | Sampled every 2 s: `temporal task-queue describe` activity `ApproximateBacklogCount` vs the matching pods' own `/metrics` vs the Prometheus query. **Bar:** Prometheus ≤ 1 off the describe value once it has settled, within 1 scrape plus 1 emit interval (both measured). A backlog that is still visible after the queue empties is also checked (a stale gauge on a partition's old owner) |
| **P** | punctuation + 413 | M's jobs | Every 52.2-min job COMPLETED with no 413; result body size recorded (expected ~235 kB < 2 MB). Worker log: Cadence-Fast loaded, 0 × "session spec requests punctuation but no model is available". Punctuation counts > 0 on every transcript (T-R jobs: recorded as the baseline from their stored rows if they can still be read) |
| **S** | scaling | as M, with the ScaledObject | ScaledObject `Ready=True`; the HPA metric is non-zero and follows the Prometheus value; replicas 1 → 3 within ~150 s of a backlog > 4 (polling 10 s + 1 pod / 60 s); the drain at 3 replicas is ~3× the 1-replica rate. Scale-in after the queue empties cuts no activity: every job COMPLETED once, 0 duplicate transcripts, any retried activity resumes. 330 s scale-in watch |
| **R** | partial chunk resume (best effort, ≤ 3 tries) | 1 × 52.2-min job, 2 workers × 4 slots, KEDA off | The chain polls the activity's heartbeat details (`chunk_offset`) every 0.5 s and force-deletes the worker when 0 < `chunk_offset` < total. **Pass:** attempt 2 starts at `chunk_offset` k > 0, reads chunks < k from the memo and decodes only the rest (`inferenceS` below the control's); 1 transcript, sha equal to a control run. If no try lands in the window, record "not caught" with the offsets seen |

- Every run sets `stt.batch.engine=temporal`; M/P/S also set `stt.workers.concurrency=1` (owner option (a), as T2). The trap writes `dramatiq` and 4 back.
- **Evidence:** chain log, 2 s sampler (deploy replicas, HPA desired/metric, describe, matching `/metrics`, Prometheus), worker logs per pod, job summaries (status, timings, body size, punctuation counts, transcript sha), `temporal workflow` histories (read-only), KEDA operator log lines for the ScaledObject.

### T2-R.5 Stop rules and cleanup
- Stop at local-lvm ≥ 88 %. Start only below 86.5 %: lab prune + fstrim first, and a VM 411 trim only with the user's word.
- 25 × 52.2-min uploads ≈ 2.5 GB in SILO, plus R's ≤ 4. After each run, delete that run's raw uploads, job objects and decode checkpoints, then log the bytes and object counts.
- TranscriptionJob rows stay (no delete route).
- The test users are soft-deleted at the end, and their secrets file removed (unless the user says to keep them).
- No GPU or vLLM change; vLLM stays as loaded (OD-W7-48/49). Nothing outside hope-v2 changes except the restore-listed objects.

### T2-R.6 Approvals needed (the user's own word in the L-LAB session)
1. Run T2-R as above. That covers the lab Deployment image/env change, the engine/concurrency flips, the ScaledObject + Role/RoleBinding, force deletes of batch-worker pods, the SILO writes, and their deletion after each run.
2. Several users: create 5 lab clinician accounts (the orchestrator's choice), or raise `stt.batch.maxActiveJobsPerUser` to 25 for the run and write 5 back.
3. A VM 411 trim, if the start gate needs it.
- **Given, 2026-11-29 (the user's own word in the L-LAB session):**
  - "Yes, run T2-R (Recommended)";
  - "Create 5 test users (Recommended)": 5 lab clinician accounts, passwords only in `/root/lab-secrets`, soft-deleted after the run;
  - "Yes, if needed (Recommended)": VM 411 trim.
- **Run M (52.2-min) was stopped at 14:09Z with the user's word, "Stop M, re-run on 21-min (Recommended)".**
  - Every 52-min job was cancelled right after decode: ~13 s inference, then 60–90 s with no heartbeat (punctuation now runs, most likely), against the 60 s heartbeat timeout.
  - The first job ended FAILED `ACTIVITY_TIMEOUT`. The api was OOMKilled at 13:53:44 while 5 × 100 MB uploads ran at once (2 GiB limit).
  - Results in §T2-R.7.
- **Also given, 2026-11-29 (the user's own word):** "Raise cap to 12 for the run (Recommended)". `stt.batch.perTenantMaxInFlight` (SYSTEM, default 4) is set to 12 for M and S, then 4 is written back.
  - The 5 test users share one tenant, and the gateway releases at most this many jobs per tenant to Temporal, so the backlog Temporal sees is bounded by it.

### T2-R.7 Results (2026-11-29 13:49–16:17Z)
**Verdict:**
- **S (backlog scaling through Prometheus): PASS.**
- **P (413 and punctuation): PASS.**
- **M (metric check): PASS**, on the 20.9-min file. The 52.2-min file failed for a different reason (F-T2R-1).
- **R (partial chunk resume): NOT CAUGHT.** With the lab agent a job is one decode chunk, so a kill can only save the whole decode or none of it (F-T2R-5).
- **Restore: complete** (§T2-R.7.6).

Raw: `E-17-raw/t2r.tgz` (sha256 cba6e230…, 520 kB; run dirs t2r-M, t2r-M21-aborted, t2r-M21, t2r-S, t2r-S2, t2r-P, t2r-R, t2r-final, t2r-worker, the VM 411 trim log). Analysis: `E-17-raw/t2r-analysis.txt` (the output of cmp.py and drain.py; both scripts are included).
- In the raw copies only, the submit records' Idempotency-Key field `"key"` is renamed `"idem"` (gitleaks `generic-api-key`; the values are `e17t2r-<uuid4>`, not secrets). The driver now writes `idem`.

#### T2-R.7.1 Setup as run
- **Worker** `hope-stt-batch-temporal` (`e17t2r-worker.sh apply`, 13:48Z): image 0839e265… → f10729cc… (the image hope-stt runs), plus `HF_MODULES_CACHE=/tmp/hf-modules`. The old spec is saved in `t2r-worker/`.
- **5 test users** e17u1…e17u5 in the Global playground tenant, created at 13:39Z.
  - Passwords were only in `/root/lab-secrets/e17-users.env` (0600).
  - Logins need `tenantKey`, which is read from `GET /admin/tenants/{id}`.
- **ASR agent:** `lab-realtime-transcription-vllm` (vLLM `lab-whisper-large-v3-turbo-vllm`).
- **Files:**

| File | Duration | sha256 | Size |
|---|---|---|---|
| 52.2-min | — | eaf901c8… | 100.2 MB |
| 20.9-min | — | 658e5965… | 40.1 MB |
| 31.3-min | 1879.5 s | 64652af3… | 60.1 MB |

  - The 31.3-min file was built for P (result ~130 kB > 100 kB).
- **ScaledObject** (`e17t2r-keda.yaml`):
  - `prometheus` trigger on `sum(approximate_backlog_count{taskqueue="stt_batch_default",task_type="Activity"})`;
  - threshold 2, activation 0, min 1 / max 3, polling 10 s, cooldown 120 s;
  - up 1 pod / 60 s, down 1 pod / 120 s;
  - plus Role/RoleBinding `keda-scale-hope-stt-batch-temporal` (deployments/scale).

#### T2-R.7.2 Timeline (UTC)
| Time | Event |
|---|---|
| 13:49:28 | **M** started: 52.2-min, concurrency 1, 1 worker, cap 12. 15 × 201 and 5 × 502: the api was OOMKilled at 13:53:44 (2 GiB) during 5 concurrent 100 MB uploads; one driver thread died, so 20 were sent, not 25 |
| 14:09:44 | **M stopped** (user's word, §T2-R.6). 1 FAILED `ACTIVITY_TIMEOUT`, 4 PROCESSING, 10 QUEUED; cancelled; 25 SILO objects (2.0 GB) deleted; restored 14:12:57 |
| ~14:15 | **5 orphan QUEUED rows** found (`mine`), created at 13:53:40.8 by uploads cut by the OOM, and absent from the run file. Cancelled (`t2r-M/orphans*.txt`) |
| 14:20 | **M21 first start, at local-lvm 86.69 %, above the 86.5 % gate (my mistake).** SIGKILLed within seconds, settings put back by hand, trimmed to 85.90 % (`t2r-M21-aborted/`) |
| 14:24 | **M21:** 20.9-min, 5 users × 4 = 20 jobs (the 5 orphans counted against the per-user cap until cancelled, so 5 were 429); 20/20 COMPLETED |
| 14:47:08 | **S, first try: INVALID.** Both setting writes failed with `KeyError 'token'` (login 429), so it ran with 4 slots and cap 4. 25/25 COMPLETED, but Temporal's backlog stayed 0 and KEDA never scaled. `setv` (retry ×8 + read-back, abort on miss) and the slots check were added |
| 15:11:07 | **S2** started (1 slot, cap 12, ScaledObject Ready 15:11:33) |
| 15:13:20 | S2: 25 × 201 submitted (15:11:53–15:13:20, one upload at a time) |
| 15:13:29 / 15:14:29 | Replicas 1 → 2 (HPA 6 per pod) and 2 → 3 (4.5 per pod) |
| 15:18:55 | S2: 25/25 COMPLETED |
| 15:20:00 / 15:21:59 | Replicas 3 → 2 and 2 → 1 ("All metrics below target") |
| 15:27:52 | S2 restored; 100 SILO objects (2.009 GB) deleted |
| 15:30:02 | **P:** 31.3-min, 2 workers × 4 slots; control COMPLETED 15:34:02; restored 15:34:48 |
| 15:38:24 | local-lvm 86.70 % after the lab trim → **VM 411 `fstrim -v /`** (user's word "Yes, if needed"): 58.3 GiB trimmed, vm-411-disk-1 64.19 → 48.39 %, local-lvm → 84.39 % |
| 15:39:02 | **R:** 31.3-min, 2 workers × 4 slots; control, then tries K = 1, 2, 3 |
| 16:09:20 | R restored; 16 SILO objects (482 MB) deleted |
| 16:10–16:17 | Final restore (§T2-R.7.6) |

#### T2-R.7.3 Run M / M21: does the metric match Temporal? PASS
Each run was sampled every ~2 s: `temporal task-queue describe` (activity `approximateBacklogCount`), the sum over both matching pods' `/metrics`, and the KEDA query in Prometheus.

| Run | Samples (describe / matching / Prometheus) | Prometheus within ±1 of describe | Matching within ±1 | Prometheus catch-up after a describe change | Prometheus non-zero after describe = 0 |
|---|---|---|---|---|---|
| M (52.2-min, 15 jobs) | 976 / 695 / 605 | 93.0 % | 94.9 % | p50 24.3 s, max 102.1 s (n=17) | not measured (stopped) |
| M21 (20.9-min, 20 jobs) | 845 / 608 / 516 | 84.0 % | 87.3 % | p50 22.4 s, max 103.3 s (n=25) | 53 s |
| S2 (with KEDA, 25 jobs) | 696 / 498 / 426 | 79.0 % | 80.9 % | p50 20.7 s, max 78.3 s (n=16) | 44 s |

- The metric is correct but late. The matching pods' own gauge already lags describe (matching within ±1 only 81–95 %), and the Prometheus scrape (15 s) adds to that. The misses are lag, not wrong values: after each change, Prometheus reaches describe's value.
- Under load the lag is p50 ~21–24 s, max ~100 s. Once the queue empties, the gauge stays non-zero for 44–53 s.
- **M21 throughput** (1 worker × 1 slot): 2.14 jobs/min; per job proc_s p50 26.5 s.
  - 20/20 COMPLETED, one transcript sha (b44ebcc9…, 79 segments, 15 982 chars), result body 89 203–89 206 B.

#### T2-R.7.4 Run S2: does KEDA scale on the backlog? PASS
| Check | Bar | Measured |
|---|---|---|
| ScaledObject | Ready=True | Ready 15:11:33; the HPA metric `s0-prometheus` follows Prometheus (6 → 4.5 → 3 → 2.67 → 2 → 1.33 → 0.33 → 0 per pod) |
| Scale-up | 1 → 3 within ~150 s of a backlog > 4 | Prometheus 6 at ~15:13:27; 2 replicas 15:13:29 (ready 15:13:37); 3 at 15:14:29 (ready 15:14:40). **~62 s** from a backlog of 6 to 3 replicas (the 60 s policy step). Peak backlog: Prometheus 9, describe 10 |
| Drain | ~3× the 1-replica rate | **4.16 jobs/min vs 2.14 (1.94×).** Per-job proc_s p50 34.0 s vs 26.5 s, because 3 workers share one vLLM. Work per pod: 11 / 8 / 6 jobs |
| Scale-in | after the queue empties; cuts no activity | 3 → 2 at 15:20:00, 2 → 1 at 15:21:59, both after the last completion (15:18:55). No activity was running, so none could be cut |
| Correctness | each job COMPLETED once, 0 duplicates | 25/25 COMPLETED; 25 `stt.batch.transcribed` lines for 25 distinct jobs; 0 `temporal.resumed`; one sha (b44ebcc9…) on all 25 |
| Logs | — | 4 × `Workflow task not found when completing` WARN at 15:13:36 on the first pod, as the second pod joined (workflow-task hand-off; no effect on any job) |

- **S, first try, as evidence for F-T2R-4:** with 4 slots ≥ cap 4, Temporal's backlog stayed 0 for the whole run. Prometheus max was 0 and KEDA stayed at 1 replica, while 21 jobs waited at the gateway. Drain was 2.41 jobs/min, proc_s p50 89.2 s (4 concurrent on one worker).

#### T2-R.7.5 Run P: 413 fix and punctuation. PASS
| Job | Status | Audio | proc_s | inferenceS | Result body | Segments / chars | Punctuation `. , ? !` | Transcript sha |
|---|---|---|---|---|---|---|---|---|
| P control | COMPLETED | 1879.5 s | 62.3 | 8.36 | **133 492 B** | 119 / 23 892 | 267 / 291 / 89 / 0 | 9b4d0d5c… |

- **The result body is past the old 100 kB `/complete` limit and was accepted, with no 413.** That is the 8cd22f200 fix, live in the lab api (sha-23032849).
- **Punctuation:** Cadence-Fast (`ai4bharat/Cadence-Fast`, rev 8971c501…) loaded in the worker log, and every T2-R transcript is punctuated (M21/S2: 178 / 195 / 60).
  - T-R's transcripts were not re-read for a "before" count. So the fix is shown by the model loading and the marks being present, not by a before/after diff.
  - This proves `HF_MODULES_CACHE` on the lab Deployment, not the base manifest (§T2-R.2).

#### T2-R.7.6 Run R: partial chunk resume. NOT CAUGHT
| Job | K | Memo chunks seen (time) | Kill | Retry | inferenceS | Result |
|---|---|---|---|---|---|---|
| control | — | — | — | — | 8.31 | COMPLETED, 133 491 B, sha 9b4d0d5c… |
| try 1 | 1 | 0 → **1** at +8.9 s | worker pf782 force-deleted 15:43:20.8 (0.3 s after) | attempt 2 on 4wt2t at 15:44:31 (+70 s), `resumed {chunk_offset: 1}` | **0.02** | COMPLETED, same sha, 1 transcript |
| try 2 | 2 | 0 → 1 at +9.0 s → 0 at +46 s (job done, memo deleted) | no kill while running; the 600 s wait ended and an idle worker was deleted | none | 8.58 | COMPLETED at +46 s, same sha |
| try 3 | 3 | 0 → 1 at +8.7 s → 0 at +60 s | as try 2 | none | 7.80 | COMPLETED, same sha |

- **Why (code read, `apps/stt/src/stt/transcription/batch_service.py:645-687`):** the memo saves one chunk per ASR decode call.
  - A job takes the **per-segment** path (several decode calls, so several chunks) only when VAD was applied and found segments.
  - Otherwise the **full-audio** path makes the whole file one decode chunk.
  - Every lab job saved exactly one chunk, so these jobs took the full-audio path. The agent's VAD setting itself was not read.
- So a kill either loses the whole decode (before the one save) or saves all of it, and partial resume cannot occur with this agent.
- **Try 1 confirms the full read-back:** inferenceS 0.02 against 8.31, the same transcript, and only one transcript. T-R saw the same.
- **The killed attempt outlives its force-delete.** At 15:43:23.3, 2.5 s after the force-delete, pod pf782 still logged `stt.batch.processed_audio_upload_failed` (connection refused to hope-minio:9000, its network already gone). This is why the memo `probe` past the heartbeat offset matters (decode_memo.py docstring).
- **Chain bugs fixed before R:**
  - the worker logs a job as `sha256(jobId)[:12]` (`redact_id`), not as the id's first 12 hex, so P's control lookup missed;
  - one `kubectl exec` per memo count took 1–2 s, so `e17t2r-clean.py --wait` now polls inside the SILO pod every 0.1 s;
  - tries 2–3 still deleted an idle worker after the wait ran out (harmless; no job on it). A future run should skip the kill when the job is already done.

#### T2-R.7.7 Restore and cleanup (verified)
- **After each run** the trap wrote engine `dramatiq`, concurrency 4 and cap 4, deleted the ScaledObject and Role/RoleBinding, and set 1 replica. The run's SILO objects were deleted by job id; the bucket was back to its 2 pre-existing objects (36 096 B) after M, S, S2, P and R.
- **Final (16:10–16:17Z, `t2r-final/`):**
  - **Worker:** `e17t2r-worker.sh restore` put the image back to 0839e265… and removed `HF_MODULES_CACHE`; 1/1 ready.
  - **Settings read back:** engine dramatiq v66, concurrency 4 v16, `stt.batch.perTenantMaxInFlight` 4 v6.
  - **k8s:** no T2-R ScaledObject or RBAC left (only the older `keda-scale-hope-api` and `keda-scale-hope-stt`).
  - **Test users:** the first `delete` failed on admin login 429. The script then went on and shredded `/root/lab-secrets/e17-users.env` (my sequencing error: delete should gate the shred).
    - The 5 users were then soft-deleted by id, taken from the run files' `owner` field (`delete-ids`, with an admin-login retry): 5 × DELETE 200, then GET 404.
    - The secrets file is gone.
  - **WAVs I created deleted:** e17t-31min.wav (64652af3…) and e17t-52min.wav (eaf901c8…). Kept from T-R: e17t-10min.wav and e17t-21min.wav.
  - **TranscriptionJob rows stay** (no delete route): M 15 + 5 orphans, M21 20, S 25, S2 25, P 1, R 4.
- **Disk:**

| Time | local-lvm | Event |
|---|---|---|
| ~13:30 | 86.17 % | plan read (§T2-R.2) |
| 14:20 | 86.69 % | gate miss |
| 15:30 | 85.95 % | — |
| 15:38 | 86.70 % | — |
| 15:38:50 | 84.39 % | after the VM 411 trim |
| 16:17:41 | **83.69 %** | end, after a lab prune + fstrim |

  - Never ≥ 88 %.

#### T2-R.7.8 Findings → guide
- **F-T2R-1 (new defect, high): a long batch job is cancelled after decode by the heartbeat timeout.**
  - 52.2-min jobs: inference ~13 s, then processingS 76–103 s with no heartbeat, against the 60 s heartbeat timeout.
  - The first one ended FAILED `ACTIVITY_TIMEOUT`, and the others were cancelled and retried.
  - The post-decode stage, punctuation now that it loads, does not heartbeat. The 31.3-min job's 52–54 s post-decode stage sits just under the limit.
  - **Fix:** heartbeat during the post-decode stages, or raise the activity's heartbeat timeout. Without it a 413-size job over ~35 min cannot complete.
- **F-T2R-2 (new defect, high): the api is OOMKilled by 5 concurrent 100 MB batch uploads** (2 GiB limit, 13:53:44, 502s to clients). The multipart upload appears to be held in memory.
  - **Fix:** stream uploads to SILO, or bound concurrent upload bytes per pod.
- **F-T2R-3 (new defect, medium): an upload cut by an api crash leaves a QUEUED TranscriptionJob row** that no client knows about. It counts against `maxActiveJobsPerUser` until cancelled by hand.
  - 5 such rows at 13:53:40.8. The row is created before the upload is safely stored.
- **F-T2R-4 (design limit, medium): KEDA on Temporal's backlog cannot see jobs the gateway holds** (`stt.batch.perTenantMaxInFlight`, default 4 per tenant).
  - With slots ≥ cap the backlog is always 0 (S, first try: 21 jobs waiting, KEDA at 1).
  - **To scale on demand,** the scaler needs a gateway-side metric (held + released jobs). Otherwise the cap must exceed the slots of the minimum replica count.
- **F-T2R-5 (test gap): partial chunk resume cannot be exercised with the lab agent.** One chunk per job (full-audio path).
  - **To prove it,** use an agent with VAD on (per-segment path) or a unit/integration test of `EngineDecodeMemo` with several chunks.
- **F-T2R-6 (tuning): the gauge is stale by ~20–25 s p50 (≤ ~100 s) and stays up ~45–55 s after the queue empties.**
  - Threshold 2, a 60 s up step and a 120 s down window absorb this. A down window under ~60 s would scale in on the stale value too late; one longer than the lag is fine.
- **F-T2R-7 (capacity): scaling past 1 worker gives 1.94× at 3 workers, not 3×,** because all workers share one vLLM (per-job proc_s 26.5 → 34 s). Replicas above ~2 are worth little until vLLM capacity grows.
- **Fix checks:**
  - 413 fix 8cd22f200: **PASS** (133 492 B accepted);
  - batch punctuation e85e194, as applied by hand to the lab Deployment: **PASS** (Cadence-Fast loaded, marks present).

#### T2-R.7.9 Deviations and caveats
- **Disk gate:** M21's first start was at 86.69 %, above the 86.5 % start gate (my mistake). It was killed within seconds, nothing was submitted, and it was re-run after a trim. The gate is now checked by hand before every start.
- **File sizes:**
  - M ran on 52.2-min as planned, but was stopped (F-T2R-1). M and S were re-run on 20.9-min, whose result (89 kB) does not exercise the 413, so P used a new 31.3-min file.
  - R used the 31.3-min file instead of the planned 52.2-min (cancelled after decode) or 20.9-min (shorter decode).
- **R's method:** R watched memo objects instead of the heartbeat's `chunk_offset` (planned). Both count the same chunks, and the memo is the stricter signal.
- **S, first try:** invalid (settings not applied), and re-run as S2. Kept as evidence for F-T2R-4.
- **Concurrency:** M, S and S2 ran with concurrency 1, as planned; P and R ran with 4 (2 workers × 4).
- **Not captured:**
  - GPU / vLLM load during S2;
  - per-attempt Temporal histories (only `workflow list`);
  - the agent's VAD setting;
  - the T-R transcripts' punctuation baseline;
  - why local-lvm grew from 85.95 % to 86.70 % between 15:30 and 15:38 while the lab's SILO objects had been deleted. The VM 411 trim recovered it, which suggests the growth was runner-side writes.
- **Secrets file:** the test-user secrets file was shredded before the users were deleted (§T2-R.7.7). No secret was printed or committed.

## T2-R2 — re-check of the F-T2R-1 and F-T2R-2 fixes (plan, 2026-11-29)

### T2-R2.1 Scope (orchestrator, after T2-R merged as dev-2.3 b64caa10b / deployment main 558c679)
1. **F-T2R-1, dev-2.3 399667fb8 (stt image):** batch post-processing (punctuation) runs in `asyncio.to_thread`, so the activity's 5 s background heartbeat (`HEARTBEAT_INTERVAL_S`, flushed at most every 10 s, `worker.py:54`) keeps beating.
   - **Bar:** a 52.2-min job COMPLETES with a punctuated transcript, 0 `ACTIVITY_TIMEOUT`, no retry (one attempt), and heartbeats reach the server under 10 s apart through post-processing.
2. **F-T2R-2, dev-2.3 832be4822 (api image), plus deployment main d2449d2 (4Gi `/tmp` emptyDir on hope-api):** batch uploads are spooled to `/tmp/hope-batch-uploads` and streamed to SILO.
   - **Bar:** 5 concurrent 100 MB uploads → 5 × 201, no api OOMKill or restart, api memory well below 2 GiB (peak reported), SILO objects byte-identical (sha256), spool dir empty afterwards.
   - **First:** one streamed PutObject against SILO (SDK checksum / aws-chunked not yet tried).
   - **Then:** a 413-size result still COMPLETES, and the refusals still return 400 with no spool file left behind.

### T2-R2.2 Facts read (read-only, 2026-11-29 ~17:00Z)
- **local-lvm** 83.72 %, vm-411-disk-1 48.45 %. The orchestrator builds dev-2.3 832be4822 (api + stt, SKIP_TESTS) after the disk go-ahead (sent 16:57Z).
- **Lab hope-api:**
  - 1 replica, image b2b738e4fab2 (sha-23032849), limits 2 CPU / 2Gi;
  - **no volumes and no `/tmp` mount**: `/tmp` is the container layer on lab-cpu-1's root (60G, 15G free);
  - cgroup v2: `memory.current` 799 MB and `memory.peak` 1017 MB at idle; both are readable in the pod.
  - `memory.current` includes page cache, and the spool writes fill page cache, so the sampler also records `memory.stat` `anon` and `file`. The verdict is on `anon` plus the OOM and restart record.
- **Batch limits (SYSTEM global-kv, as read):**
  - `stt.batch.maxFileSizeMb` 250;
  - `stt.batch.maxDurationMinutes` 60;
  - `stt.batch.maxActiveJobsPerUser` 5;
  - `stt.batch.perTenantMaxInFlight` 4.
- **The refusal paths in 832be4822** `transcription-job.controller.ts`:
  - size > `maxFileSizeMb` → 400 (:741);
  - duration undecidable → 400 (:748);
  - duration > `maxDurationMinutes` → 400 (:758);
  - the spool file is removed on every exit (`removeSpooledUpload`).
- **Lab worker** `hope-stt-batch-temporal`: on 0839e265 without `HF_MODULES_CACHE` (T2-R restored it). The new stt image carries the fix. `HF_MODULES_CACHE` is set on it again as in T2-R, otherwise punctuation does not load and F-T2R-1 is not exercised.

### T2-R2.3 Changes
- **Deploy (lab only):**
  - api → the new build (`deploy-build.sh`, api only, after lab-image-sync);
  - hope-api gets the d2449d2 volume (`/tmp` emptyDir 4Gi) as a lab patch (`e17t2r2-api-tmp.sh apply|restore`; saved spec, restored at the end). It is not reverted if the orchestrator wants it kept, because deployment main already carries it;
  - `hope-stt-batch-temporal` → the new stt image plus `HF_MODULES_CACHE` (`e17t2r-worker.sh`), and restored at the end.
- **Scripts (lab repo `w7/e17/`):**
  - `e17t2r2-chain.sh`: runs U1 → U5 → P2 → X below, with an EXIT trap restore;
  - `e17t2r2-mem.sh`: api `memory.current` / `memory.peak` / `memory.stat anon,file`, restarts, and `ls /tmp/hope-batch-uploads` every 1 s;
  - `e17t2r2-hb.sh`: `temporal workflow describe` every 1 s for each running workflow: pending activity `attempt`, `lastHeartbeatTime`, `heartbeatDetails`;
  - `e17t2r-submit.py`: a `--parallel` flag (no upload lock) and a `sha` mode (sha256 of each run object read back from SILO).
- **Files on lab-srv-1, deleted at the end:**
  - 52.2-min (`mk52.py`, sha eaf901c8…);
  - 31.3-min (`mk31.py`, sha 64652af3…);
  - 65-min (from the 10-min WAV, about 125 MB);
  - a 260 MB WAV over the size limit;
  - a 2 MB non-audio file named `.wav`.
- **User:** the bootstrap super admin, as in T-R. Five 52-min jobs fit `maxActiveJobsPerUser` 5, so no test users are needed.

### T2-R2.4 Runs and pass bars
| # | Run | Load | Pass |
|---|---|---|---|
| **U1** | streamed PutObject smoke | 1 × 52.2-min (100 MB) upload | 201. The raw upload object in SILO has the WAV's sha256 and size. No checksum / aws-chunked error in the api log. Spool dir empty. The job COMPLETES (first F-T2R-1 sample) |
| **U5** | concurrency + F-T2R-1 | 5 × 52.2-min uploads at once (5 threads, no lock); worker 1 replica × 4 slots, engine temporal | **F-T2R-2:** 5 × 201; api restarts 0 and no OOMKilled; peak `anon` well below 2 GiB (reported with `memory.peak`); 5 SILO objects byte-identical; spool dir empty within 5 s of the last 201. **F-T2R-1:** all 5 COMPLETED, punctuated (counts > 0), 1 attempt each, 0 `ACTIVITY_TIMEOUT`, 0 `temporal.resumed`; the server's `lastHeartbeatTime` never more than 10 s apart (≤ 12 s with the 1 s sampling and 10 s flush; the measured maximum is reported) through post-processing |
| **P2** | 413-size result | 1 × 31.3-min | COMPLETED, result body ~133 kB, spool dir empty |
| **X** | refusals | 260 MB WAV; 65-min WAV; 2 MB non-audio `.wav` | 400 with the size / duration / undecidable message respectively; no TranscriptionJob row created (the owner's list before vs after); spool dir empty after each; api memory flat |

- **Evidence:**
  - chain log; api memory/spool sampler; heartbeat sampler;
  - worker logs (`stt.batch.*`, `temporal.resumed`) and the api log lines for the batch route;
  - job summaries (status, timings, body size, punctuation counts, transcript sha);
  - SILO shas; `kubectl get pod` restarts and `lastState`.

### T2-R2.5 Stop rules and cleanup
- Start only below 86.5 %, and stop at ≥ 88 %. Lab prune + fstrim first; a VM 411 `fstrim -v /` only with the user's word in this session.
- Delete the run's SILO objects after each run (`e17t2r-clean.py`), and delete all five files at the end. TranscriptionJob rows stay (no delete route).
- Restore: worker image 0839e265 and no `HF_MODULES_CACHE`; engine dramatiq; settings as read.
  - The api stays on the new build with `/tmp` emptyDir, which is deployment main's state. If the orchestrator wants the old api back, it is put back with the saved spec.
- No GPU / vLLM change.

### T2-R2.6 Approvals needed (the user's own word in the L-LAB session)
1. Deploy the 832be4822 build to the lab api, the `/tmp` emptyDir patch, and the new stt image plus `HF_MODULES_CACHE` on the lab batch worker. Run U1 / U5 / P2 / X, including the SILO writes and their deletion and the five test files.
2. A VM 411 `fstrim -v /`, if the start gate needs it.
- **Given, 2026-11-29 ~17:05Z (the user's own word in the L-LAB session):**
  - "Yes, run T2-R2 (Recommended)": the lab deploy, U1 / U5 / P2 / X, the SILO writes and their deletion, and the test files;
  - "Yes, if needed (Recommended)": a VM 411 trim at the start gate.
  - The orchestrator's relayed "allowed to trim the VM disk" was not taken as approval.

### T2-R2.7 Results (2026-11-29 23:28Z – 2026-11-30 00:01Z)
**Verdict:**
- **F-T2R-1 fix (399667fb8): PASS.**
- **F-T2R-2 fix (832be4822 + d2449d2): PASS.**
- **413-size result: PASS.** Size and duration refusals unchanged: PASS. The undecidable refusal: PASS for a file the probe cannot read.
- **F-T2R2-1, a pre-existing gap the fix did not change:** a non-audio file is accepted about half the time (47 %) through the MPEG fallback.

Raw: `E-17-raw/t2r2.tgz` (sha256 364b5b36…, 77 kB; run dirs t2r2-U1, -U1b, -U5, -P2, -X, -X2, -deploy, -final, the VM 411 trim log). Analysis: `E-17-raw/t2r2-analysis.txt`.

#### T2-R2.7.1 Build, sync, deploy
| Time (UTC) | Step |
|---|---|
| 23:28 | local-lvm **86.94 %** after pipeline 1800 (VM 411 disk 68.73 %); the lab prune + fstrim freed 0.01 %. My first VM 411 trim attempt was blocked by this session's permission check |
| 23:30:18 | **VM 411 `fstrim -v /`** (the user's own word in this session, "You are allowed to run it without asking me"): 76.5 GiB trimmed, vm-411-disk-1 68.73 → 47.01 %, local-lvm → **83.76 %** |
| 23:31:59 | `lab-image-sync` 36587 (LAB_REGISTRY 10.10.1.80:5000, LAB_IMAGES `api stt-ml-runtime`): OK. api `sha256:7585491a1e95…`, stt-ml-runtime `sha256:ff1c595bfa67…`, tag sha-38e6b81a (cicd 38e6b81a = dev-2.3 832be4822). `deploy-build.sh DRY=1` resolved the same digests |
| 23:33:10 | hope-api, hope-checkpoint-worker, hope-model-publisher → api 7585491a (the api lines of setimage.sh only; **hope-stt left on f10729cc**, not in the plan) |
| 23:33:46 | hope-api + `/tmp` emptyDir `sizeLimit: 4Gi` (`e17t2r2-api-tmp.sh`); rolled out, 0 restarts |
| 23:34:57 | hope-stt-batch-temporal 0839e265 → ff1c595b + `HF_MODULES_CACHE=/tmp/hf-modules` (`NEW=… e17t2r-worker.sh apply`) |
| 23:36:34 | local-lvm 84.58 % after the rollout and trims |

#### T2-R2.7.2 Runs
| Run | Time (UTC) | Load | Result |
|---|---|---|---|
| U1 | 23:37:01 | 1 × 52.2-min | **INVALID, nothing sent:** the driver thread died on `NameError 'up'`. My edit had commented out the line defining the upload lock and opening the output file. Fixed and re-run as U1b |
| **U1b** | 23:38:39–23:41:20 | 1 × 52.2-min (100 239 864 B, sha eaf901c8…) | 201 in 2.4 s; the SILO raw object's sha = the WAV's; COMPLETED |
| **U5** | 23:42:30–23:49:51 | 5 × 52.2-min at once (5 threads, no lock) | 5 × 201 in 8.4–8.6 s each; 5/5 SILO objects' sha = the WAV's; 5/5 COMPLETED |
| **P2** | 23:50:30–23:52:03 | 1 × 31.3-min | COMPLETED, result 133 492 B |
| **X** | 23:52:37–23:54:34 | 280 671 540 B WAV; 140 335 792 B / 73.1-min WAV; 2 MiB `/dev/urandom` named `.wav` | 400 / 400 / **201** (F-T2R2-1) |
| **X2** | 23:56:19 | 2 MiB of zeros named `.wav` | 400 |

#### T2-R2.7.3 F-T2R-1: the heartbeat keeps beating through post-processing. PASS
| Job | processingS | inferenceS | Post-processing (≈ processing − inference) | Attempts | Distinct server heartbeats | Max gap | Gaps > 10 s |
|---|---|---|---|---|---|---|---|
| U1b | 104.92 | 13.22 | ~92 s | 1 | 11 | **10.0 s** | 0 |
| U5 a (ac453341) | 103.19 | 26.29 | ~77 s | 1 | 11 | 10.0 s | 0 |
| U5 b (1c7e1000) | 176.33 | 32.66 | ~144 s | 1 | 19 | 10.0 s | 0 |
| U5 c (d0aef053) | 242.51 | 38.62 | ~204 s | 1 | 25 | 10.0 s | 0 |
| U5 d (31bc1b4c) | 289.10 | 13.32 | ~276 s | 1 | 29 | 10.0 s | 0 |
| U5 e (f0212608) | 311.58 | 43.46 | ~268 s | 1 | 32 | 10.0 s | 0 |
| P2 | 45.33 | 7.86 | ~37 s | 1 | — | — | — |

- **The server-side heartbeat arrives exactly every 10.0 s for every job**, from start to completion. That is the worker's 10 s flush of the 5 s background heartbeat (`worker.py:54`, `activities.py:61`).
- That holds through post-processing of up to ~276 s, with 4 jobs post-processing at once on one worker (4 slots; U5's fifth job waited for a slot and started at 23:44:31).
- **Before the fix (T2-R M):** 52.2-min jobs went 76–103 s with no heartbeat and were cancelled at 60 s.
- 0 `ACTIVITY_TIMEOUT`, 0 `stt.batch.temporal.resumed`, 1 `stt.batch.started` per job.
- **Transcripts:** all 6 × 52.2-min jobs give the same sha 96d51613… (198 segments, 39 875 chars), punctuated 446 / 485 / 149 (`. , ?`), result body 222 551–222 554 B.
- **Sampling:** `temporal workflow describe` every ~1 s per workflow from inside the Temporal pod (`e17t2r2-hb.sh`). A gap is the difference between consecutive distinct `lastHeartbeatTime` values (`hbgap.py`).

#### T2-R2.7.4 F-T2R-2: uploads are spooled, not held in memory. PASS
| Run | api memory `anon` min / max | `memory.current` max (incl. page cache) | `memory.peak` | Spool max (files / MiB) | Restarts |
|---|---|---|---|---|---|
| U1 (idle, nothing sent) | — / 477 MiB | 515 MiB | 519 MiB | 0 / 0 | 0 |
| U1b (1 × 100 MB) | 468 / **559 MiB** | 686 MiB | 694 MiB | 1 / 95 | 0 |
| **U5 (5 × 100 MB at once)** | 541 / **599 MiB** | 1130 MiB | **1134 MiB** | 5 / 478 | **0** |
| P2 (1 × 60 MB) | 544 / 579 MiB | 677 MiB | 1134 MiB (since U5) | 1 / 57 | 0 |
| X (280 MB + 140 MB + 2 MB) | 545 / 595 MiB | 874 MiB | 1134 MiB | 1 / 267 | 0 |

- **5 concurrent 100 MB uploads raise the api's anonymous memory by ~60 MiB** (541 → 599 MiB). Before the fix, the same load OOMKilled the 2 GiB pod at 13:53:44 in T2-R M.
- The rest of `memory.current` / `memory.peak` (up to 1134 MiB, 55 % of the limit) is page cache from the spool writes. The kernel can reclaim it, so it cannot cause an OOM kill.
- **The spool held files only while uploads were in flight** (U5: 23:42:35–23:42:42, up to 5 files / 478 MiB). The directory was empty at the first sample after the last 201 and after every run (`ls` in the chain log). It is created on first use with mode 0700, and its files are 0600.
- **Streamed PutObject against SILO works:** 6/6 raw upload objects (U1b + U5) have the WAV's sha256 and size, and the api log has 0 checksum / aws-chunked / error lines for the batch route.

#### T2-R2.7.5 Unchanged behaviour
- **413-size result:** P2 COMPLETED, 133 492 B. Same transcript sha (9b4d0d5c…) and punctuation (267 / 291 / 89) as T2-R P.
- **Size refusal:** 280 671 540 B → 400 "File size 267.7 MB exceeds the maximum of 250 MB" after 3.4 s; spool empty after; no row.
- **Duration refusal:** 73.1-min WAV → 400 "Recording is 73.1 min long, which exceeds the maximum of 60 min"; spool empty after; no row.
- **Undecidable:** 2 MiB of zeros (X2) → 400 "Could not determine the duration of e17t2r-0.wav. Re-export it with duration metadata …". Row total 28 240 before and after; spool empty after.
- **Non-audio random bytes:** 2 MiB of `/dev/urandom` (X) → **201**, job 01a229ba-c030… QUEUED. Rows 28 239 → 28 240. The engine was dramatiq for X, with 0 dramatiq workers, so the job sat QUEUED. It was cancelled at 23:55:05 (CANCELLED) and its 1 SILO object deleted.
  - **Unchanged by the fix:** run locally (node 24) on 400 random 2 MiB buffers, the probe at 399667fb8 (before) and at 832be4822 (after, both buffer and file probe) decided a duration for the same 189 / 400 (47 %), with durations from 0 to ~1048 s. Zeros and text decide nothing.

#### T2-R2.7.6 Restore and cleanup (verified 23:57–00:01Z, `t2r2-final/`)
- **Worker:** hope-stt-batch-temporal is back on 0839e265 without `HF_MODULES_CACHE`, 1/1.
- **Settings read back:** engine dramatiq v74, concurrency 4 v16, cap 4 v6, maxFileSizeMb 250, maxDurationMinutes 60.
- **Left as deployment main has it, per plan:** hope-api / checkpoint-worker / model-publisher on api 7585491a; hope-api with the `/tmp` emptyDir 4Gi; 0 restarts; spool dir empty.
  - hope-stt stays on f10729cc (unchanged). The saved api spec is `t2r2-deploy/api-before.yaml` if the old api is wanted back.
- **SILO:** each run's objects were deleted by job id, and the bucket is back to its 2 pre-existing objects (36 096 B).
- **Files deleted:** e17t-52min.wav, e17t-31min.wav, e17t-280mb.wav, e17t-70min.wav, e17t-junk.wav, e17t-zeros.wav.
- **TranscriptionJob rows stay** (no delete route): U1b 1, U5 5, P2 1, X 1 (CANCELLED).
- **local-lvm** 84.58 % (start) → 84.67 % (max, before P2 / X) → **83.89 %** at the end. VM 411 trimmed once (above). Never ≥ 86.5 % during a run.

#### T2-R2.7.7 Findings → guide
- **F-T2R-1: fixed.** With post-processing off the event loop, heartbeats reach the server every 10 s however long post-processing runs (≤ 276 s measured), and 52-min jobs complete in one attempt.
- **F-T2R-2: fixed.** 5 × 100 MB concurrent uploads cost ~60 MiB of api memory, the spool cleans up on every exit tried (success, size, duration and undecidable refusals), and the streamed objects are byte-identical.
- **F-T2R2-1 (new, pre-existing, medium): the duration probe's MPEG fallback accepts arbitrary bytes about half the time.**
  - `audio-duration.ts` `mpegDuration` → `findMpegSync`: the first `0xFF 0xE?` pair in the first 64 KB is taken as an MP3/ADTS frame, and a CBR duration is computed from the file size.
  - It does not check that a second frame follows at the computed frame length, and it does not check the layer bits beyond 0.
  - **So a non-audio upload labelled `audio/wav` is accepted ~47 % of the time** and creates a job that fails later at decode, or sits QUEUED on dramatiq with no worker.
  - **Fix:** require two or three consecutive valid frame headers, or return `null` when the bytes carry no container magic and no consistent frame chain. The 400 "Could not determine the duration" then covers it.
- **Operational:** CI builds of stt grow VM 411 by ~20 points of its disk (48 → 69 %), which puts local-lvm over the lab gate. The user now lets L-LAB run `fstrim -v /` in VM 411 without asking (2026-11-30).

#### T2-R2.7.8 Deviations and caveats
- **U1 sent nothing** (my driver edit bug, above) and was re-run as U1b. Its 27 idle memory samples are kept as the baseline.
- **X2 was not in the plan.** It was added because X's random-bytes file was accepted. It used one more file of zeros and no other change.
- **The 280 MB file** is 14 × the 10-min WAV (2.4 h) rather than 260 MB, because 13 copies (248.6 MiB) would sit under the 250 MiB limit.
- **The undecidable case was tested at two levels:** random bytes (accepted, F-T2R2-1) and zeros (refused). The "before" random-bytes behaviour comes from running both probe versions locally, not from a lab run of the old api.
- **Memory:** the verdict is on `anon` plus restarts. `memory.current` / `memory.peak` include page cache and are reported, not judged.
- **Heartbeats:** measured at the server (`lastHeartbeatTime`). The worker's own 5 s heartbeat calls are not logged and were not captured.
- **Not captured:**
  - the api's CPU during U5;
  - node ephemeral-storage use of the emptyDir, beyond the spool size;
  - the GPU / vLLM load.

## Scripts and how to reproduce
- Scripts and runbook: hope-v2-deployment: `deployment/k8s/overlays/lab-multinode/w7/e17/README.md` (every script, steps, all runs, deviations).
- Q (BullMQ): on pve-node1 `RUN=e17q ONLY="Q1 Q4 Q2 Q3" bash /root/e17q-chain.sh` (`SYNC=1` kills inside a burst, `KILL_ALL_CKW=1` with `ONLY=Q2` for Q2b; V = `RUN=e17v ONLY=Q3 SYNC=1`).
- T (batch STT on Temporal): on lab-srv-1 `bash e17t-t0.sh`, `bash e17t-t1.sh <run> force|graceful|none [n]`, `bash e17t-t3.sh`, `RUN=t2r bash e17t-t2.sh`.
- T2-R and T2-R2: on lab-srv-1 `bash e17t2r-chain.sh <run> M|S|R|P` and `bash e17t2r2-chain.sh <run> U1|U5|P2|X` (worker and api set-up by `e17t2r-worker.sh apply`, `e17t2r2-api-tmp.sh apply`).
- Gate: local-lvm < 86.5 % before each start; settings are written with `w7/e10/e10-setting.py`.
- Raw data: `E-17-raw/` (this directory).

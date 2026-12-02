# E-17 — queue fault tolerance (BullMQ + batch STT on Temporal), Profile S lab: PLAN, 2026-11-25 — for orchestrator review, nothing run yet

## Summary
- **Two halves:**
  - **Q (BullMQ):** kill a worker mid-job, restart Valkey, scale out and in, all under steady load.
  - **T (batch STT on Temporal):** kill the batch worker mid-activity, then scale on backlog.
  - Pass: 0 lost jobs, side effects once, stalled jobs reclaimed, chunk-level resume, linear drain (W7-lab-plan §7).
- **Blocker for T:** both lab images carry the W5 code (`stt.temporal_batch_worker`; api/stt fa0419f18, stt-worker b8eb99e5d), but neither deployment branch has a manifest that runs it or a KEDA Temporal scaler (KEDA 2.21 in the lab ships one). T needs a lab-only worker Deployment plus a ScaledObject, or a deployment lane to add them: decision 1.
- **Profile S limit:** Valkey is ×1, so "kill the primary" becomes a Valkey restart (as in E-4). Failover moves to E-14 / Profile M.
- **Size:** about 4 h. Disk change under +0.5 %, plus whatever T's audio and transcripts write to SILO. Start gate: local-lvm < 86.5 % (88.35 % at 02:10Z on 11-25).

## Facts read (2026-11-25, read-only)
- **BullMQ:** global `defaultJobOptions` attempts 3, exponential backoff 1 s (`packages/applications/src/services/baseServices/redis/redis.service.module.ts:40`).
  - No `lockDuration` / `stalledInterval` / `maxStalledCount` anywhere, so the BullMQ defaults apply (30 s lock, 30 s stalled check, maxStalledCount 1).
  - Concurrency per queue is in `queue-concurrency.ts:119`.
- **Consumers:**
  - hope-api runs AuditLog, SysEvent, WebhookDelivery, GeneratePreSummary and others.
  - `hope-checkpoint-worker` (`checkpoint-worker.main.js`) runs TenantCheckpointExport and TenantCheckpointRestore.
  - `hope-model-publisher` runs DownloadAiModel.
  - All are api image sha-fa0419f1, ×1 in the lab.
- **Idempotency** (from the scout, to confirm in P0):
  - AuditLog: no jobId, so a stalled-and-retried job could write a second row. That is the duplicate-side-effect probe.
  - WebhookDelivery: duplicates the outbound POST on a stall.
  - GeneratePreSummary: jobId uuidv7, and its enqueue goes through `idempotency.run`.
  - TenantCheckpointExport: jobId `adopt-<id>`, attempts 1.
- **Batch STT:** `stt.batch.engine` = `dramatiq` (SYSTEM default; settings descriptor `stt-gateway.descriptors.ts:114`). `hope-stt-worker` (the GPU Dramatiq batch worker) is at 0.
  - The Temporal path is `BatchTranscriptionWorkflow` → activity `transcribe_audio`, task queue `stt-batch-<pool>`.
  - Retry 4 attempts (10 s, ×2, max 5 min); heartbeat timeout 60 s; heartbeat `{stage, chunk_offset, attempt}` every ≤ 10 s.
  - Chunk resume reads `heartbeat_details` plus a decode memo in object storage, keyed by job, engine, chunk and span.
  - Submit: `POST /audio/transcription-jobs/batch`; observe with `GET /audio/transcription-jobs/:id`. Temporal ×1 (auto-setup 1.25.1).
- **ASR for batch:** the lab has vLLM ASR on both GPUs (OD-W7-48). Whether the batch activity can use the vLLM engine (no local GPU in the worker pod) is **not yet confirmed**, and decides where the worker runs (P0 step T0).

## Q — BullMQ (about 2 h)
- **Load (steady, 30 min per fault):**
  - A driver on lab-load creates and deletes a lab-only `consultation-context-schema` through Traefik at 2 req/s. Every mutation enqueues AuditLog + SysEvent jobs.
  - Optionally add GeneratePreSummary at 1 per 30 s against LM Studio (decision 3).
  - The driver logs each request id. Ground truth is the audit rows per request id, before and after.
- **Topology:** hope-api 2/2 (CPU HPA pinned, as in E-16) plus checkpoint-worker ×2. Recorded in LAB-DRIFT and restored.

| # | Fault | How | Pass |
|---|---|---|---|
| Q1 | worker killed mid-job | `kubectl delete pod --grace-period=0 --force` on one hope-api pod while its AuditLog/SysEvent jobs are active (queue `active` > 0) | every request has exactly 1 audit row; stalled jobs are reclaimed by the peer within about 30–60 s (`stalled` event or `attemptsMade`); nothing ends in `failed` |
| Q2 | export killed mid-job | TenantCheckpointExport of the lab tenant, then kill the checkpoint-worker pod processing it | the job is either reclaimed and completes with 1 archive object, or fails explicitly with the row marked failed; never a silently stuck row or 2 archives |
| Q3 | Valkey restart (Profile S stand-in for a primary kill) | `kill -9` valkey in hope-redis-0 (as E-4), under load | queues recover after the restart; jobs enqueued before the kill are completed or explicitly failed (AOF everysec, so the last ≤ 1 s can be lost: counted and recorded); no duplicate audit rows |
| Q4 | scale out and in | hope-api 2 → 3 → 2 under load, the scale-in by a normal rollout-style delete (graceful) | in-flight jobs on the removed pod finish or are handed back (graceful `worker.close()`); 0 failed, 0 duplicates; drain time recorded |

- **Evidence:**
  - BullMQ counts per queue every 5 s (`waiting/active/completed/failed/delayed` via `redis-cli` LLEN/ZCARD on the queue keys, read-only).
  - Audit rows per request id (SQL count, read-only), the driver log, pod events, and api logs (stalled/failed lines).

## T — batch STT on Temporal (about 2 h, after decision 1)
- **T0 setup:**
  - Set `stt.batch.engine=temporal` (db-config, as in E-10) and add a lab-only Deployment `hope-stt-batch-temporal` (stt-worker image, `python -m stt.temporal_batch_worker`, pool default) ×2.
  - Confirm the ASR path with one job: vLLM engine, or the synthetic engine if batch allows it (today it refuses batch by name).
- **Load:** 12 jobs of 10-min speech audio (speech-0.wav looped), submitted at 1 per 20 s.

| # | Fault | How | Pass |
|---|---|---|---|
| T1 | worker killed mid-activity | force-delete one worker pod 2–3 min into a job's `transcribe_audio` | the activity retries on the peer after the 60 s heartbeat timeout and resumes from `chunk_offset` (the decode memo is hit for the earlier chunks: fewer ASR calls than a full redo, from vLLM request counts); 1 transcript per job, no duplicate segments, job COMPLETED |
| T2 | scale on backlog | KEDA Temporal scaler (`type: temporal`, task queue `stt-batch-default`, target backlog per replica), min 1 / max 3, then 24 queued jobs | replicas follow the backlog; the drain is linear (jobs completed per minute is flat at max replicas); scale-in after the queue empties cuts no activity (activities finish or retry with resume) |
| T3 | Temporal server restart | delete the hope-temporal pod mid-load | workflows continue after restart; 0 lost, 0 duplicates |

- **Evidence:** Temporal workflow history per job (`tctl`/`temporal` CLI in the pod, read-only), job rows, vLLM request counts per job, decode-memo objects, the KEDA/HPA sampler, and worker logs.

## Not inducible here → E-14 / Profile M
- Valkey primary failover (Sentinel/replica), BullMQ with WAIT, Temporal on CNPG failover.

## Risks / stop rules
- local-lvm ≥ 88 %, or Valkey ≥ 70 %: stop.
- Q3 loses at most the last second of writes by design (AOF everysec): that is recorded, not a FAIL.
- T writes audio and transcripts to SILO (about 12–36 × 10-min WAV ≈ 0.5–1.5 GB). Cleanup is the owner's word.
- No GPU change: vLLM stays as loaded (OD-W7-48).

## Decisions needed
1. **T worker and scaler:** may L-LAB add a lab-only `hope-stt-batch-temporal` Deployment and a `type: temporal` ScaledObject (recorded as a lab delta, proposed for deployment)? Or should a deployment lane add them first?
2. **Flip `stt.batch.engine=temporal`** in the lab for T, and back to `dramatiq` after? OK?
3. **Q load:** the schema create/delete driver only (no LLM)? Or add GeneratePreSummary through LM Studio?
4. **Q3:** Valkey `kill -9` under load (Profile S stand-in), or skip it to E-14?

## Scripts and how to reproduce
- Scripts and runbook: hope-v2-deployment: `deployment/k8s/overlays/lab-multinode/w7/e17/README.md` (every script, steps, all runs, deviations).
- Q (BullMQ): on pve-node1 `RUN=e17q ONLY="Q1 Q4 Q2 Q3" bash /root/e17q-chain.sh` (`SYNC=1` kills inside a burst, `KILL_ALL_CKW=1` with `ONLY=Q2` for Q2b; V = `RUN=e17v ONLY=Q3 SYNC=1`).
- T (batch STT on Temporal): on lab-srv-1 `bash e17t-t0.sh`, `bash e17t-t1.sh <run> force|graceful|none [n]`, `bash e17t-t3.sh`, `RUN=t2r bash e17t-t2.sh`.
- T2-R and T2-R2: on lab-srv-1 `bash e17t2r-chain.sh <run> M|S|R|P` and `bash e17t2r2-chain.sh <run> U1|U5|P2|X` (worker and api set-up by `e17t2r-worker.sh apply`, `e17t2r2-api-tmp.sh apply`).
- Gate: local-lvm < 86.5 % before each start; settings are written with `w7/e10/e10-setting.py`.
- Raw data: `E-17-raw/` (this directory).

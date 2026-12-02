# TASK-1098: Platform scaling to 100+ concurrent streams and batch jobs

| Field | Value |
|---|---|
| Status | **In Progress.** Plan approved in principle. Implementation waits for an explicit "go" per wave, and W0 needs model-load approval. |
| Type | infrastructure / refactor |
| Branch | `dev-2.2` |
| Ticket number | Provisional. Re-scan `docs/implementation/`, `docs/archive/`, `git log --all` and every worktree immediately before the first commit, because ticket numbers have collided between sessions before. |
| Owner decisions | OD-1 to OD-7 accepted on 2026-10-24, with OD-2 deferred to the W0 results (§7) |

---

## 1. Requirement analysis

HOPE must serve **more than 100 concurrent users**. In the worst case that is more than 100 realtime audio
streams (PCM16 over WebSocket) **and** more than 100 batch transcription jobs in flight at the same
time. The owner allowed Dramatiq + Redis to be replaced where best practice says so.

Success criteria. Each one is measurable, and W0 sets the numeric targets:

| ID | Criterion |
|---|---|
| SC-1 | 100 concurrent realtime streams on the prod-shape GPU budget. p95 end-of-utterance → final ≤ the target set in W0, provisionally ≤ 3 s. No final transcript is lost. |
| SC-2 | 100 queued and running batch jobs with none lost through a worker kill, a Redis restart or a gateway restart. No tenant starves another. |
| SC-3 | Every stateless tier (api, stt ingest) runs N > 1 replicas. A client resume works on any replica. |
| SC-4 | Over capacity, new sessions are refused **explicitly** (429 + `Retry-After` / WS close code). Admitted sessions never degrade below SC-1. |
| SC-5 | Capacity, queue depth and queue wait are visible in Grafana, and they drive autoscaling and alerting. |

Out of scope: TTS (owner rule: never run TTS), the text, nlp and guardrail inference paths, multi-node cluster
expansion, and any model change. Model choice stays with the ASR Agent.

---

## 2. Method

Four agents ran in parallel. Tiers follow `.claude/rules/14-multi-agent-worktrees.md` §1.
Discovery and research ran on cheaper tiers. The judging stage, this synthesis, ran on Opus.

| Agent | Tier | Lens |
|---|---|---|
| hope-scout A | sonnet | Realtime streaming path, browser → gateway → stt → engine → back |
| hope-scout B | sonnet | Every queue and workflow engine, the job lifecycle, cluster deployment shape |
| researcher C | sonnet | Job-queue technologies (2025–2026), web-cited |
| researcher D | sonnet | Serving streaming ASR on few GPUs, plus WebSocket scaling, web-cited |

All code findings are **static reads**. Nothing was executed. Items marked *(unverified)* must be
checked by the lane that touches them. Items marked *(general)* are standard industry practice that
the researchers could not tie to a citable source.

---

## 3. Current state: findings

### 3.1 Realtime streaming path

```
browser / vox-node ──WS /ws/stt/stream──▶ apps/api SttWsGateway
   (binary PCM16 + JSON, single-use ?ticket=)         │ XADD stt:audio:{sid}, stt:control:{sid}
                                                      ▼
                                          Redis Streams (consumer groups)
                                                      │ XREADGROUP
                                                      ▼
                                   apps/stt session_manager (asyncio, 1 inference loop per session)
                                                      │ engine: whisper.cpp | faster-whisper | vLLM | cloud
                                                      ▼
                     XADD stt:result:{sid} ──▶ gateway XREADGROUP BLOCK 500ms ──▶ client
                     segment outbox ──HTTP POST internal/stt/segments (≤25/batch)──▶ gateway
```

| Hop | Evidence | Finding |
|---|---|---|
| Gateway WS | `apps/api/src/modules/streaming/stt-ws.gateway.ts:485,491,498` | Sessions live in an in-process `Map<WebSocket,SessionInfo>` and `sessionsById`. The resume buffer (`RESUME_BUFFER_SIZE=200`, `:125`) and the grace timers live there too. |
| Resume | `stt-ws.gateway.ts:460` | A resume onto a fresh `SessionInfo` (another replica) is **rejected**. **Scale-out blocker.** |
| Connection cap | n/a | No maximum-connections cap was found at the gateway. |
| Audio bridge | `packages/applications/src/services/stt/streaming/streamingAudioBridge.service.ts:33,307,355` | XADD `MAXLEN 10000`. One shared ioredis writer. On overflow the stream trims the oldest frames, and failed XADDs count as `droppedAudioFrames` (`stt-ws.gateway.ts:2094`). |
| Result reader | `streamingAudioBridge.service.ts:25,49-77,173,528` | XREADGROUP BLOCK 500 ms, one read loop per session. XAUTOCLAIM hands work over from a dead reader, which makes this part **replica-tolerant**. |
| Session create | `apps/stt/src/stt/streaming/api/routes.py:139` | `POST /streaming/sessions` answers 503 + `Retry-After` when stt is at capacity. |
| Capacity guard | `apps/stt/src/stt/streaming/capacity_guard.py:43` | An `asyncio.Lock` over an in-process set, so it is **per process, not fleet-wide**. |
| Profile caps | `apps/stt/src/stt/streaming/execution_profile.py:161,166,190,212` | `max_concurrent_streams` is 100, 40 or 20 depending on profile. `asr_max_batch_size=32`. |
| whisper.cpp | `apps/stt/src/stt/.../whisper_cpp_asr.py:133-136,220` | A `threading.Lock` per model_id serialises decodes: one at a time per model per process. **No batching across streams.** |
| faster-whisper | `cross_stream_batcher.py:105-167`, `faster_whisper_asr.py:224,484`, `session_manager.py:3719` | `CrossStreamBatcher` flushes on `max_batch_size` or `max_wait_ms`. **Already batches across sessions.** |
| vLLM | `vllm_asr.py:57,61-93` | HTTP to `apps/vllm`. The per-loop semaphore is **unbounded when `max_concurrent` is unset**. 503 `engine_capacity` / `draining` → fallback chain. |
| Egress backpressure | `stt-ws.gateway.ts:150-192,1835` | A governed `bufferedAmount` watermark coalesces superseded partials. **Finals are never dropped.** |
| Segment outbox | `apps/stt/src/stt/streaming/segment_outbox.py:50` | Batches that fail retryably go to a shared Redis hash with a 90 s lease. 408/425/429/5xx are redriven. Other 4xx are dropped. |
| Session recovery | `session_manager.py:7012` | On startup it scans `stt:session:*`. In-process decoder state lost on a worker death is only partly rebuilt *(unverified)*. |

Redis keys on the streaming path:

| Key | Type | Bound |
|---|---|---|
| `stt:audio:{sid}` | Stream + consumer group | MAXLEN 10000, EXPIRE 1 h (`session.py:690-698`) |
| `stt:result:{sid}` | Stream + group | MAXLEN `streaming_result_stream_maxlen`, EXPIRE 1 h |
| `stt:control:{sid}` | Stream | EXPIRE 1 h |
| `stt:session:{sid}` | Hash (metadata) | EXPIRE 24 h (`session.py:702`) |
| `stt:worker:{wid}` | Heartbeat | TTL `streaming_worker_heartbeat_ttl_s` = 30 s (`session_manager.py:792,836,7582`) |
| outbox hashes | Hash | 90 s lease |

No pub/sub is used on the audio or result path. The ingest → inference decoupling over Redis Streams
is **already the right shape**. The blockers are the gateway's in-memory state, the per-process
capacity guard and the engine concurrency model.

### 3.2 Batch transcription path (Dramatiq)

| Item | Evidence | Finding |
|---|---|---|
| Actor | `apps/stt/src/stt/transcription/workers/transcribe_file.py:57-63` | `transcribe_file`, queue `stt_batch`, `max_retries=3`, backoff 10 s to 300 s, `time_limit` = `transcription_timeout_seconds` (default 600 s, `core/config/settings.py:547-549`) |
| Broker | `apps/stt/src/stt/core/messaging/broker.py:7-8,23-101` | `RedisBroker` with Retries, TimeLimit, AgeLimit, CurrentMessage, a Prometheus gauge and a queue-depth gauge. `should_retry` checks `NON_RETRYABLE_EXCEPTIONS` and `worker_max_retries` (default unverified). |
| Worker | `apps/stt/docker/Dockerfile:644,678`, `apps/stt/src/stt/worker.py:506,516` | `dramatiq stt.worker --processes 1 --threads 4`. Consumes `stt_batch` and `default`. **No priorities.** |
| Per-job gate | `apps/stt/src/stt/core/job_concurrency.py:11-35,149` | A thread semaphore resizable at runtime. **Per process** (its own comment says so). |
| Heartbeat | `worker.py:66-150,196-253,281-323` | A file per PID under `/tmp/stt-worker-heartbeat`, read by the k8s liveness probe. It is not a per-job heartbeat to the broker. |
| **Enqueue** | `packages/applications/src/services/stt/realtime/transcriptionRealtime.service.ts:34-35,257-261` | The **gateway hand-builds Dramatiq's wire format** in TypeScript: `HSET dramatiq:stt_batch.msgs`, `RPUSH dramatiq:stt_batch`, publish `dramatiq:__events__`. This couples us to undocumented internals of a Python library. |
| Status | `apps/stt/src/stt/core/api_client/gateway.py:18,29,182,258,282` | Worker → gateway HTTP `PATCH /internal/stt/jobs/{id}/start|progress|complete`. **Postgres is the source of truth.** Statuses include COMPLETED, FAILED, CANCELLED and DEAD. The gateway maps conflicts and terminal states. |
| Cancellation | `transcribe_file.py:246-256,304-312` | Checked before download and before transcribe (`JobCancelledError`). Not checked mid-decode. |
| DEAD / stale reaping | `transcriptionJob.service.ts:479` | A DEAD status exists. Whether a reaper moves stale PROCESSING jobs to DEAD is unverified. |

### 3.3 Other async systems (context; unchanged by this ticket)

- **BullMQ** has about 15 queues (`packages/domains/src/enums/JobQueue.enum.ts`, concurrency in
  `packages/applications/src/services/baseServices/redis/queue-concurrency.ts`). They cover SysEvent, webhooks, audit log, DNA
  reports, knowledge ingest, fact ledger, pre-summary, model download, exemplar mining, tenant
  checkpoints and the usage outbox. Producers and consumers both run inside the gateway, apart from the model-publisher worker.
- **Temporal** runs `harness-task-queue` (`apps/harness/src/harness/core/config.py:41`), with a separate worker (`temporal/worker.py:337-406`).
- **`@Cron`** jobs: agent-run ceiling sweep (1 min), run-stream orphan sweep (10 min), health and readiness (30 s),
  guardrail reconcile (5 min), tenant-checkpoint sweeps, and the daily retention jobs.

### 3.4 Deployment (`hope-v2-deployment/deployment/k8s`)

| Workload | Replicas / HPA | Resources | Evidence |
|---|---|---|---|
| `hope-api` | 1 / HPA 1–3 (CPU) | req 500m/512Mi, lim 2/2Gi | `base/api.yaml:40,175-179,223-224` |
| `hope-stt` | 1 / HPA 1–1 | req 2/8Gi/1 GPU, lim 8/24Gi/1 GPU | `base/stt.yaml:16,450-456,505-506` |
| `hope-stt-worker` | 1 / HPA 1–1 (75 % CPU) | req 2/8Gi/1 GPU, lim 8/16Gi/1 GPU, `runtimeClassName: nvidia` | `base/stt-worker.yaml:14,351-357,387-406` |
| Redis (Valkey 8.1) | 1 | `maxmemory 512mb`, `noeviction`, **AOF `appendfsync everysec`**, RDB off | `components/data-tier/redis.yaml:29,44-80` |

- **Correction to a common assumption:** cluster Redis **is persistent** (AOF). Only local-dev compose
  disables persistence. A Redis restart in the cluster therefore loses at most about 1 s of writes.
  With `noeviction` at 512 MB, a large backlog of audio streams makes Redis **refuse writes**. That
  makes Redis memory a hard ceiling to size in W1.
- KEDA is not installed. All autoscaling is CPU-based.
- GPU budget: dev has 2× RTX 2000 Ada 16 GB, time-sliced ×4, giving 8 units with 6 in use. Time-slicing gives **no memory
  isolation and no added compute**. Prod has **one RTX A6000 48 GB** (sm_86, no FP8 and no MIG).
  Results measured in dev **do not transfer** to prod (see memory `gpu-estate-dev-vs-prod`).

### 3.5 Bottleneck summary (ranked)

| # | Bottleneck | Limits | Fix wave |
|---|---|---|---|
| B1 | GPU decode throughput, plus whisper.cpp's per-process serial lock | SC-1 | W0 measure, W1 engine routing |
| B2 | Gateway session state in memory, so a resume needs the same replica | SC-3 | W1 |
| B3 | Capacity guard and job gate are per process; no fleet-wide or per-tenant admission | SC-4 | W1 |
| B4 | vLLM client semaphore unbounded by default | SC-1 / SC-4 | W1 |
| B5 | Batch: single worker, no fairness or priority, hand-built Dramatiq wire format | SC-2 | W2 |
| B6 | Redis 512 MB `noeviction` ceiling under 100 streams + backlog | SC-1 / SC-2 | W1 sizing |
| B7 | CPU-only HPAs capped at 1, no queue-depth signal | SC-5 | W3 |

---

## 4. Best practices and technologies (research)

### 4.1 Job queue technologies

| Option | Durability | Long GPU jobs | Per-tenant fairness | Observability | Ops burden here | Python ↔ TS | Verdict |
|---|---|---|---|---|---|---|---|
| Dramatiq + Redis (AOF) | 3 | 2 | 1 | 2 | 4 (exists) | 1 | Replace |
| **Temporal (task queue per GPU pool)** | 5 | 5 | 3 | 5 | 5 (exists) | 5 | **Adopt** |
| Hatchet | 4 | 4 | 4 | 4 | 2 (new orchestrator) | 4 | Reject: second orchestrator |
| NATS JetStream work queue | 4 | 3 | 3 | 3 | 2 (new stateful system) | 4 | Reject |
| RabbitMQ quorum queues | 4 | 3 | 2 | 3 | 2 | 4 | Reject |
| Celery | 3 | 3 (visibility-timeout/prefetch pain) | 2 | 3 | 2 | 1 | Reject |
| Taskiq / arq | 2 | 2 | 1 | 1 | 3 | 1 | Reject |
| Redis Streams consumer groups (hand-rolled) | 3 | 2 | 1 | 2 | 3 | 3 | Reject for batch. Keep for streaming. |

Scores run from 1 (poor) to 5 (best). The Temporal and Dramatiq rows are backed by citations. The others are the
researcher's background knowledge *(unverified)*.

**Why Temporal**

- **Durable state already in Postgres.** No new stateful system, and Redis stays a cache and stream bus.
- **Activity heartbeats.** Set `heartbeat_timeout` to 30–60 s so a dead GPU worker is detected in seconds,
  not at `start_to_close_timeout`. Put a resume checkpoint in `heartbeat_details` (for example the last
  transcribed chunk offset) so a retry resumes and does not restart. *(Verify the Python SDK's heartbeat
  throttling behaviour in the SDK docs.)*
- **Small histories.** One workflow is a handful of activities. Never put audio in a payload.
  Use the **claim-check** pattern (an object-store key), which the harness already uses (`harness-claim-check` bucket).
- **PHI.** Temporal persists payloads, so use an **encrypting data converter / codec** (Vault Transit
  key). Transcript text comes back by key, never inline.
- **Interop.** The gateway starts workflows with the **TypeScript SDK** (`@temporalio/client`) and Python
  workers execute them. This retires the hand-built Dramatiq wire format.
- **Worker tuning.** Use a **fixed-size slot supplier** for GPU workers, with slots equal to the number of jobs that fit in VRAM.
  The resource-based tuner reads CPU and RAM, not GPU memory, so it is the wrong signal here.
- **Rate limits.** `max_task_queue_activities_per_second` is a server-side, queue-wide cap. Every
  worker on a queue must set the same value, or they thrash and the last poller wins. A nonzero value
  disables eager activity execution. `max_activities_per_second` is per worker.
- **Autoscaling.** KEDA ≥ v2.17 ships a native **Temporal scaler** that scales on task-queue backlog. Use
  backlog as the leading signal and GPU utilisation only as a guardrail. Add a cooldown and a min-replica
  floor, and give workers a graceful-shutdown period longer than a heartbeat interval so scale-down never kills
  a running job.
- **Fairness gap.** A Temporal task queue is FIFO. Mitigations, simplest first:
  1. A per-tenant in-flight cap enforced at the gateway before the workflow starts. Excess jobs stay in
     Postgres `QUEUED` and a dispatcher releases them.
  2. Priority keys, and task-queue fairness if our server version supports them. *(Check the Temporal
     server version and docs; unverified.)*

**Dramatiq status:** still released (2.0.0 in Nov 2025, 2.1.0 in Mar 2026). It is maintained mainly by a single
person. It is not abandoned, but it is Python-only, and it has no per-job heartbeat checkpoint and no fairness.

### 4.2 Serving many realtime ASR streams on few GPUs

- **Batch windows across sessions; never run one decoder per session.** Whisper scaling is bound by memory
  bandwidth, and gains flatten past a concurrency knee (Phonexia). On an L4, Whisper RTFx rose from
  27× at batch 1 (beam 4) to 41× at batch 4. Streaming-native Parakeet reached about 239× at batch 8 and Nemotron streaming about 259× (E2E Networks).
- **Unbatched baseline:** faster-whisper large-v3 held 5 streams at RTF ≤ 1 on an RTX 3090 and 11 on an RTX
  5090 (GigaGPU). Batching should beat this.
- **Budget arithmetic (our estimate, not sourced):** 100 streams with ~7 s windows re-decoded
  every 1–2 s means roughly 2–3× audio overhead, so the system needs about **200–300× aggregate RTFx**. That
  is above one Whisper GPU's batched figure. So partial cadence, model size and window overlap are the levers, and **W0 must measure them**.
- **No citable streams-per-GPU number exists for the A6000 or RTX 2000 Ada.** Measure it.
- **vLLM Whisper:** one community comparison on A100 and L4 at concurrency 1–128 reported poor vLLM
  transcript quality. That is provisional, with the author planning a retest. Our own ml-en evaluation decides OD-2.
- NVIDIA Riva/NIM publishes streaming tables from 1 to 1024 streams using `--simulate_realtime`. That is the
  methodology template for W0.
- Streaming-native models (Parakeet, Nemotron) are far cheaper per stream, but they must pass the
  Malayalam / ml-en quality bar. That is a model decision for the owner and out of scope here.

### 4.3 Ingest vs inference tiers *(general)*

- The gateway is a thin pass-through. **Session state lives in Redis**, keyed by `sessionId`: owner,
  tenant, last seq, the resume ring of finals, and grace deadline. **Any replica can resume.**
- A queue or stream between ingest and inference. Redis Streams already plays this role, so keep it.
- Sticky routing is only an optimisation. **Correctness never depends on it.**

### 4.4 WebSocket scaling at the gateway

- **Cloudflare proxy idle timeout is about 100 s**, and it cannot be configured below the Enterprise plan. Send **application-level
  pings every 20–30 s**. TCP keepalive is too slow (websocket.org, Cloudflare community). cloudflared
  tunnel and Traefik behaviour is **unverified, so test both**.
- Load: 100 × PCM16 mono 16 kHz is about 32 KB/s per stream, or about 3.2 MB/s in total. Node handles thousands of sockets. The
  real risk is **event-loop stalls** from per-frame work, so measure event-loop lag. *(general)*
- Load-balance long-lived sockets with **least connections**, not round-robin. On rollout, **drain** gracefully and let clients
  resume. Reconnect storms behind one tunnel are correlated, so add **jittered backoff**. *(general)*

### 4.5 Admission control, fairness and degradation *(general)*

- Admit at **session create**. When full, refuse with HTTP 429 + `Retry-After` (WS: a close code) rather than degrade
  every session. Apply a **fleet-wide** cap and a **per-tenant** cap, both resolved tenant → SYSTEM.
- Use weighted fair queueing at the decode batcher so one tenant's burst cannot starve another.
- Shedding order under overload:
  1. Coalesce or drop partials (already done at egress).
  2. Lengthen the partial cadence.
  3. Use a cheaper partial decode.
  4. **Never drop finals or audio.**
- Bound every queue and buffer, per session and per tier.
- **Scale and alert on queue-wait p95 and batch-queue depth, not GPU utilisation.** Utilisation hits
  100 % long before latency breaks. On a fixed GPU fleet the signal mainly drives **admission and alerts**.

### 4.6 Load-testing methodology

- Replay **real ml-en consultation audio at real time**, with realistic silence and VAD behaviour, in the style of Riva `--simulate_realtime`.
- Concurrency sweep: 1, 8, 16, 32, 64, 100 and 130. Each step at least 10 min, plus one soak of at least 30 min at the chosen limit.
- Record at each step:
  - RTF and aggregate RTFx
  - partial latency p50/p95
  - **end-of-utterance → final p95**
  - queue wait
  - dropped or coalesced partials
  - GPU memory and SM %
  - Redis memory
  - gateway event-loop lag
  - **WER/CER versus the single-stream baseline**, because batching and degradation can change accuracy
- **The knee** is where final p95 or queue wait breaks. Set the admission limit at **70–80 % of the knee**.
- Also test: reconnect and resume under load, a worker kill mid-session, a gateway pod kill, and running through the cloudflared tunnel versus direct.
- Keep the box quiet while measuring (memory `task-935-stt-live-path-lessons`).

---

## 5. Owner decisions (accepted 2026-10-24)

| # | Decision | Resolution |
|---|---|---|
| OD-1 | Batch queue | **Temporal**, one activity task queue per GPU pool. Retire Dramatiq after a run behind a flag. |
| OD-2 | Streaming engine under load | **Deferred to the W0 results.** Candidates: faster-whisper `CrossStreamBatcher`, or vLLM with a bounded `max_concurrent`. whisper.cpp only below its measured knee. |
| OD-3 | Gateway scale-out | **Redis-backed session state.** Sticky routing is an optimisation only. |
| OD-4 | Per-tenant caps | Governed settings (registry descriptors), tenant → SYSTEM cascade, platform defaults set from W0. |
| OD-5 | Over capacity | **Refuse**: 429 + `Retry-After` on session create, a defined WS close code. Batch jobs queue, they are not refused. |
| OD-6 | Model loads for W0 | Accepted in principle. **Ask the owner again before each load or unload, naming the model** (owner rule: no model load without approval). |
| OD-7 | KEDA | **Install KEDA** through the deployment repo. Git is the only write path. |

---

## 6. Implementation plan

Order: W0 → (W1 ∥ W2) → W3 → W4. W1 and W2 touch disjoint packages and can run as parallel
worktree lanes per rule 14. The orchestrator owns merges, `pnpm install`, DB migrations and infra
commands. Lanes run **only their own new or failing test files**. Full gates run only after everything is merged
(owner rule). Never push (owner rule). No `Co-Authored-By` trailers.

### W0: Baseline measurement (no production code)

| Step | Detail |
|---|---|
| W0.1 | Load-test harness `scripts/load/stt-concurrency/`: a vox-node `RealtimeSttSocket` driver replaying N ml-en WAVs at real time, plus a batch submitter for N jobs. Reports JSON + Markdown per §4.6. |
| W0.2 | Instrumentation gaps: queue-wait histogram in `CrossStreamBatcher`, gateway event-loop lag gauge, fleet session gauge, Redis memory panel. |
| W0.3 | Sweeps per candidate engine (whisper.cpp, faster-whisper batched, vLLM), each **after owner model approval**. Run on dev, and on the prod-shape A6000 if access exists. |
| W0.4 | Results table appended here (§9). Owner decides OD-2. Admission limits = 70–80 % of the knee. |

Exit: the knee per engine is known, OD-2 is decided, and SC-1's numeric target is fixed.

### W1: Realtime scale-out (lane A, `apps/api` + `packages/applications/src/services/stt/streaming` + `apps/stt/src/stt/streaming`)

TDD, with failing tests first:

1. **Redis session store** for the gateway, holding `SessionInfo`, the resume ring and the grace deadline.
   - Tests:
     - A resume on replica B succeeds for a session opened on replica A (two gateway instances in an integration test).
     - The ring is bounded.
     - `buffer_overflow` is still reported.
     - The owner and tenant checks are preserved (404-over-403).
     - Close 4409 still fires on a duplicate owner.
2. **Fleet-wide admission** replaces the per-process `CapacityGuard`: Redis atomic counters (Lua),
   global + per-tenant, with a lease/TTL reclaimed from the `stt:worker:{wid}` heartbeat.
   - Tests:
     - The N+1th session is refused with 429 + `Retry-After`.
     - A dead worker's slots are reclaimed.
     - A tenant at its cap does not block another tenant.
3. **Governed settings** (OD-4): `stt.capacity.maxStreams` (SYSTEM) and `stt.capacity.perTenantMaxStreams`
   (tenant → SYSTEM), `failMode: open-to-default`, defaults from W0.
4. **Engine concurrency:** a bounded `max_concurrent` for vLLM, never unbounded, sourced from the serving spec.
   Routing follows OD-2. Weighted per-tenant fairness in `CrossStreamBatcher`.
   - Test: one tenant's burst does not raise another tenant's queue-wait p95 beyond X.
5. **WS keepalive:** server ping every 20–30 s (governed), and client pong handling in both SDKs, with jittered reconnect.
6. **Redis sizing:** measure peak memory at 130 streams in W0. Raise `maxmemory` in the deployment repo
   and alert at 70 %.

### W2: Batch on Temporal (lane B, `apps/stt/src/stt/transcription` + `packages/applications/src/services/stt` job services)

1. Python: a `BatchTranscriptionWorkflow` plus a `transcribe_audio` activity wrapping the existing
   `transcribe_file` body.
   - Task queue `stt-batch-<pool>`.
   - Activity settings: heartbeat every ≤ 10 s with a chunk-offset checkpoint, `heartbeat_timeout` 60 s, `start_to_close_timeout`
     from `transcription_timeout_seconds`, and a bounded `RetryPolicy` with non-retryable = `NON_RETRYABLE_EXCEPTIONS` and `RESOLVED_SPEC_REQUIRED`.
   - Cancellation through Temporal cancel, propagated into the decode loop.
   - Determinism rules from `06-python-services.md` apply.
2. An encrypting payload codec (Vault Transit). Claim-check only: the object key goes in the payload, never audio or transcript text.
3. The worker is a separate process with a `FixedSizeSlotSupplier`, with activity slots set to the VRAM-measured job capacity, and graceful shutdown.
4. Gateway: start the workflow with `@temporalio/client` (workflow id = job id, so it is idempotent). Delete the hand-built
   Dramatiq HSET/RPUSH. The existing HTTP status callbacks and the Postgres job table stay the source of truth.
5. Fairness: a per-tenant in-flight cap (governed setting) plus a dispatcher that releases `QUEUED` jobs in
   tenant round-robin. A stale-PROCESSING reaper moves jobs to DEAD.
6. Flag `stt.batch.engine = dramatiq | temporal` (SYSTEM, default `dramatiq` until W4). Then remove Dramatiq:
   the `dramatiq` dependency, `broker.py`, the actor wiring, Dockerfile CMD, `uv lock`. **Note:** a `uv.lock`
   change rebuilds every Python image (memory `uv-lock-change-rebuilds-every-python-image`), so batch
   it with another lock change or accept the CI time.
7. Tests:
   - A workflow replay test.
   - Killing the worker mid-activity: the job resumes from its checkpoint, not from zero.
   - Cancelling mid-decode.
   - With two tenants of 50 jobs and one tenant of 500, the small tenants are not starved.
   - Gateway unit: start-workflow idempotency.

### W3: Cluster (deployment repo `hope-v2-deployment`, Git only)

1. Install KEDA (Helm chart via Argo, pinned version ≥ 2.17).
2. ScaledObjects:
   - `hope-stt-worker` on the Temporal backlog of `stt-batch-<pool>`, with min 1, max bounded by free GPU units, and a cooldown.
   - `hope-stt` on the fleet session gauge (Prometheus scaler).
   - `hope-api` replicas ≥ 2 once W1 lands, with least-connections ingress and a PodDisruptionBudget.
3. Prod overlay sized for a single A6000. Stream and job slots come from the W0 knee. No time-slicing assumption.
4. Redis `maxmemory` raised per the W1 measurement, plus alerts.
5. `kustomize build overlays/dev` locally, and all eight deployment-repo CI jobs green.

### W4: Verify and cut over

- Re-run the W0 sweep at 100 and 130 streams + 100 batch jobs **concurrently**, through the cloudflared tunnel.
  Run the chaos cases: kill a gateway pod, kill an stt worker, restart Redis.
- E2E per owner standard: ALaaS → cluster, realistic sessions, logs and DB watched. Capabilities not covered, such as TTS, are reported as not covered.
- Flip `stt.batch.engine=temporal`. After one stable release, remove Dramatiq (W2.6).
- Full gates after the full merge: `pnpm lint:all`, `pnpm typecheck:all`, `pnpm test:unit`, `stt:test`, `api` e2e, and the five API artefacts if routes changed.

### Risks

| Risk | Mitigation |
|---|---|
| GPU throughput cannot reach 100 streams on one A6000 at the ml-en quality bar | W0 finds this first. The options then are admission caps (OD-5), a cheaper partial cadence, or more GPUs. The owner decides. |
| Temporal history or payload holds PHI | Codec encryption + claim-check, reviewed in a W2 security lens |
| Redis becomes a single point of failure for both streaming and admission | Already true today. AOF is on. Sentinel/HA is a follow-up, not in scope. |
| A vocabulary or graph change in the harness's Temporal | A separate task queue, so the harness is untouched |
| Two writers in the primary checkout | Lanes in worktrees. Re-check HEAD before each merge (memory `shared-checkout-second-writer`). |

---

## 7. Instructions and guidance for lanes

- Read the rules: `00`, `01`, `14`, plus per lane: W1 → `05`, `04`, `06`, `08`; W2 → `06`, `04`, `02` if a job column is added; W3 → `09`.
- No hardcoded config. Every cap, interval and slot count is a governed setting or comes from the serving spec. Env holds bootstrap values only (Temporal address).
- `X-Tenant-Id` is mandatory on internal calls. Admission and fairness keys always include `tenantId`.
- Never load, unload or swap a model without owner approval. Never run TTS. Never push. Never start the local HOPE stack unasked.
  "Local e2e" means local ALaaS → cluster.
- Worktree hygiene: symlink `node_modules` from the primary and never `pnpm install` inside `.claude/worktrees/*`. Copy the `.env.*` files.
  Run Python with `~/miniconda3/envs/arcaenv/bin/python -m pytest`, because `conda run` is broken in the sandbox.

---

## 8. References

**Temporal**
- Worker runtime tuning (slot suppliers, tuners): https://docs.temporal.io/develop/worker-performance/runtime-tuning
- Resource-based auto-tuning: https://temporal.io/blog/resource-based-auto-tuning-for-workers
- Python `FixedSizeSlotSupplier`: https://python.temporal.io/temporalio.bridge.worker.FixedSizeSlotSupplier.html
- Task-queue rate-limit semantics (`max_task_queue_activities_per_second`): https://docs.rs/temporalio-sdk/0.6.0/temporalio_sdk/runtime/struct.WorkerConfig.html
- KEDA Temporal scaler announcement: https://temporal.io/blog/announcing-keda-based-auto-scaling-for-temporal-workers
- KEDA + VPA + slot suppliers talk (Mar 2026): https://hasgeek.com/homebrew/foss-talks-3/sub/autoscaling-temporal-workers-with-keda-vpa-and-slo-TDqNcfhXQ5GospWoMU3k59
- Autoscaling signals for AI workloads: https://hackernoon.com/choosing-the-right-autoscaling-signals-for-ai-workloads

**Dramatiq**
- Releases: https://pypi.org/project/dramatiq/
- Package health: https://mcp.depscope.dev/pkg/pypi/dramatiq

**Streaming ASR**
- Whisper serving framework comparison (vLLM vs faster-whisper vs HF): https://dyl5051.substack.com/p/choosing-a-whisper-serving-framework
- faster-whisper concurrency per GPU: https://gigagpu.com/?p=30102
- Whisper scaling limits (Phonexia): https://docs.cloud.phonexia.com/products/speech-platform-4/3.5.0/technologies/speech-to-text/enhanced-speech-to-text-built-on-whisper/scaling
- L4 benchmark (Whisper, Parakeet, Nemotron): https://www.e2enetworks.com/blog/benchmarking-asr-models-nvidia-l4-parakeet-whisper-nemotron.md
- NVIDIA Riva ASR performance methodology: https://docs.nvidia.com/deeplearning/riva/archives/2-24-0/asr/asr-performance.html
- NVIDIA open ASR throughput FAQ: https://perspectives.nvidia.com/nemotron-speech/task/faq/open-asr-models-throughput-benchmarks/

**WebSocket / edge**
- Cloudflare WebSocket guide: https://websocket.org/guides/infrastructure/cloudflare/
- Cloudflare 100 s timeout thread: https://community.cloudflare.com/t/cloudflare-websocket-timeout/5865

**Internal**
- `.claude/rules/06-python-services.md` (Temporal determinism, peer clients), `09-infrastructure-devops.md` (config tiers, GPU budget, Git-only cluster writes), `14-multi-agent-worktrees.md`
- `docs/operations/inference/README.md` §"vLLM ASR pool"

---

## 9. Horizontal scaling and node expansion (discussion, 2026-10-24)

**Principle.** No pod holds state that another pod cannot pick up. Once that is true, adding pods or nodes is
only a replica-count change. **GPU capacity, not pod count, is the ceiling.**

### 9.1 Per tier at N pods (after W1 and W2)

| Tier | How N pods work | Remaining caveats |
|---|---|---|
| `hope-api` (CPU) | WS session record, resume buffer and grace deadline live in Redis (W1), so any pod can resume. Result streams are already replica-tolerant: consumer groups plus XAUTOCLAIM. | A socket is still physically on one pod, so that pod's death means a client reconnect and resume. **`@Cron` jobs run on every pod.** Each needs a Redis leader lock (`SET NX PX`) or must be proven idempotent (W1 audit). BullMQ workers are already multi-pod safe. |
| `hope-stt` (GPU) | Audio arrives over Redis Streams, so a pod can be on any node. The fleet admission counter in Redis replaces the per-pod `CapacityGuard`. The per-worker heartbeat `stt:worker:{id}` publishes free slots. | A dead pod loses the in-memory decoder state of its live sessions (see §10). Place new sessions on the pod with the most free slots, so batching stays dense. |
| `hope-stt-worker` (GPU) | Temporal workers poll `stt-batch-<pool>`. A new pod is just more slots, with no coordination. KEDA scales on backlog. A dead pod is detected by a missed heartbeat, and the job is retried elsewhere from its checkpoint. | `maxReplicaCount` must equal the free GPU units. Grace period must be longer than the heartbeat window. |
| Redis / Postgres / Temporal / MinIO | Not scaled by replicas. These are the shared SPOFs. | Size Redis memory from W0 (512 MB `noeviction` today). Postgres has `max_connections=200` against about 12 workloads today. **Count connections at the target replicas.** PgBouncer is worth adding then (migrations keep `DIRECT_URL`). Redis Sentinel or a replica once there is a second node (follow-up). |

### 9.2 GPU reality

- A dev time-slice is a **share of the same card's compute, with no memory isolation**. Two STT pods on one 16 GB
  card split throughput, and one pod can run the other out of memory.
- On prod's single A6000, more streams come from **more slots and bigger batches in one pod**, not more pods.
- Real capacity growth means **another GPU**.

### 9.3 Adding a node (runbook outline; the full runbook goes in the deployment repo `docs/`, W3)

1. Join the node to k3s. Label it `hope.io/gpu-pool=<pool>` or mark it CPU-only.
2. For a GPU node:
   - The GPU Operator discovers it.
   - Decide its time-slicing in `base/gpu-time-slicing.yaml` (applied by hand).
   - CDI exposes only `all`, so pin devices with `CUDA_VISIBLE_DEVICES`.
3. Fix the single-node assumptions **before** scheduling app pods:
   - **Storage:** every PVC is `local-path` on VM 200. Add an explicit `nodeAffinity` that pins Postgres, MinIO, Redis and Vault to VM 200.
   - **Model cache:** `/mnt/data/models-cache` is node-local. Seed the new node's cache from `hope-models`, or its STT and vLLM pods start with no models.
   - **Registry mirror:** configure containerd's mirror on the new node. Without it, pulls run at about 57 KB/s and Deployments time out.
   - Secrets, Vault injection and `cloudflared` are namespace-scoped. Nothing changes.
4. Add `topologySpreadConstraints` on api and the CPU tiers. GPU pools select by label. Raise KEDA `maxReplicaCount`.
5. Network: the cross-node hop adds about 0.1–0.5 ms on the LAN, which is negligible at 50 audio frames/s. Keep both VMs on the same switch.

### 9.4 Plan additions from this discussion

| Add | Wave |
|---|---|
| Audit every `@Cron` and singleton job. Add a Redis leader lock or prove it idempotent. | W1 |
| Place new sessions on the pod with the most free slots | W1 |
| Count Postgres connections at target replicas; decide on PgBouncer | W3 |
| GPU tier `maxReplicaCount` = free GPU units; never over-pack a card | W3 |
| "Add a node" runbook (labels, stateful affinity, model cache, registry mirror, spread) | W3 |
| Chaos at 2 and 3 pods: pod kill mid-session and mid-job, rolling restart under load | W4 |
| Redis HA once a second node exists | Follow-up ticket |

**Owner decision OD-8 (2026-10-24):** the next node is a **GPU box**. The following are therefore in W3 scope:

- Seeding a per-node model cache from `hope-models`.
- A labelled GPU pool for the new node, with KEDA `maxReplicaCount` per pool.
- Time-slicing configuration for the new card(s).
- The "add a node" runbook, including the GPU Operator and `CUDA_VISIBLE_DEVICES` pinning.

W0 must also be re-run on the new card. Results do not transfer between GPU models (memory `gpu-estate-dev-vs-prod`).

---

## 10. Realtime audio streams during scale-up and scale-down

### 10.1 How a stream flows today (code-verified)

1. The client opens WS `/ws/stt/stream` on a gateway pod. The gateway calls `POST /streaming/sessions` through the
   `hope-stt` Service, and kube-proxy picks a pod at random.
   - That stt pod records `worker_id` in `stt:session:{sid}` (24 h TTL).
   - It joins the per-session consumer group, using its own `worker_id` as the consumer name (`session_manager.py:2047`).
2. Every audio frame carries a gateway-assigned monotonic `seq`. The gateway sends it with `XADD stt:audio:{sid}` (MAXLEN 10000).
   **Only the owning stt pod reads that stream** (XREADGROUP). It XACKs **after** dispatch.
3. Results go `XADD stt:result:{sid}` → the gateway reads them via XREADGROUP BLOCK 500 ms → to the client.
   Finals also go to the resume ring (200) and the segment outbox (HTTP, leased in Redis on failure).
4. Each stt pod refreshes `stt:worker:{worker_id}` with a 30 s TTL (`session_manager.py:7575`).

Audio and results are **durable in Redis Streams** for up to 1 h and 10000 frames, which is about 3 min at 50 Hz. So for a short
gap, no bytes are lost while one side is away. What lives only in memory is the **decoder state**:
the current window, VAD and endpointer state, and partial context.

### 10.2 Scale-up (adding stt or gateway pods)

| Event | Behaviour today | Verdict |
|---|---|---|
| New stt pod starts | Runs `_recover_sessions()` once at startup (`session_manager.py:1606,6994`). After that it only receives **new** sessions, via the Service's random pick. Existing sessions stay on their pods. | ✅ Safe. **No rebalancing**: a hot pod stays hot until its sessions end. Acceptable, because sessions last minutes, but load becomes even only slowly. |
| Random placement | The Service ignores free slots. A full pod answers 503 + `Retry-After`, and the gateway retries. | ⚠ Wasted round trips and uneven batches. **W1: pick the pod with the most free slots** from the per-worker slot counts in Redis. |
| New gateway pod | Gets only new connections. Existing sockets stay. | ✅. After W1 a resume can land anywhere. Today it must land on the same pod (`stt-ws.gateway.ts:460`). |

### 10.3 Planned scale-down / rollout (SIGTERM)

**stt (code-verified, TASK-990):**
1. A `preStop` hook calls `POST /internal/streaming/drain`, which runs `begin_drain()` (`session_manager.py:868`). The pod then
   **rejects new sessions** (`:1780`) and `/health/ready` returns 503.
2. The hook polls until readiness fails, then waits 30 s for the endpoint to be withdrawn. `terminationGracePeriodSeconds: 120`
   (`hope-v2-deployment base/stt.yaml:38,203-260`).
3. In-flight sessions **keep running until they end or the grace period runs out**. `wait_for_drain()` exists (`:881`).
   - **Gap:** a consultation longer than about 90 s of remaining grace is **cut at SIGKILL**.
   - After the kill, its audio sits unacked in the PEL, and its `worker_id` heartbeat expires within 30 s.
   - It is recovered only when **some pod restarts** and runs `_recover_sessions()` (see §10.4).

**gateway:** `preStop: sleep 10`, `terminationGracePeriodSeconds: 60` (`base/api.yaml:56,75`). Sockets are cut at shutdown.
The client reconnects. **Today the resume fails unless it lands on the same pod, which is impossible because that pod is gone.**
So every gateway rollout today makes live sessions call `resume_failed`, and the SDK opens a fresh session.
**W1 fixes this.**

### 10.4 Unplanned loss (pod crash, node loss, OOM)

| Step | Today |
|---|---|
| Unacked audio | Remains in the stt pod's PEL inside the Redis Stream. Not lost (within MAXLEN/TTL). |
| Owner detection | `stt:worker:{id}` expires after ≤ 30 s. |
| Takeover | **Only at pod startup.** `_recover_sessions()` scans `stt:session:*`. For each ACTIVE session whose owner's heartbeat is gone, it sets `worker_id = self`, takes a capacity slot, rebuilds the preprocessor and engine, then `XAUTOCLAIM(min_idle 0, force)` replays the PEL (`session_manager.py:7050-7075`, `session.py:268`). |
| Duplicate audio | A redelivered frame with `seq ≤ last_seq` is ignored for billing and buffering (`session.py:255-285`). ✅ |
| Gateway side | Result reader handoff via XAUTOCLAIM (`streamingAudioBridge.service.ts:49-77`). |

**Gaps found (2026-10-24), to be fixed in W1. Each one needs a failing test first.**

| Gap | Failure scenario | Fix |
|---|---|---|
| G-1 **No periodic orphan sweep** | Pod A dies, and pods B and C are already running. Nobody adopts A's sessions until some pod restarts. If k8s restarts A, it gets a **new** `worker_id` (uuid+pid, `:605`). | Run a periodic orphan sweep (every 10–15 s) on every live pod, with an atomic claim. |
| G-2 **Restart inside the heartbeat TTL** | A crash-loops and restarts within 30 s. Its recovery sees the **old** `worker_id` heartbeat still alive, skips its own sessions (`:7058-7063`), and they are orphaned (see G-1). | Use a stable worker identity per pod (pod name), or delete your own previous heartbeat at boot, or rely on the G-1 sweep. |
| G-3 **Non-atomic claim** | Two pods start together. Both read the same session as orphaned and both set `worker_id`, giving two decoders on one stream. | Atomic claim: Lua `if owner_dead then HSET worker_id` / `SET stt:session:{sid}:owner NX PX`. Losers back off. |
| G-4 **Long sessions cut at scale-down** | A consultation longer than the ~90 s grace window is cut at SIGKILL, then hits G-1. | On drain: **hand off** active sessions explicitly. Mark them `HANDOFF`, publish on `stt:control`, and let a live pod claim them at the next utterance boundary. The finalized prefix is already published, so only the open window is re-decoded. Keep the grace period for the handoff, not for waiting out the consultation. |
| G-5 **Gateway resume tied to a pod** | Every api rollout breaks live sessions (§10.3). | Redis-backed session store (W1 item 1). |
| G-6 **Redis memory under backlog** | When a decoder is away, audio piles up. At 100 sessions × 10000 frames × 640 B (20 ms PCM16 at 16 kHz) that is about 640 MB, **above the 512 MB `noeviction` cap**, so every XADD fails for every tenant. | Tie MAXLEN to Redis capacity, or cap it per session by time (`MINID` trim, e.g. 60 s). Raise `maxmemory`. Alert at 70 %. Size it in W0. |

The frame size and Redis figures are our arithmetic and must be measured in W0. The
G-1 to G-3 behaviour is read from code, not reproduced, so W1's first tests must reproduce each one.

### 10.5 Target behaviour after W1

```
scale-up:   new pod → registers slots in Redis → admission sends NEW sessions to the emptiest pod
scale-down: preStop drain → stop accepting → hand off live sessions at the next utterance boundary
            → peer claims atomically → XAUTOCLAIM pending audio → continue (no client-visible break)
crash:      heartbeat expires (≤30 s) → periodic orphan sweep on peers → atomic claim → replay PEL
            → seq dedupe → client sees a short partial pause, finals intact
gateway:    any pod resumes from Redis session store; rollout = reconnect+resume, not new session
```

Best practice behind this design *(general; see §4.3 and §4.5)*:
- Session state is externalised and ownership is leased (TTL plus atomic compare-and-set).
- Takeover is driven by the lease, not by pod startup.
- Handoff happens on a natural boundary (an utterance end).
- The durable log, Redis Streams, is the source of replay.
- Delivery is at-least-once with idempotent consumers, deduplicated by `seq`.
- Replay windows are bounded and sized against broker memory.

---

## 11. Implementation summary

W0 results: pending. Nothing is implemented yet.

### W0.3 first sweep: whisper.cpp on dev (2026-11-04, #89)

Owner approved running against the cluster. Build `dev-915e4970`, agent `realtime-transcription` (`arcaai-whisper-large-ml-en-gguf`, already loaded, no model load), 180 s per session, 250 ms stagger, through the tunnel, `pnpm load:stt-concurrency` (1 stream ran 30 s).

| Streams asked | Started | Lost | EOU→final p50 / p95 s | End of audio→last final p50 / p95 s |
|---|---|---|---|---|
| 1 | 1 | 0 | 0.3 / 0.7 | 0.3 / 0.3 |
| 8 | 8 | 0 | 3.1 / 10.4 | 4.6 / 7.2 |
| 12 | 12 | 0 | 28.0 / 80.1 | 23.0 / 41.7 |
| 16 | 16 | 0 | 77.3 / 128.0 | 65.0 / 90.1 |
| 32 | 20 (12 refused 503 `STT streaming at capacity`) | 3 | 94.3 / 140.6 | 87.5 / 115.0 |

Across the sweep (peak 19 active on `stt_streaming_sessions_active`): Redis average command time flat at about 12 µs, XADD 11.2 µs since start, memory peak 90 MB of 512 MB, gateway event-loop p99 at most 22 ms.

- **#89's premise is not supported up to 19 active streams.** The shared Redis writer shows no contention; delay follows decode throughput, with `Ring buffer overflow` and `stt.stream.tail_wait_timeout` in STT logs. No connection pool is warranted by this data.
- **Not measured:** 32 concurrent streams at the writer, because the capacity guard refuses above about 20.
- **Knee:** between 8 and 12 for this engine on this GPU. The capacity guard admits well above the knee, so sessions are accepted that cannot stay realtime. A limit at 70–80 % of the knee (W0.4) would be about 6–8; needs an owner decision.
- **Not explained:** the 3 lost sessions at N=32 were closed by the gateway as half-open (`Terminating a WS socket that stopped answering keepalive pings`, client saw 1006). Their STT cleanup then timed out at 30 s (`Session removal failed — parked for retry`), and one `stt:session:*` key stayed with its 24 h TTL.
- **Not run:** faster-whisper and vLLM (need owner model approval, OD-6); the prod-shape A6000.

## Change History

- 2026-10-24: Research and assessment. Four parallel agents on Sonnet (2 code scouts, 2 web researchers); synthesis on Opus.
- 2026-10-24: Owner accepted OD-1 to OD-7, with OD-2 deferred to W0. Full findings, best practices, references and the W0–W4 plan written.
- 2026-10-24: Added §9 (horizontal scaling and node expansion) and §10 (realtime audio during scale-up and scale-down: code-verified flow, drain behaviour, gaps G-1 to G-6, target design). Folded the new W1, W3 and W4 items in.
- 2026-10-24: OD-8: the next node is a GPU box. Model cache, GPU pool and runbook work are in W3, and W0 is re-run on the new card.

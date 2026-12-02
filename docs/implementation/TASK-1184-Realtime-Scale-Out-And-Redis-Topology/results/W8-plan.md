# W8 plan: STT multi-replica safety, inference-tier scaling, teardown duplicate finals

## Summary
- **Status:** APPROVED (OD-W7-24, 2026-11-21) with the open questions decided (OD-W7-24a..g, §7). Lanes A, B and D run in parallel; C after lab acceptance.
- **Why:** #61 is confirmed in the lab. STT ×3 left 59/100 sessions late because placement was uneven, the hot pod's heartbeat lapsed, and peers took over its sessions while the creator kept consuming, unfenced. #53 is proven: duplicate finals at teardown.
- **What:**
  - A: the creating pod holds a fenced lease, and the heartbeat renews it first;
  - B: the gateway routes per-session calls to the owner and places sessions by power-of-two-choices;
  - D: the vLLM ASR client retries transport errors, and readiness waits for warmed pins;
  - the duplicate-finals fix (H1 gateway or H2 STT, decided by a log discriminator).
- **Next:** owner approval of lanes and open questions, then lanes A/B/D in parallel worktrees, then gate ③, merge (owner's word), one lab image, and lab acceptance.

Verified against code by the orchestrator (2026-11-21):
- `_heartbeat_loop` awaits sweeps before the worker-key EXPIRE (`apps/stt/src/stt/streaming/session_manager.py:8113`);
- periodic XAUTOCLAIM with 30 s min-idle (`redis_streams.py:58`);
- the gateway identity map is bounded at 200 (`stt-ws.gateway.ts:2483`);
- vLLM `/health/ready` answers READY with no engine loaded (`apps/vllm/.../health.py`);
- `httpx.RequestError` is not retried (`apps/stt/src/stt/streaming/vllm_asr.py:393`).

## 1. Design

### (a) Fenced creator lease, lane A
- **Key:** the existing `stt:wo:{sid}:lease` = `"<wid>|<epoch>"` (`worker_lease.py`).
- **Claim:** `create_session` claims it before its first persist (`session_manager.py:~2088`), so every session is held, not only the ones a sweep took. A live foreign lease gets **409 `STT_SESSION_OWNED` `{ownerWorkerId}`** (only on a retried create).
- **Renew:** at the start of every heartbeat tick, as one pipeline of single-slot renews.
- **Local validity:** `deadline = renew_sent + ttl − interval`. Past the deadline the consumer does not dispatch (the XREADGROUP BLOCK is clamped, plus a GET check). Undispatched frames stay pending for the new owner's first XAUTOCLAIM (min-idle 0), so they are taken in order.
- **On loss** (`_on_lease_lost`): stop ingest without acking undispatched frames, stop control, cancel inference; remove locally with no persist, finalize, upload or summary. Emits `stt.stream.session_fenced`.
- **Fencing token checked in Lua** (same slot) on: result XADD, session-hash HSET, and a finalize claim (FINALIZING only while the lease is ours), which gates upload, outbox and stash. W5B-legacy sessions stay unfenced.
- **Remove the periodic XAUTOCLAIM;** keep the first pass. Persist `last_control_id`, so recovery doesn't replay control from `0-0`.

### (b) Heartbeat, lane A
- `_heartbeat_loop` keeps only: the worker HSET (+ `addr`) and EXPIRE pipeline, lease renewals, and the admission beat, each time-boxed at interval/2.
- A new `_maintenance_loop` runs the capacity reconcile, teardown sweep and orphan sweep (governed `stt.streaming.orphanSweepIntervalS`).
- `_recover_sessions` checks liveness and lease **before** parsing specs, and claims orphans only while below fair share.
- Metric `stt_heartbeat_overrun_seconds`.

### (c) Owner routing, lane B: the gateway reads the owner from Redis and calls the pod IP
- STT's admission beat writes `{stt:admission}:addrs` (wid → `http://<POD_IP>:8861`).
- **Resolve order:**
  1. the lease → `addrs` + alive check;
  2. no lease: the session hash `worker_id`, if alive;
  3. otherwise the ClusterIP Service.
- Requests carry `X-Hope-Owner-Routed: 1`. A non-owner answers **421 `STT_SESSION_NOT_OWNED`**, and the gateway re-resolves once. Unmarked requests get today's answers.
- **Rejected:** a headless Service (no stable per-pod DNS for a Deployment); 307 (needs a pod IP anyway, and axios `maxRedirects: 0`); STT forwarding (an extra hop on a saturated loop).
- **Deployment (lane C):** a `POD_IP` downward-API env (a bootstrap transport address). No Service change.

### (d) Placement, lane B: power-of-two-choices at the gateway
- Read the alive workers, capacity, `addrs` and owners. Pick 2 at random, non-draining, and choose the lower load/capacity.
- Worker-scope 429 → the other pick; draining 503 → pick again; no addresses → the Service.
- The per-pod cap `stt.streaming.maxConcurrent` stays below the 1-core knee (E-2: ~120–150 per gateway pod; set per pool).
- Kill switches (governed): `sttStreaming.placementMode` (`service|p2c`) and `sttStreaming.ownerRouting`.

### Knobs
All governed `global-kv` (`CONTROL_PLANE_KEYS`, `stt-runtime.descriptors.ts`, `stt-gateway.descriptors.ts`). The lease TTL and renew reuse `workerHeartbeatTtlS` / `workerHeartbeatS`, with validation TTL ≥ 3 × interval. The claim constants are deleted.

## 2. Contract and rolling deploy
- **Unchanged:** the lease format and the W5b keys.
- **New:** `{stt:admission}:addrs`, the worker `addr`, `last_control_id`, the header, and the 421/409 bodies. The TS↔Py fixture `tests/contracts/redis-wire-keys.fixture.json` gains `sttWorkerOwnership` and `sttAdmission`.
- **Mixed fleet:** old STT pods publish no address, so their sessions go through the Service. Old `_CLAIM` respects a live lease. Old gateways send no header, so they get legacy answers.
- **Order:** deploy STT first, then the api. Every new key has a TTL, so rollback is safe.

## 3. Lanes (disjoint files) and merge order

| Lane | Owns | Tier |
|---|---|---|
| **A** `apps/stt` | `streaming/{session_manager,worker_lease,redis_streams,fleet_admission,admission,_runtime}.py`, `streaming/api/routes.py`, `core/config/settings.py`, `core/control_plane.py`, `stt-runtime.descriptors.ts` (every W8 STT key, lane D's included), the wire fixture, `apps/stt/tests/**` | opus |
| **B** gateway | `streamingSession.service.ts`, `streamingSession.service.module.ts`, new `stt-owner-router.ts` + tests, `stt-gateway.descriptors.ts`, `tests/contracts/redis-wire-keys.contract.test.ts`, and `stt-ws.gateway.ts` (the H1 dedup fix, if H1 is confirmed) | opus |
| **D** inference clients | `apps/stt/src/stt/streaming/vllm_asr.py`, `openai_compatible_asr.py`, `apps/stt/src/stt/models/vllm_loader.py`, `apps/vllm/.../api/endpoints/health.py`, `apps/vllm/.../main.py` | sonnet/opus |
| **C** deployment repo | `base/stt.yaml` (`POD_IP`; replicas/HPA > 1 only after acceptance), lab overlay, docs | after the images exist |

- **Frozen contract C-W8-1..5:**
  1. lease semantics;
  2. the `addrs` / `owners` layout;
  3. the header and the 421/409 bodies;
  4. the worker `addr`;
  5. knob names.
- **Merge order:** A's contract commit, then the rest of A, then B, then D; C after the images; then the lab.

## 4. Test list (RED first, lowest layer)
1. The creator holds the lease before its consumer starts; a duplicate create gets 409.
2. A lease overwritten → the next renew stops the consumer, with no XACK, result XADD, finalize, upload or summary.
3. Lua with a stale epoch refuses the result XADD and the hash HSET (integration, Redis :6380).
4. Past validity, a fetched batch is not dispatched, and BLOCK is clamped.
5. A 60 s sweep hang (fake clock): the worker-key TTL stays > 0 and leases are renewed.
6. No XAUTOCLAIM after the first pass.
7. The control cursor is resumed after recovery.
8. STT answers 421 only when the header is present.
9. Gateway: DELETE/GET/switch go to the owner; 421 → re-resolve once; fallbacks; switch off → Service.
10. P2C with a seeded RNG; 429 → the other pick; no addresses → Service.
11. TS↔Py fixture parity.
12. Two managers on real Redis, one stalled: exactly one active consumer, and contiguous seqs on the new owner.
13. **D:**
    - a transport error retries to a second attempt;
    - the in-flight cap divides by live STT workers;
    - vLLM readiness is 503 while pinned engines warm (unpinned pools stay lazy).
14. **Duplicate finals:**
    - (H1) an entry redelivered after 300 newer results keeps the same seq (dedup keyed on the Redis entry id, bounded by retention);
    - (H2) teardown with pending follow-ups publishes no segment overlapping a finalized span;
    - in both cases, an STT guard: no `segment` final after the tail flush whose start is before the last final's end.

**Lab acceptance:**
- **STT:** E-2 at N=100, ×3 p50 ≤ 1.5× the ×1 p50; 0 lost; never more than 1 active consumer (`XINFO CONSUMERS` every 3 s); per-pod sessions within ±20 %; 0 `session_claimed` without a kill. Then kill one STT pod: 0 acked frames lost.
- **vLLM ASR (E-1/E-18):** per-pod requests within ±20 %; kill one replica → 0 failed finals beyond retries, recovery ≤ 10 s.
- **Duplicate finals:** the #53 re-check, 140 × 300 s → 0 duplicates.

## 5. Test-impact map
- **STT:**
  - `test_task1184_worker_ownership.py`
  - `test_task1184_drain_handoff.py`
  - `_recover_sessions` users: `test_session_manager_model_wiring`, `test_task1006_resolved_spec_only`, `test_recovery_switch_controller_task1171`, `test_task980_retired_backend_recovery`, `test_task891_language_declaration`, `test_task1004_session_receipt`, `test_task1184_stt_key_layout`, `test_task1013_session_finished_metric`, `test_stream_hygiene`
  - `ControlListener` / `ResultPublisher` users: `test_streaming.py`, `test_streaming_integration.py`, `test_redis_streams_trace_task636.py`, `test_streaming_inference.py`, `test_session_manager_auto_switch_task614.py`
  - `test_create_capacity_429_task1184.py`, `test_task799_descriptor_parity.py`, `test_task1184_redis_wire_keys_parity.py`, `test_session_manager_drain_task726.py`, `test_streaming_api_drain_task726.py`
- **Gateway:**
  - `streamingSession.{service,timeout.task944,capacity.task1184,double-delete.task1092-x7,teardown-gone.bug042,teardown-summary.task985,not-started.task1126}.test.ts`
  - `redis-wire-keys.contract.test.ts`, `stt-ws.resume-any-pod.redis.test.ts`

## 6. LM Studio and vLLM text generation (OD-W7-23)
- **LM Studio cannot safely run more than one replica today**, and no GPU node has free units for a second one:
  - `replicas: 1`, `maxSurge: 0`, 4 time-sliced units across both cards;
  - granite is loaded just-in-time per pod;
  - the residency agent is per pod but addressed through the Service;
  - apps/text pins keep-alive connections (`pool.py`) and does not retry transport errors.
- **Prerequisites for a second replica** (a follow-up ticket, not W8):
  - per-pod residency fan-out;
  - readiness on a "startup preload done" marker (avoids the TASK-1055 deadlock);
  - per-request or short keep-alive connections for this upstream;
  - transport-error retry.
- **vLLM text generation:** not ready (`base/vllm.yaml` replicas 0, upstream v0.11.0 image), so excluded.

## 7. Owner decisions (2026-11-21, replacing the open questions)
| # | Decision | Effect on the lanes |
|---|---|---|
| a | Lease TTL **15 s**, renew 5 s | A: governed defaults `workerHeartbeatTtlS` 15 / `workerHeartbeatS` 5; validation TTL ≥ 3 × interval |
| b | **Gateway epoch check in W8** | A sends `X-Hope-Session-Epoch` on segment/transcript writes to the gateway. B checks it against `stt:wo:{sid}:lease` and answers 409 `STT_EPOCH_STALE` when it is older (contract C-W8-6) |
| c | **Teardown stash in Redis in W8** | A: `stt:{sid}:teardown` with today's TTL; the GET reads Redis on any pod |
| d | Pod-IP calls: **check, then decide** | C checks NetworkPolicy in every overlay and adds allow rules where needed. B falls back to the Service when a direct call fails |
| e | **Never take over legacy-layout sessions** | A: the recovery sweep skips pre-W5b-layout sessions |
| f | Per-pod cap **per pool from measurements** | C/config: governed values per pool before replicas go above 1 |
| g | LM Studio multi-replica: **separate follow-up ticket** | guide plus a hub item; not a W8 lane |

## 8. Frozen contract for the parallel lanes (C-W8-1..6)
1. **Lease:** `stt:wo:{<sid>}:lease` = `"<wid>|<epoch>"`, PX = worker TTL; `stt:wo:{<sid>}:epoch` is monotonic. The creator claims at create; only the holder writes results, the session hash or the finalize claim.
2. **Admission keys,** existing under `{stt:admission}`:
   - `:leases` ZSET sid → expiry;
   - `:owners` HASH sid → `"wid|tenant"`;
   - `:workers` ZSET wid → heartbeat expiry;
   - `:capacity` HASH wid → max streams;
   - **new** `:addrs` HASH wid → `http://<POD_IP>:8861`, written by the admission beat, removed when draining.

   Load for placement = count of `owners` values per wid.
3. **Owner-routed calls:**
   - request header `X-Hope-Owner-Routed: 1`;
   - a non-owner answers **421** `{ "code": "STT_SESSION_NOT_OWNED", "ownerWorkerId": "<wid>|null" }`;
   - a duplicate create answers **409** `{ "code": "STT_SESSION_OWNED", "ownerWorkerId": "<wid>" }`;
   - unmarked requests get the legacy answers.
4. **Worker hash** `stt:worker:<wid>` gains field `addr`, the same URL as `:addrs`.
5. **Knob names:**
   - STT: `stt.streaming.workerHeartbeatTtlS`, `stt.streaming.workerHeartbeatS`, `stt.streaming.orphanSweepIntervalS`;
   - gateway: `sttStreaming.placementMode` (`service|p2c`, default `p2c`), `sttStreaming.ownerRouting` (boolean, default on).
6. **Epoch on gateway writes:** STT sends `X-Hope-Session-Epoch: <int>` on every segment or transcript write it makes to the gateway. The gateway refuses an epoch lower than the current lease's with 409 `{ "code": "STT_EPOCH_STALE" }`. A missing header is accepted, for old STT pods during the rolling deploy.

## Scripts and how to reproduce
- The plan's lab acceptance is run by hope-v2-deployment: `deployment/k8s/overlays/lab-multinode/w7/w8/README.md`.
- Entry script (pve-node1): `systemd-run --unit w8acc /root/w8-acc.sh [A1 A3 K3 R3]`.
- Results and raw data: `W8-acceptance.md` and `W8-raw/`.

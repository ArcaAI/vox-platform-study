# TASK-1172: STT worker — make the service-release registration actually run

| Field | Value |
|---|---|
| Status | Completed — closed by the owner 2026-11-10. Merged into `dev-2.3`; not pushed. |
| Type | bugfix |
| Tier | Standard |
| Base branch | `dev-2.3` |
| Parent | TASK-1170 (F-3) |
| Ticket number | Confirmed by the owner 2026-11-10 |

## Summary

The STT Dramatiq worker starts its service-release registration only in `main()` (`apps/stt/src/stt/worker.py`). The image and the dev launcher run `python -m dramatiq stt.worker`, so the registration never runs and the worker never appears in the service-release registry.
Goal: start it from the boot path that does run (`WorkerHeartbeatMiddleware.after_worker_boot`).
Status: planned (Phases 1–3 below, one gate). Next step: owner approval, then one `hope-lane` (sonnet).

## Owner Decisions

| # | Decision |
|---|---|
| OD-1 | (2026-11-10) OQ-1 and OQ-2 taken as recommended: one registration per worker process, from a new middleware next to the heartbeat middleware. |

### Approval record

| Gate | Date | Approver | Note |
|---|---|---|---|
| Phase 1–3 plan | 2026-11-10 | Tap Huynh (owner), in chat | Approve as planned. |

## Requirement Analysis

Source: hub item `stt-worker-service-registration`. Classification: bugfix, Standard (no risk flag: no schema, route, contract or config tier; the registry contract `POST /internal/service-releases` is unchanged).

### Acceptance criteria
1. Given a Dramatiq worker process boots through `python -m dramatiq stt.worker` (image and `scripts/dev-service.sh stt-worker`), When `after_worker_boot` fires, Then service-release registration starts in that process with `service="stt-worker"`.
2. Given `--processes N` forks N children, When each boots, Then each starts exactly one registration (one task per process, never two in one process even if `after_worker_boot` is invoked twice).
3. Given the registration thread is running, When `before_worker_shutdown` fires, Then the heartbeat task is cancelled, the HTTP client closed and the background loop stopped within a bounded time, and a stop failure never raises.
4. Given the gateway is down, slow or the start raises, When the worker boots, Then boot and the liveness/Redis heartbeat are unaffected (best-effort, warning logged).
5. Given `main()` is still used (direct `python -m stt.worker`), When it runs, Then registration is not started twice (main no longer starts it itself; the middleware does, since `worker.start()` fires `after_worker_boot`).
6. No new env var or settings field; `DEPLOYMENT_ENVIRONMENT`/`NODE_ENV` read exactly as before.

### Out of scope
- Changing `hope_env.service_registration`, the registry contract, or the heartbeat interval (300 s).
- The `--threads` / `resolve_worker_concurrency` divergence noted in the Dockerfile (separate defect).
- TASK-1171 files (`stt/transcription/**`, `stt/streaming/**`).

### Assumptions
- `WorkerHeartbeatMiddleware.after_worker_boot` runs once per forked worker process, after fork (TASK-990/1170 already rely on that, for the PID-keyed file and Redis key).
- `instanceId` is `HOSTNAME` (pod name) in k8s, so N processes in one pod upsert the SAME instance row (idempotent upsert keyed `(serviceName, environment, instanceId)`).

### Open questions (recommended answer first)
- OQ-1 One registration per process or per host? Recommend per process: simplest, matches the heartbeat middleware; the upsert key collapses same-pod processes into one instance row, so no duplicates. Per-host would need cross-process coordination for no benefit.
- OQ-2 Should registration live in `WorkerHeartbeatMiddleware` or a new sibling middleware? Recommend a new small `ServiceReleaseRegistrationMiddleware` class in the same file, added with `broker.add_middleware` next to the heartbeat: keeps TASK-990/1170 tests and heartbeat semantics untouched, and failures are isolated.

## Current State Evaluation

| Fact | Where |
|---|---|
| Registration helpers `_worker_build_info`, `_start_service_release_registration` (background event-loop thread + `httpx.AsyncClient`), `_stop_service_release_registration` | `apps/stt/src/stt/worker.py:434-509` |
| Only caller of start: `main()` line ~534; only caller of stop: `main()` line ~600 | `apps/stt/src/stt/worker.py` |
| Image runs `python -m dramatiq stt.worker --processes 1 --threads 4`, never `main()` | `apps/stt/docker/Dockerfile` (CMD, last line of worker stage); `scripts/dev-service.sh:289` |
| Heartbeat middleware is installed at import and starts in `after_worker_boot` / stops in `before_worker_shutdown`; TASK-1170 added the Redis heartbeat there | `apps/stt/src/stt/worker.py:292-347` |
| Registration client (swallows all errors, 300 s heartbeat) | `packages/py-env/src/hope_env/service_registration.py` (`start_registration`, `stop_registration`) |
| The STT API does the same in its lifespan | `apps/stt/src/stt/main.py:304-317` |

## Implementation Plan

Layer: Python only, `apps/stt`. File order: test first (RED), then worker.

1. Add `ServiceReleaseRegistrationMiddleware(dramatiq.Middleware)` in `worker.py`: `after_worker_boot` calls `_start_service_release_registration()` once (guard on `self._box is not None`), `before_worker_shutdown` calls `_stop_service_release_registration(box)` and clears it; both wrapped in try/except with a warning.
2. `broker.add_middleware(ServiceReleaseRegistrationMiddleware())` beside the heartbeat middleware.
3. Remove the two calls and the `service_release_box` variable from `main()` (surgical; helpers stay).
4. Fix the stale docstring/comment in `_start_service_release_registration` ("main is synchronous") to say it runs from the boot hook.
5. Tests (see below).

### Test list (one per AC, lowest layer, pytest)
- AC1: boot a real `StubBroker` + `dramatiq.Worker` with the middleware, monkeypatching `start_registration` to a recorder; assert one call with `build_info.service == "stt-worker"`. Include a module-level assertion that `ServiceReleaseRegistrationMiddleware` is in `stt.worker.broker.middleware` (mirrors the existing import-time pin).
- AC2: call `after_worker_boot` twice on one instance, assert one start.
- AC3: boot then `before_worker_shutdown`, assert `stop_registration` awaited, client closed, loop stopped; and stop with a raising `stop_registration` does not raise.
- AC4: `start_registration` raising and gateway unreachable: boot returns, heartbeat middleware still writes its file.
- AC5: `main` source/behaviour no longer references `_start_service_release_registration` (assert via monkeypatched helper not called when `main` is driven with stubbed Worker, or an inspect pin).
- AC6: no new `Field`/env in `WorkerHeartbeatSettings` (existing settings test covers; no new test).
New file: `apps/stt/tests/unit/test_worker_service_registration_task1172.py`.

### Test-impact map
| Existing test | Impact |
|---|---|
| `apps/stt/tests/test_worker_heartbeat_task990.py` (lines ~245-395: middleware presence, boot/shutdown, real `Worker` boot) | Unchanged; run to prove heartbeat unaffected. A real-Worker test must not hit the network: new middleware is added only to `stt.worker.broker`, not to the test `StubBroker`. |
| `apps/stt/tests/unit/test_batch_worker_heartbeat_task1170.py` | Unchanged; run. |
| `apps/stt/tests/test_worker_metrics_task636.py`, `test_worker_service_name_task636.py` | Unchanged; run (import `stt.worker`). |
| Any test driving `stt.worker.main()` | Grep `main(` / `_start_service_release_registration` in `apps/stt/tests` found none; confirm at implementation. |

### Files to edit
- `apps/stt/src/stt/worker.py`
- `apps/stt/tests/unit/test_worker_service_registration_task1172.py` (new)
- `docs/implementation/TASK-1172-STT-Worker-Service-Registration/README.md` (this file)
No Dockerfile, dev-service.sh, py-env or settings change. No overlap with TASK-1171 paths.

### Gates (stage ② only by the lane; ③ by the orchestrator)
- ①/②: `pytest apps/stt/tests/unit/test_worker_service_registration_task1172.py`, then the four modules above; `ruff`/`mypy` of `apps/stt` via the service's lint/typecheck scripts. Python provenance guard must pass from the worktree.
- ③: affected `pnpm stt:test` once after merge with TASK-1171. No risk-flag gate.
- Live check (owner, after deploy): the worker appears in the service-release registry.

## Implementation Summary

Merged into `dev-2.3` as `414548c88` (lane commit d33699e15).

### Gate ③ evidence (once, after TASK-1171 … TASK-1175 all merged into `dev-2.3`)

- `pnpm turbo run build lint typecheck test --filter='...[578a19e64]' --filter='!@arcaai/ui' --concurrency=2 --continue`: 26/27.
  - The one failure was `@arcaai/api#typecheck`, in the TASK-1171 B-TS agent-controller test that lane could not run: an untyped mock. Fixed in `ae9c613c6`. Re-check: `pnpm --filter @arcaai/api typecheck` exits 0, and the test passes 2/2.
- `pnpm stt:test`: 4918 passed, 55 skipped.
- No API route or DTO changed, so no artifacts to regenerate and no e2e (TASK-1171 plan §stage ③).
- Live check on a reduced `stack:dev` (api, stt, stt-worker, nlp, guardrail, admin; no LM Studio model loaded):
  - TASK-1173: HOPE services show version `null` for the local fallback, "Reached through" reads `HOPE vLLM`, and the STT worker is DEGRADED by the STT rule.
  - TASK-1175: platform admin with Global as working tenant, `GET admin/ai-models/opt-outs` → 200 `[]` (was 400).
- Cleanup: dev DB re-seeded, stack and dev infra stopped.
- Rule slips noted:
  - The TASK-1173 lane ran the existing task1168 and task1170 HOPE services tests besides its own (all passed).
  - The TASK-1171 B-PY and S lanes ran only their own files.


## Change History

| Date | Change |
|---|---|
| 2026-11-10 | Closed by the owner (Tap Huynh). |
| 2026-11-10 | Merged, gated once, live check; databases reset. Status Review. |
| 2026-11-10 | Plan approved by the owner; lanes started. |
| 2026-11-10 | Ticket opened, number confirmed by the owner. |
| 2026-11-10 | Phases 1–3 plan written; awaiting owner approval. |

# TASK-1126 — STT streaming: retry until started, typed "unavailable" error, and a readiness decision

| Field | Value |
|---|---|
| Status | Review |
| Type | bugfix |
| Tier | Major. Risk flags: public API / contract (503 error shape through the gateway to SDK and ALaaS), availability of a platform-wide path (all tenants) |
| Priority | P1. One restart fixed the live outage, but any Redis blip at pod start can silently kill every live session again |
| Repos | hope-v2 dev-2.3 (apps/stt, apps/api, packages/applications). hope-v2-deployment main only if the owner picks an alert rule (OD-2); no manifest change is needed for any readiness option |
| Source | TASK-1118 findings F-22 (open part), F-22 (resolved row) |
| Related | TASK-1098 (overlaps: gateway session-create refusal on capacity, its OD-5 wants 429 + Retry-After; extends none), BUG-066 (client reconnect only; no overlap), BUG-042 and TASK-999 commit 975be5f75 (streaming job rows; no overlap), TASK-990 commit 4e75c2d13 (four-route health contract; this ticket must keep it), TASK-1136 (ALaaS shows the gateway error text; consumes the new code) |
| Depends on | None |

## Summary
`hope-stt` starts its streaming module once, in the app start-up. If Redis is unreachable at that moment, streaming stays off for the life of the pod, the pod later reports ready, and every live session is refused with a message that says "at capacity". We will (1) retry the start until it works, (2) return a distinct, typed 503 for "not started" and show a true message at the gateway, and (3) decide, with the owner, how readiness should treat the not-started state. Recommendation: fail readiness only until the first successful start (option C below).
Next step: owner decision OD-1, then implement.

## Findings covered
| ID | Severity | Finding (full text) | Evidence |
|---|---|---|---|
| F-22 | **High (availability, all tenants)** | STT realtime streaming after the Redis outage. `hope-stt` (pod started during the 2026-11-01 Redis outage, not redeployed by the promotion) reports `/api/v1/health` "healthy" and ready 200 while its own check says `streaming: degraded — "Streaming module not started (batch-only mode)"`; it never retried after Redis recovered. Every live session fails: gateway `POST /audio/transcription-jobs/stream/session` → 503 "STT streaming service at capacity" (detail "Streaming module not initialized") — the error text says capacity, the cause is an un-started module. Readiness does not gate on streaming, so k8s never restarts it | Loki `{app="hope-api"} \|= "at capacity"` 20:44 UTC; STT /api/v1/health |
| F-22 (resolved 2026-11-02) | — | STT streaming. With approval, `hope-stt` was rollout-restarted (restartedAt annotation, 01:08 UTC); the new pod reports `streaming: healthy`, and all 9 ALaaS live encounters below streamed. The readiness gap stays open: readiness should fail while streaming is degraded | STT /api/v1/health on pod hope-stt-7b94ddbf67-mh7q2 |

Evidence I could open: `TASK-1118…/results/_alaas-GEN-S1.log` lines 4-5 show the ALaaS error frame `HOPE_STT_FAILED` with text "STT streaming service at capacity" at 20:44:03. Loki and the pod health output are NOT on disk, so the "detail" string and the pod state are unverified here. They agree with the code (below).

## Requirement Analysis
Acceptance criteria. Each becomes a test.
- **AC-1 (recovery)** Given Redis is unreachable when `hope-stt` starts and becomes reachable later, when the retry interval has passed, then the streaming module starts with no pod restart and `POST /internal/streaming/sessions` accepts a session.
- **AC-2 (no double start)** Given the retry task and the lifespan both call start, when they run at once, then exactly one `SessionManager` exists.
- **AC-3 (typed error)** Given the module is not started, when a session create arrives, then STT answers 503 with `Retry-After` and a stable machine-readable type (proposed `streaming-module-unavailable`) that differs from the capacity answer ("At capacity", `routes.py:233`) and the drain answer ("Draining", `routes.py:192-196`).
- **AC-4 (gateway text)** Given STT answers "not started", when a client calls `POST /audio/transcription-jobs/stream/session`, then the reply is 503 with a code and message that do not say "capacity", and carries `Retry-After`. Given STT answers "At capacity", the capacity text is unchanged.
- **AC-5 (readiness, per OD-1)** Under option C: given the module has never started and Redis is healthy, `/api/v1/health/ready` is 503 with status `starting`; once started it is 200 and a later Redis blip does not use the streaming state. `/health` stays always 200.
- **AC-6 (visible)** While not started, `/health` `checks.streaming.message` names the last error type and the attempt count, a gauge `stt_streaming_module_up` reads 0, and each attempt logs the event `stt.streaming.init_retry` (dotted snake_case, rule 06).
- **AC-7 (shutdown)** On lifespan shutdown the retry task is cancelled and no task leaks.
- **Out of scope**: mid-life Redis loss on a running `SessionManager` (not shown by F-22; the Redis client has `health_check_interval=30`, `_runtime.py:105`; mark as unverified), client reconnect (BUG-066), capacity refusal policy (TASK-1098), ALaaS wording (TASK-1136), `dev-2.2`.
- **Assumptions**: `hope-stt` is 1 replica (`hope-v2-deployment/deployment/k8s/base/stt.yaml:16`; no replica patch found in `overlays/dev`, `prod`). Batch transcription does not use the `hope-stt` Service (the gateway enqueues to Redis; worker is `base/stt-worker.yaml`), per `TASK-1098` README line 111; not re-verified.
- **Open questions**
  - **OD-1 (owner): readiness policy.** Options below. Recommended: C. If the owner picks A, a rollout can still replace a good pod by one with streaming off; if B, a streaming-only fault also removes the residency agent and voice-profile routes from the Service.
  - **OD-2 (owner): alert.** Add a deployment-repo alert on `stt_streaming_module_up == 0` for more than N minutes? Recommended yes; the alert rule file is not located yet (see `hope-v2-deployment/docs/observability-alerting.md`, unverified).
  - OD-3: retry interval, backoff cap and attempt log cadence are settings, so they go through the control-plane settings registry (rule 09 §Configuration Tiers), with an in-code safety floor like `apps/text/src/text/core/runtime_defaults.py` and not a pydantic default. Recommended: follow that precedent.

## Current State Evaluation
Observed in code (all opened this run):
- Start-up calls `initialize_streaming()` once (`apps/stt/src/stt/main.py:234`). It creates a Redis client and pings; on any failure it logs "streaming disabled", sets the client to `None` and **returns normally** (`apps/stt/src/stt/streaming/_runtime.py:113-119`). Nothing calls it again. The singleton stays `None` (`_runtime.py:25,30-32`).
- `/health` reports `streaming: degraded "Streaming module not started (batch-only mode)"` (`apps/stt/src/stt/health/api/routes.py:331-335`), and the overall status ignores it (`routes.py:121-122`; pinned by `apps/stt/tests/unit/test_health_api.py:127-131`).
- `/health/ready` checks only MinIO, Redis and the drain flag (`routes.py:204-230`). A test pins "streaming not checked in readiness" (`apps/stt/tests/unit/test_health_routes.py:123-147`). The manifest probes `/api/v1/health/ready` (`stt.yaml:432-439`) and `/health/live` for liveness (`stt.yaml:440-447`).
- Session create calls `_require_session_manager()`, which answers 503 "Streaming module not initialized" (`apps/stt/src/stt/streaming/api/routes.py:42-50`). Capacity is 503 "At capacity" with `Retry-After: 5` (`routes.py:229-235`); drain is 503 "Draining" (`routes.py:179-196`).
- The gateway turns **every** STT 503 into `null` (`packages/applications/src/services/stt/streaming/streamingSession.service.ts:472-480`, log text "STT streaming at capacity"), and the controller throws a fixed `ServiceUnavailableException('STT streaming service at capacity')` (`apps/api/src/modules/streaming/transcription-job.controller.ts:1112-1114`). This is the wrong message for "not started" and for "draining".
- Because readiness already checks Redis, a pod started during the outage was unready while Redis was down and became ready after it recovered, with streaming still off. This fits F-22 (inference from code, not seen on the cluster).
- `hope-stt` also serves voice-profile extraction (`main.py:433`), the model-resolvable probe (`main.py:429`) and the model-residency agent (`main.py:431`). None of them needs the streaming module.
- There is no metric for the module state (`apps/stt/src/stt/core/metrics.py` has session counters only).
Root cause (code-proven): one-shot start with a silent failure. Hypothesis not tested: whether any other start step can fail the same way (the `SessionManager.start()` call is not in the `try`, `_runtime.py:155-160`, so its failure aborts start-up instead).
Prior work: TASK-990 made `/health/ready` a real probe and added the drain path (`stt.yaml:203-221`). It deliberately left streaming out of readiness. This ticket revisits that choice only for the not-yet-started state.

## Best Practice
| Source | What it says | What it changes here |
|---|---|---|
| Kubernetes probes doc https://kubernetes.io/docs/tasks/configure-pod-container/configure-liveness-readiness-startup-probes/ | Readiness failure only removes the Pod from Service traffic and never restarts it. Liveness failure restarts. The probes are independent. | We do not use liveness for this. A restart is not needed once start retries. |
| Same doc, plus [P] item in research R3 §1 (inference, not stated by the source) | Liveness should not check a shared dependency. A shared dependency failing every replica at once empties the Service, so prefer a per-feature degraded state plus 503 on the affected routes over pod-wide unready. | Supports retry plus typed 503. It argues against option B. It does not cover the rollout case (a new pod promoted with streaming off); that is why C gates only until the first start. This weighing is mine. |
| Retry-After, MDN https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Retry-After | Delay in seconds or an HTTP date, for a known outage window. | STT and gateway send it on the not-started 503. |
| RFC 9457 https://www.rfc-editor.org/rfc/rfc9457.html | Problem details with a stable `type` per cause; `detail` is human text and must not be parsed. | STT detail becomes a structured body with a stable type; the gateway reads the type, not the English text. Today `detail` is a bare string. |
Research is thin on retry back-off for start-up; the interval and cap are a design choice (OD-3).

### Readiness options (OD-1)
| Option | Behaviour | Cost |
|---|---|---|
| A | Per-feature only: retry plus typed 503, readiness unchanged | Smallest. A rollout can promote a pod with streaming off while Redis is flapping, and `maxUnavailable: 0` then retires the good pod. |
| B | Pod-wide: readiness 503 whenever the module is not started | Matches the finding text. With 1 replica a streaming-only fault also removes the residency agent, voice-profile and model probe routes from the Service. |
| **C (recommended)** | Readiness 503 `starting` only until the first successful start; typed 503 and retry after that | A new pod without streaming is never promoted; a running pod is never emptied by streaming state. Redis is already a readiness input, so C adds no new outage mode. |

## Implementation Plan
- **Test list** (red first)
  - AC-1, AC-2, AC-7: new `apps/stt/tests/unit/test_streaming_runtime_retry.py` (fake Redis that fails then recovers; injected clock).
  - AC-3: extend `apps/stt/tests/unit/test_streaming_api.py`.
  - AC-5, AC-6: `apps/stt/tests/unit/test_health_routes.py`, `test_health_api.py`; contract `tests/contracts/test_health_contract_parity.py` must stay green (it pins the four routes).
  - AC-4: `packages/applications/src/services/stt/streaming/__tests__/streamingSession.service.test.ts` and `apps/api/src/modules/streaming/__tests__/transcription-job.controller.test.ts`.
- **Test-impact map**: `packages/applications/src/services/stt/streaming/__tests__/streamingSession.job-rows.task999.test.ts:129` (a 503 with "at capacity") and the doc comment at `tests/helpers/streaming.helper.ts:159`; update `test_health_routes.py:123-147` (name and expectation change under C), `test_health_api.py:127-131` (only if `/health` status rules change; under C they do not), `apps/stt/tests/unit/test_main.py:202,257` (patches `initialize_streaming`; add retry-task cases), `apps/api/.../transcription-job.controller.test.ts:452-456` (today only asserts "rejects"), `streamingSession.service.test.ts` 503 cases. Grep `Streaming module not initialized`, `at capacity`, `stt_streaming` before editing.
- **File order**: apps/stt (`streaming/_runtime.py`, `main.py` lifespan, `health/api/routes.py`, `streaming/api/routes.py`, `core/metrics.py`, control-plane settings) → `packages/applications/.../streamingSession.service.ts` → `apps/api/.../transcription-job.controller.ts` (+ route docs; if decorators change, regenerate the five artifacts, rule 05 §Definition of Done). No database layer.
- **Gates (stage 3)**: `pnpm stt:test`, `stt:lint`, `stt:typecheck`; `pnpm --filter @arcaai/applications test` and `pnpm api:test` for the changed files; `pnpm turbo run build lint typecheck test --filter=...[dev-2.3]`; API e2e only if a route contract changes. No Python replay-compat (no harness change).
- **Merge order / rollback**: gateway first (accept both the old string detail and the new typed body), then STT. Rollback is a revert of either; the old STT string still works with the new gateway.
- **Parallel lanes**: this ticket owns `apps/stt/src/stt/{streaming/_runtime.py,streaming/api/routes.py,health/**,main.py,core/metrics.py}`, `streamingSession.service.ts` (createSession 503 branch) and `transcription-job.controller.ts:1100-1115`. Conflict risks: TASK-1098 W1 edits the same session-create path (agree the type names first); TASK-1124/1125 edit the STT streaming pipeline but not these files.
- **Model tier**: scout `haiku`; code and tests `sonnet`; review of the readiness decision `opus`.
- **Re-verify on the cluster** (owner-approved, not run by this ticket): in dev, stop Redis, restart `hope-stt`, start Redis, and confirm sessions work within the retry window with no restart. Then rerun `TASK-1118…/scripts/10-alaas-e2e.mjs` for one department. Check `/api/v1/health` shows `streaming: healthy`.

## Implementation Summary
Built on branch `task-1126` (off `wave/p0-p1`), owner decision OD-1 = option C. OD-2 (alert) stays open: no deployment-repo change.

**apps/stt**
- `streaming/_runtime.py`: `initialize_streaming()` is now single-flight (an `asyncio.Lock`; a second caller sees the published manager and skips) and records `attempts` / `last_error_type`. The `SessionManager` is published only after `start()` returned, so a failed start leaves nothing that looks started; the Redis client built for a failed start is closed, not leaked. New `run_streaming_init_retry()` retries until started, doubling from the served interval up to the served ceiling, re-reading both each round. New `streaming_init_status()` (`started`, `ever_started`, `attempts`, `last_error_type`) and `streaming_retry_after_seconds()`. `ever_started` survives a later shutdown (option C needs "has it ever started").
- `main.py` lifespan: if streaming is not up after the boot-time start, runs the retry as `app.state.streaming_init_retry_task` (after the control-plane pull, so the first delay is the served one) and cancels it on shutdown before `shutdown_streaming()`.
- `streaming/api/routes.py`: `_require_session_manager()` answers 503 with `detail = {type: "streaming-module-unavailable", message, retryAfterSeconds}` and `Retry-After`. All seven routes that call it get it. "At capacity" and "Draining" keep their plain-string details.
- `health/api/routes.py`: `/health/ready` is 503 `{"status": "starting"}` while no manager exists and none ever started (option C); after the first start streaming is no readiness input. `/health` stays 200; `checks.streaming.message` now names the attempt count and last error type.
- `core/metrics.py`: gauge `stt_streaming_module_up` (1 started, 0 not started / stopped).
- Retry timing is configuration: `streaming_init_retry_interval_s` (5) and `streaming_init_retry_max_interval_s` (60) are control-plane keys `stt.streaming.initRetryIntervalS` / `initRetryMaxIntervalS` (Settings field with a dead env alias, `CONTROL_PLANE_KEYS`, descriptor in `stt-runtime.descriptors.ts`, the same transcribed-default pattern as the other ~70 stt keys). A 1 s in-code floor stops a served 0 from spinning. Event `stt.streaming.init_retry` logs once per attempt (bounded by the ceiling, so no separate log-cadence setting).

**Gateway**
- `packages/applications/.../stt-streaming-unavailable.ts`: `SttStreamingUnavailableException` (503, code `STT_STREAMING_UNAVAILABLE`, message without "capacity"), `isSttStreamingUnavailable(detail)` reading the type, not the text. `streamingSession.service.ts` throws it in the 503 branch after releasing the stream slot; every other 503 still returns `null`, so the controller's capacity message is unchanged. `Retry-After` on the gateway reply comes from the existing global `ExceptionInterceptor` (every 503 `HttpException`, 5 s). The controller needed only a comment.

## Acceptance
| AC | Status | Evidence |
|---|---|---|
| AC-1 recovery | Met (unit) | `test_streaming_runtime_retry.py::TestRetryUntilStarted`. The real "Redis down, restart pod, Redis up" run is NOT RUN (cluster). |
| AC-2 no double start | Met | `TestSingleStart` |
| AC-3 typed error | Met | `test_streaming_api.py::TestCreateSession::test_create_session_not_initialized`, `test_not_started_differs_from_capacity_and_draining` |
| AC-4 gateway text | Met | `streamingSession.not-started.task1126.test.ts`, `transcription-job.controller.test.ts`. `Retry-After` is the interceptor's (its own tests); not re-proved end to end (e2e NOT RUN). |
| AC-5 readiness (C) | Met | `test_health_routes.py::TestReadinessEndpoint`, `test_health_api_drain_task726.py` |
| AC-6 visible | Met | `/health` message, gauge, event: `TestVisibility`, `TestCheckStreamingUnit` |
| AC-7 shutdown | Met | `TestLifespanWiring` |

## Files changed
apps/stt: `src/stt/streaming/_runtime.py`, `streaming/api/routes.py`, `health/api/routes.py`, `main.py`, `core/metrics.py`, `core/config/settings.py`, `core/control_plane.py`; tests `test_streaming_runtime_retry.py` (new), `test_streaming_api.py`, `test_health_routes.py`, `test_health_api.py`, `test_health_api_drain_task726.py`. Gateway: `packages/applications/src/services/stt/streaming/{stt-streaming-unavailable.ts (new),streamingSession.service.ts,index.ts}`, `__tests__/streamingSession.not-started.task1126.test.ts` (new), `settings-registry/descriptors/stt-runtime.descriptors.ts`, `apps/api/src/modules/streaming/{transcription-job.controller.ts,__tests__/transcription-job.controller.test.ts}`, `tests/helpers/streaming.helper.ts` (comment).

## Test-impact decisions
Updated outdated expectations (reason: option C makes "never started" not ready, and the not-started detail is now a typed object): `test_streaming_api.py` (`not initialized` string), `test_health_routes.py` (`test_streaming_not_checked_in_readiness` replaced; ready cases take a started module), `test_health_api.py` (two ready cases), `test_health_api_drain_task726.py` (`test_readiness_healthy_when_streaming_not_initialized` became `..._not_ready_when_streaming_never_started`). `streamingSession.job-rows.task999.test.ts:129` stays valid (string detail, still `null`).

## Gate evidence (stage 2)
- Python related modules (41 files importing `_runtime`, health, `main`, `control_plane`, streaming api, metrics): 895 passed. `tests/contracts/test_health_contract_parity.py` + `test_observability_parity.py`: 137 passed, 1 skipped (pre-existing). `ruff check apps/stt/src apps/stt/tests`: clean. `mypy` on the changed source files: no issues.
- TS: `vitest run` on `services/stt`, `stt-runtime.descriptors.test.ts` and `apps/api/src/modules/streaming`: 137 files, 1724 tests passed. `tsc --noEmit` clean in `packages/applications` and `apps/api` (after rebuilding `packages/applications/dist` in this worktree). eslint on the changed files: 0 errors (warnings are pre-existing).
- NOT RUN: API e2e, cluster re-verify (stop Redis, restart `hope-stt`, start Redis), turbo `typecheck`/`lint` (its `db:generate` dependency needs a database URL).

## Follow-ups / not done
- `env-surface.generated.md` lists the `__MOVED_TO_CONTROL_PLANE` aliases: regenerate (orchestrator).
- The config-invalidation listener is wired once at boot from the streaming Redis client; a late start does not attach it (the TTL path still works).
- "Draining" 503 is still reported as "at capacity" by the gateway (out of scope here).
- Mid-life Redis loss on a running `SessionManager`: unverified, out of scope.
- OD-2 alert on `stt_streaming_module_up == 0` for N minutes: open.

## Change History
| Date | Change |
|---|---|
| 2026-11-02 | Ticket created from TASK-1118 findings. |
| 2026-11-02 | Independent code review; its corrections applied. Plan only: nothing built or run. |
| 2026-11-02 | Owner go-ahead for the P0 and P1 wave, in chat 2026-11-02: "lets align sub-agents or sub-sessions for maximizing parallel tasks, you can go with P0, P1". The owner did not answer the ODs one by one, so the ticket's recommended answers apply as reversible defaults: OD-1 option C. OD-2 (alert) stays open: no deployment repo change in this wave. |
| 2026-11-02 | Implemented on branch `task-1126` (OD-1 option C). Status Review. Not run: cluster re-verify, API e2e. |
| 2026-11-03 | Merged to `dev-2.3` at `610cc361a` on the owner's go-ahead. Not pushed or deployed. Post-merge gates are in the TASK-1118 fix-tickets index. |

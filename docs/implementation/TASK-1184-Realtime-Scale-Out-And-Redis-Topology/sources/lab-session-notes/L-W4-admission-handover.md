# L-W4 (TASK-1184 W4) — fleet admission + caps, hand-over note, 2026-11-20

Branch `task-1184-w4-admission` (hope-v2, from `dev-2.3` @ c3fe33d33, worktree
`.claude/worktrees/task-1184-w4-admission-42e54e`). Nothing merged, nothing pushed.

## Error contract for L-W23 (WS close 1013, OD-16)
- STT `POST /internal/streaming/sessions` over capacity → **429** + `Retry-After: <s>`,
  `detail = {code:'STT_CAPACITY_EXCEEDED', scope:'fleet'|'tenant'|'worker', used, limit, retryAfterSeconds, message}`.
- Gateway: `StreamingSessionService.createSession` throws `SttCapacityExceededException`
  (`@arcaai/applications`, `services/stt/streaming/stt-capacity.ts`), an `HttpException` 429 whose
  body is `{statusCode:429, code:'STT_CAPACITY_EXCEEDED', scope, used, limit, retryAfterSeconds, message}`;
  fields `.scope`, `.retryAfterSeconds`. Helpers: `STT_CAPACITY_EXCEEDED_CODE`, `isSttCapacityExceeded(detail)`,
  `sttCapacityRetryAfterSeconds(err)` (null for any other error).
- HTTP: `ExceptionInterceptor` sets `Retry-After` from `retryAfterSeconds` on any 429 that carries it.
- WS mapping (yours): close **1013**, reason JSON `{code, scope, retryAfterSeconds}`.
- An OLDER STT still answers plain 503 "At capacity" → `createSession` returns `null` (unchanged).

## What touches files you may also touch
- `apps/stt/src/stt/streaming/session_manager.py`: 4 small hooks only — `admit_session` replaces the
  `_capacity_guard.try_acquire` in `create_session` (new kwarg `tenant_max_streams`, return type now
  `StreamSession`), `release_session_admission` in `remove_session`, `heartbeat_session_admission` in
  `_heartbeat_loop`, `retire_worker_admission` in `_unregister_worker`; `__init__` adds
  `_fleet_admission` + `_fleet_leases`. Recovery path (`try_acquire` ~L7415) NOT touched: the
  heartbeat re-asserts every session in `_sessions`, so a recovered session is counted on the next beat.
- Fleet leases key off `self._worker_id`; a stable worker id (yours) makes leases survive restarts.

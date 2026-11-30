# TASK-1117 — Service-account tokens exchanged during a gateway's shutdown drain are never stored

**Status:** Review · **Type:** bugfix · **Branch:** `dev-2.3` · **Source:** e2e flake seen while verifying TASK-1100/1101/1103/1104/1105/1115 (2026-11-01). Numbered TASK-1117 (TASK-1116 was taken concurrently by the Optional-Pick DI fix).

## Summary
Root cause: `RedisCacheService` closed its Redis connection in `onModuleDestroy`. Nest runs that hook BEFORE it closes the HTTP server, and `GracefulShutdownService` keeps serving for `shutdown.drainDelayMs` (5 s) in the same phase. Every request in that window hit a closed cache. `POST /auth/service-token` answered 200 for a token whose `setex` had silently no-op'd, and every later request with that token was 401 `Invalid or expired service-account token`.
Fix: the cache now disconnects in `onApplicationShutdown`, which Nest runs after the HTTP server is closed. The exchange also reads its token back and answers 503 instead of 200 if the token was not stored.
Status: unit tests red → green. The live drain probe (401 before the fix, authenticated after) and two back-to-back post-restart e2e runs are recorded below. Next step: owner review and merge into `dev-2.3`.

## Requirement Analysis
Symptom (parent session, shared test stack): the first Playwright run after restarting the test gateway failed TASK-1103's service-account specs. `POST /api/v1/auth/service-token` returned 200, the first request with that token returned 401 `Invalid or expired service-account token` (`HTTP.UNAUTHORIZED`), and a rerun about a minute later was green. `GET /api/v1/health` already returned 200.

Acceptance:
| # | Criterion | Test |
|---|---|---|
| AC-1 | The cache stays connected and keeps writing through `onModuleDestroy` (the drain phase). | `redis-cache.service.test.ts` › shutdown ordering › stays connected… |
| AC-2 | The cache closes in `onApplicationShutdown`. | `redis-cache.service.test.ts` › shutdown ordering › closes the connection… |
| AC-3 | The exchange never answers 200 for a token it could not store (it answers 503). | `service-account.service.test.ts` › never issues a token it could not store… |
| AC-4 | A token the exchange issued authenticates (round trip). | `service-account.service.test.ts` › a token the exchange issued authenticates… |
| AC-5 | A token exchanged during the drain window authenticates. | live drain probe below |

## Current State Evaluation — root cause, with evidence

1. **Where the 401 comes from.** `UnifiedAuthGuard.handleServiceAccountAuth` (`packages/applications/src/authorization/unified-auth.guard.ts:583`) returns that message only when `ServiceAccountService.authenticateByToken` returns null. That happens when the `svcacct:token:<hash>` Redis key is missing or expired, or when the account row is not found by clientId.
2. **Hypotheses ruled out.**
   - *Concurrent mints revoke each other:* no. `exchangeToken` writes a new key per exchange and never deletes others. Only `revoke` and the checkpoint-restore post-commit purge tokens.
   - *Redis LRU eviction:* no. The test Redis is `allkeys-lru` but uses 12 MB of its 32 MB limit and reports `evicted_keys:0`.
   - *Signing key or Vault warm-up:* no. Tokens are opaque, and `hashToken` uses a constant HMAC key.
3. **The defect.** `RedisCacheService.setex/get` are deliberate graceful no-ops while disconnected (`redis-cache.service.ts`, `isConnected()` guard). Its `onModuleDestroy` called `disconnect()`. Nest's `close()` runs `callDestroyHook` → `callBeforeShutdownHook` → `dispose()` (closes the HTTP adapter) → `callShutdownHook` (`@nestjs/core` `nest-application-context.js:119`). `GracefulShutdownService.onModuleDestroy` sleeps `drainDelayMs` (5000) so a load balancer can drain, and the server keeps accepting requests during that sleep. As a result, `exchangeToken`'s `setex` was dropped, the response was still 200, and any read returned null.
4. **Live reproduction** (private gateway on :8979 against the shared test DB/Redis; `node dist/main`, no watcher; SIGTERM, then mint and use every 0.5 s):
   ```
   before SIGTERM: use=404            # authenticated (404 = route-level answer, not the guard)
   t+1x0.5s health=200 mint=200 use=401
   ...                                # identical through t+7
   t+8x0.5s health=000 mint=none use=-
   ```
   Health, mint and the 401 all match the parent's report, and the window is the 5 s drain.
5. **Why it hit the FIRST run after a restart on the shared stack.** The parent's gateway log shows several `nest start --watch` processes running on the primary checkout, left over from earlier `pnpm test:up:api` restarts that killed only `dist/main`. Each one rebuilds and boots a gateway on a source change and crashes with `EADDRINUSE :::8968`, and the serving one is SIGTERM'd and drained when its own watcher restarts it. `GET /api/v1/health` returns 200 throughout the drain, so a run started "as soon as health is 200" lands its `beforeAll` exchange in a draining process. The rerun a minute later meets a single settled process. On a clean single gateway (three restarts × two runs) the flake did not appear, which is consistent with this.

## Implementation Plan (TDD)
1. RED: `redis-cache.service.test.ts` › "shutdown ordering (TASK-1117)" (2 tests); `service-account.service.test.ts` › 503 on an unstored token. The fixture cache becomes an in-memory map so the round-trip test is meaningful.
2. GREEN: move `disconnect()` to `onApplicationShutdown`, and add the read-back plus 503 in `exchangeToken`.
3. Verify: applications build, tests and lint; live drain probe after the fix; two back-to-back post-restart e2e runs of the two specs.

## Implementation Summary
| File | Change |
|---|---|
| `packages/applications/src/services/baseServices/redis/redis-cache.service.ts` | `OnModuleDestroy` → `OnApplicationShutdown`; the connection now outlives the drain window. |
| `packages/applications/src/services/serviceAccount/service-account.service.ts` | `exchangeToken` reads the stored token back. If the read misses: `service_account.token_not_persisted` (error log) and `503 ServiceUnavailableException`, never a 200. |
| `…/redis/__tests__/redis-cache.service.test.ts` | Shutdown-ordering tests; the old `onModuleDestroy` test is renamed to the new hook. |
| `…/serviceAccount/__tests__/service-account.service.test.ts` | In-memory cache fixture; 503 test; exchange → authenticate round-trip test. |

No migration, no API-route change. The exchange can now answer 503, which is not yet declared on the route's OpenAPI responses (see follow-ups).

### Verification evidence
See Change History for the pasted output.

### Follow-ups (not in scope)
- `GET /api/v1/health` stays 200 during the drain. Test scripts that wait on it should wait on a readiness signal that turns false in `onModuleDestroy` (`GracefulShutdownService.isReady`), or wait until the listening PID changes.
- `scripts/start-test-app.sh` / the restart recipe leave stale `nest start --watch` processes behind (`pkill -f apps/api/dist/main` kills the child only). Several watchers then race for :8968 on every source change.
- Other Redis-backed clients that close in `onModuleDestroy` would have the same drain-window blind spot. Only `RedisCacheService` was changed here.
- Declare 503 on `POST /auth/service-token` in OpenAPI (regenerate the five API artifacts).

## Change History
- 2026-11-01 — Created; root cause found, fix implemented test-first.
  - RED (before the fix): `redis-cache.service.test.ts (43 tests | 2 failed)`; `service-account.service.test.ts (17 tests | 1 failed)`. The three failures are exactly the new TASK-1117 tests.
  - GREEN: `pnpm --filter @arcaai/applications build` exit 0; `pnpm --filter @arcaai/applications test` → `Test Files 1753 passed | 1 skipped`, `Tests 22850 passed | 4 skipped`. ESLint on the four touched files: 0 errors. The 2 `no-silent-catch` warnings in `service-account.service.ts` are pre-existing (`touchLastUsedAt().catch`, the purge parse catch); they appear identically on the base file.
  - Live drain probe AFTER the fix (same script as §Current State 4): `t+1..t+6 health=200 mint=200 use=404`, the same answer as before SIGTERM. Tokens minted in the drain now authenticate.
  - Post-restart e2e, private gateway on :8979 (worktree build, shared test DB/Redis, `RESET_DB=false`, specs `task-1103-consultation-history-machine consultation-history-list-cross-tenant`), two restart cycles × two back-to-back runs: `50 passed` ×4.
- 2026-11-01 — Orchestrator-verified on dev-2.3 @ f9aa6ce53 (pushed): after a fresh test-gateway restart, two immediate runs of the service-account specs (task-1103, consultation-history-list-cross-tenant, task-933) had 0 401 'Invalid or expired service-account token' and 0 ECONNREFUSED (61 passed; 1 = task-933, a known environment gap). Before the fix the first post-restart run always failed. One earlier combined run saw 290 transient ECONNREFUSED on ::1:8968 with no API restart or crash logged; not reproduced.

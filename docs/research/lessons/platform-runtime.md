# Lessons — gateway, tenancy, WebSocket and runtime behaviour

Findings about the NestJS gateway, tenant scoping, internal routes, checkpoints and the dev stack that were not visible from the code a developer would read first. Each entry is a dated record; where a fix is named it landed in the ticket cited.
Last verified: 2026-11-30 against hope-v2@dev-2.3 (symbols re-checked with `git grep`; behaviours are as of their dates).
See also: [`../../operations/testing/gotchas.md`](../../operations/testing/gotchas.md), [`../../.claude/rules/05-nestjs-api.md`](../../../.claude/rules/05-nestjs-api.md), [lessons index](README.md).

## Contents

- [Internal routes authenticate after the global guards — 2026-10-05, TASK-1041, TASK-1043](#internal-routes-authenticate-after-the-global-guards--2026-10-05-task-1041-task-1043)
- [Tenant-scoped role reads hide the super admin — 2026-11-01](#tenant-scoped-role-reads-hide-the-super-admin--2026-11-01)
- [One WebSocket close code, several meanings — 2026-11-01, TASK-1105](#one-websocket-close-code-several-meanings--2026-11-01-task-1105)
- [Tenant checkpoints: build and rollout traps — 2026-10-01, TASK-1032](#tenant-checkpoints-build-and-rollout-traps--2026-10-01-task-1032)
- [Harness images ship no eval extra — 2026-11-05, TASK-1150](#harness-images-ship-no-eval-extra--2026-11-05-task-1150)
- [Weak ETags through the cluster ingress — 2026-09-17, TASK-983](#weak-etags-through-the-cluster-ingress--2026-09-17-task-983)
- [Calling the business plane by hand — 2026-09-17, TASK-983](#calling-the-business-plane-by-hand--2026-09-17-task-983)
- [Owner-run admin API runners — 2026-11-14, TASK-1181](#owner-run-admin-api-runners--2026-11-14-task-1181)
- [Running the dev stack — 2026-09-09, TASK-932](#running-the-dev-stack--2026-09-09-task-932)
- [Gateway drain window and stale watchers — 2026-11-01, TASK-1116](#gateway-drain-window-and-stale-watchers--2026-11-01-task-1116)
- [Guardrail reads its own database URL — 2026-10-06, TASK-1047](#guardrail-reads-its-own-database-url--2026-10-06-task-1047)
- [Dev Vault reboots void PHI — 2026-10-06, TASK-1045](#dev-vault-reboots-void-phi--2026-10-06-task-1045)

## Internal routes authenticate after the global guards — 2026-10-05, [TASK-1041](../../archive/TASK-1041-Tenant-Lock-Internal-Tenant-Scope/README.md), [TASK-1043](../../archive/TASK-1043-Internal-Lock-After-Service-Auth/README.md)

On `/api/v1/internal/*` almost every controller is `@Public()` plus `@UseGuards(<token guard>)` (`InternalServiceTokenGuard`, `HarnessServiceTokenGuard`, `ServiceReleaseTokenGuard`). Nest runs all `APP_GUARD`s first, so a global guard there sees no authenticated caller and an active CLS with no tenant, and the tenant-scope Prisma extension then throws `TenantScope: tenant context required`. Both bit the restore lock:

- [TASK-1041](../../archive/TASK-1041-Tenant-Lock-Internal-Tenant-Scope/README.md): `TenantLockService` reads under the checked tenant in a child `cls.run` store.
- [TASK-1043](../../archive/TASK-1043-Internal-Lock-After-Service-Auth/README.md): the global `TenantLockGuard` skips `@Public()` routes; `InternalTenantLockGuard` sits after the token guard on every public internal controller, pinned by a discovery-based coverage test (`apps/api/src/guards/__tests__/internal-tenant-lock.coverage.test.ts`). A new public internal controller must add it or that test fails.

Any new global guard or interceptor that reads tenant data on internal routes must run post-auth at controller level or set its own CLS tenant, and must never answer differently before authentication. Live-proving lock behaviour: a `TenantCheckpointRestore` row in LOCKING with no heartbeat or `lockAcquiredAt` is ignored by the restore sweeper (it needs a `TenantCheckpoint` FK row); release it by setting status FAILED.

## Tenant-scoped role reads hide the super admin — 2026-11-01

`UserRoleAssignment` is in the tenant-scope list (`packages/database/src/extensions/tenant-scope.ts`). A super admin's SUPER_ADMIN row lives in the SYSTEM tenant, so any scoped read under a working tenant cannot see it. Stream-ticket requests carry no roles (the ticket is `{userId, tenantId, scope, exp}`), so a "SUPER_ADMIN assignment in any tenant" check through the scoped repository silently refused every super admin; this hid the run-trace 403 for every super admin until [TASK-1114](../../archive/TASK-1114-Studio-Run-Debugger/README.md)'s browser check. Fixed by `UserRoleAssignmentRepository.hasEnabledSuperAdminAssignmentUnscoped` (OD-14), used by `run-trace-access.ts` and `consultation-live-access.service.ts`. Unit doubles that return SYSTEM rows from a scoped `findAll` pass while production fails; for any role check reachable from a ticket or SSE request read the SYSTEM-tenant assignment explicitly and prove ticketed streams in a real browser.

## One WebSocket close code, several meanings — 2026-11-01, [TASK-1105](../../archive/TASK-1105-Exclusive-Capture-Lock/README.md)

Close code 4409 (`WS_CLOSE_CODES.SESSION_SUPERSEDED` in `stt-ws.gateway.ts`) is shared by an ordinary recording supersede, the owner resuming on another socket and, since [TASK-1105](../../archive/TASK-1105-Exclusive-Capture-Lock/README.md), a capture takeover (reason `CAPTURE_TAKEN_OVER`). SDKs must branch on code and reason: treating every 4409 as a takeover broke reconnects for all tenants until fixed (2026-11-01). Before reusing a close code, grep all its senders; in clients match on the reason string (`isCaptureTakenOverClose(code, reason)` in `packages/agentic-sdk-v2/src/core/capture-lock`) and pin the old behaviour for the other reasons.

## Tenant checkpoints: build and rollout traps — 2026-10-01, [TASK-1032](../../archive/TASK-1032-Tenant-Checkpoints/README.md)

Tenant checkpoints (backup, download, upload, restore) shipped with in-place rollback first; cross-deployment restore and clone are designed for but not built. The plan, evidence and rollout runbook are in the ticket README §6-§7. Live Vault needs manual key and policy steps (§7.4); never trim version 1 of `hope-checkpoint-sign` (the deployment id derives from it). Traps:

- Unit tests with fakes did not catch that BullMQ processors in a separate worker process have no tenant CLS: every job failed `TenantScope: tenant context required`. Run a new worker live (`NODE_ENV=test ./scripts/dev-service.sh checkpoint-worker` against the test stack) before calling it done.
- The root `vitest.integration.config.ts` setup truncates every table; a feature integration suite that must keep the seeded test DB needs its own config (the restore suite has one).
- The isolated test Postgres runs on a 512 MB tmpfs and repeated integration runs filled it. The local dev DB is db-push managed (no immutability triggers or partial uniques), so restore-type proofs need a migrated throwaway DB.
- `start-test-app.sh api` runs under a watcher that restarts the gateway on a `dist` rebuild; killing the PID just respawns it.

## Harness images ship no eval extra — 2026-11-05, [TASK-1150](../../archive/TASK-1150-Tenant-Self-Hosted-Inference/README.md)

`apps/harness/Dockerfile` syncs only `--extra rag --extra guardrails --extra atomic-fact`, while the conda env `arcaenv` has every extra, so local suites cannot see a missing import. `harness.temporal.activities` imports `harness.eval.judge.providers` at boot, so one top-level `import httpx2` took the dev worker down for about an hour (fixed in `a8c37207d`). The failure appears only at container start, after the gates and the build pass, and shows as verify-dev waiting on the old version while Argo reports a progress deadline. Import extra-only packages inside the branch that needs them; `apps/harness/src/harness/tests/unit/eval/test_judge_providers_base_install_task1150.py` is the shape for a guard test.

## Weak ETags through the cluster ingress — 2026-09-17, [TASK-983](../../archive/TASK-983-Admin-Console-Defect-Sweep-Sep-17/README.md)

Cluster-only "cannot approve" or "cannot save" was a weak ETag. Through the public hostname (Cloudflare and Traefik) a gzip-compressed response carries `etag: W/"1"`; uncompressed it is `"1"`. The console's `shared/api/http.ts` used to drop weak validators, so `etag: null` disabled every If-Match button or sent 428. Fixed at both ends: the console unwraps `W/`, and the gateway `ETagInterceptor` adds `Cache-Control: no-transform`. Diagnose with `curl -sI --compressed <route>` against a plain request; a gateway pod log showing no request for the action means the click never left the browser. Other findings from the same sweep:

- `AiProviderConnection.keyVersion` is the Vault Transit key version (it stays 1 across key rotations); the row `_version` is what moves on a key change.
- `packages/vox-node-codegen` lifts the controller handler's JSDoc into the generated SDK docstring, so keep handler JSDoc user-facing with no ticket ids or history.
- `admin/ai-models/list` once bound only page and limit; after [TASK-983](../../archive/TASK-983-Admin-Console-Defect-Sweep-Sep-17/README.md) an undeclared query parameter is 400 and an omitted `limit` defaults to 10.
- Read-only cluster checks that worked: `kubernetes_exec` on the Postgres pod (`psql -At -c …`), `kubernetes_logs` on the api pod with a keyword, and a seeded login against the deployed API for GETs.

## Calling the business plane by hand — 2026-09-17, [TASK-983](../../archive/TASK-983-Admin-Console-Defect-Sweep-Sep-17/README.md)

Verified live on the dev gateway with curl, `fetch`, `WebSocket` and the built `@arcaai/vox-node`, following the console's Integration guidance literally:

- **An API key is a tenant human's key.** `POST admin/api-keys` binds the key to the caller. Minted by the tenant-less `super_admin` (even with `x-tenant-id` set) it answers 401 on every business route (that human has no membership in the tenant). Mint as `tenant_admin` (login with `tenantKey` `__GLOBAL__`). Scopes are validated against a fixed list (`agent:invocation:write`, `agent:definition:read`, `stt:transcription:write`, `stt:stream:write`, `media:file:*`, …); the seeded SDK key lacks `agent:invocation:write` (403 on invocations).
- **Realtime STT by hand works as documented:** `POST audio/transcription-jobs/stream/session {agentSlug, sampleRate}` returns `{sessionId, wsUrl: '/ws/stt/stream', ticket, ticketExpiresAt, status: 'active'}`; connect `ws://host/ws/stt/stream?sessionId&ticket`; `ready`, then binary PCM16 frames, then `stop` (`status: finalizing`, finals, `status: closed`); a reconnect is `refresh-ticket` plus `resume` (`resumed`).
- **Batch STT by hand:** the file route is `POST audio/transcription-jobs/transcribe` (multipart `file` plus `agentSlug`); curl needs `-F "file=@x.wav;type=audio/wav"` or the gateway answers `Unsupported audio type: application/octet-stream`. It returns `{id, status: QUEUED, sseUrl}`; `curl -N sseUrl` streams `progress`, `transcript` and `status COMPLETED`; the finished text is `resultText` on `GET audio/transcription-jobs/{id}`. `POST agents/{slug}/transcriptions` takes `{ mediaId }` only.
- **Text generation by hand:** the body key for prompt variables is `variables` (`inputSchema` is `{ text, variables }` with `additionalProperties: false`). Agents composed for the consultation workflow (for example `general-medicine-summarization`) need nine `trigger.context.*` placeholders and the gateway revealed them one per 400; `medical-ner` needs none. [TASK-983](../../archive/TASK-983-Admin-Console-Defect-Sweep-Sep-17/README.md) added `requiredVariables` to the agent summary and a single `PROMPT_VARIABLES_MISSING` 400.
- The Node SDK `hope.agents.transcribe(slug, { file })` posted the multipart to the agent route and got 400 "`mediaId` is required"; fixed to use `/audio/transcription-jobs/transcribe` like the browser SDK.

Before claiming integration guidance is correct, run these three paths with a tenant-admin key, and put the scopes, the key-binding rule, the typed multipart and `resultText` in every sample.

## Owner-run admin API runners — 2026-11-14, [TASK-1181](../../archive/TASK-1181-Summary-English-Only/README.md)

Traps in runners written for an owner to run against dev admin APIs:

- `PATCH admin/ai-models/:id` needs `expectedVersion` in the JSON body as well as `If-Match`: `UpdateModelRequest.expectedVersion` is required and the ValidationPipe runs before the controller folds the header in, so a header-only request is 400 "expectedVersion must be an integer".
- Build curl arguments as a bash array; an unquoted `${4:+-H "If-Match: \"$4\""}` word-splits the header.
- `POST admin/model-residency/load` returns an `operationId`, but progress is easiest read as the model's `state` (`loading` then `loaded`) on `GET admin/model-residency` (`models[]`, `service: lm-studio`). Unloading a live-path model needs `reason`; without `force` it is refused while requests are in flight (`IN_FLIGHT`), so retry instead of forcing; the text service's `ensure` reloads it on the next live call.
- One runner at a time: a second `port-forward` to the same local port fails silently and borrows the first runner's forward, which then vanishes mid-run (HTTP 000). Check `kill -0 $PF` after start.
- Keep the token off command lines (write `Authorization: Bearer …` to a mode-600 temp file and use `curl -H @file`), and remember a process listing (`pgrep -fl`) prints a token passed in kubectl's argv.
- Test a runner's HTTP calls against a local echo server before handing it over.

## Running the dev stack — 2026-09-09, [TASK-932](../../archive/TASK-932-Platform-Admin-Console-Alignment/README.md)

- Never run `pnpm api:build` (or `api:route-manifest`, which chains it) in the primary checkout while a watch-mode API (`pnpm stack:dev`, `nest start --watch`) runs from it: `rimraf dist` races the watcher and the API dies with `Cannot find module dist/main`. Build and regenerate in a worktree, or stop the stack first; `touch apps/api/src/main.ts` restarts the watcher after an `applications` rebuild (about 40 s). The primary checkout's `dist` also goes stale after merging a source-only change to a package consumed through `dist` (see [`gotchas.md`](../../operations/testing/gotchas.md#gate-and-runner-false-reds)).
- The stack's pids and logs are under `~/.local/state/hope-dev/{pids,logs}/dev/`. `pnpm stack:dev:down` stops only what its own pid directory knows; a day of worktree gateways (`nest start --watch` on 8869), `pnpm api:dev` trees and `tail -f` followers need `pgrep -f` and `kill`. Verify with `lsof -nP -iTCP:<port> -sTCP:LISTEN`.
- A wedged gateway is usually a dead Docker engine: if DB-backed routes hang while `/health` returns 500 and `admin/agents` worked minutes earlier, check `docker info` before touching the API (a stopped Docker takes Postgres, Redis, MinIO and Vault with it); restarting Docker recovers the gateway without a restart.
- `API e2e` against the dev gateway and `auth/login` throttling: see [gotchas](../../operations/testing/gotchas.md#playwright-and-console-e2e). A reset of a dev DB wipes any hand-created service account; the seeded ArcaAI service-account pair is the TASK-933 e2e fixture.
- In zsh `$VAR` is not word-split: use arrays (`"${T[@]}"`) or `eval "set -- $e"` in health loops, or every service reads as 000.
- The supervisor can load the LM Studio model at a larger context itself (`LM_STUDIO_CONTEXT_LENGTH`, mirroring the cluster's `LMS_CONTEXT`).
- Verifying a worktree at runtime: an in-app preview tool starts the launch config in the session's own directory (the primary checkout), so it verifies the wrong code and Next refuses with "Another next dev server is already running". Start the worktree's server by hand (`cd <worktree>/apps/admin-console && NODE_ENV=development npx next dev -p 5178`; `.claude/launch.json` reserves `admin-console-agent` on 5178 and 5176 is the developer's). A fresh worktree needs `pnpm install` and `npx turbo build --filter='@arcaai/admin-console^...'` before any console vitest run.
- Driving the console in a browser pane: password sign-in is the owner's step; the form's first field is Username, the email box is the SSO field. A Radix Select closes itself on pick, so a follow-up `Escape` closes the whole `DetailDrawer` and discards unsaved edits (verify with an API read). The agent editor's submit is "Save draft" inside the scrolling form body. Read state through the BFF with page `fetch('/api/hope/…')` rather than trusting screenshots, which can lag a repaint.

## Gateway drain window and stale watchers — 2026-11-01, [TASK-1116](../../archive/TASK-1116-Optional-Pick-DI-Undefined/README.md)

A SIGTERM'd gateway keeps serving for `shutdown.drainDelayMs` (5 s) and `GET /api/v1/health` stays 200 the whole time. Nest runs `onModuleDestroy` before closing HTTP, so anything that closes a client there breaks requests served in that window: service-token exchanges in the drain returned 200 but the token was never stored, and every use was 401. [TASK-1116](../../archive/TASK-1116-Optional-Pick-DI-Undefined/README.md) moved `RedisCacheService`'s disconnect to `onApplicationShutdown`. Restarting the test gateway with `pkill -f apps/api/dist/main` kills only the child; the parent `nest start --watch` processes survive and every source change makes several rebuild and race for :8968 (`EADDRINUSE` in the log), which produced "first e2e run after a restart fails, the rerun is green" flakes. When restarting also kill the `@nestjs/cli` watchers (`pkill -f "apps/api/node_modules/.bin/../@nestjs/cli"`) and wait for the listening PID to change, not just for health 200.

## Guardrail reads its own database URL — 2026-10-06, [TASK-1047](../../archive/TASK-1047-Governed-Prompts-Incremental-Screening/README.md)

`apps/guardrail` resolves its per-tenant selection and policy over a direct read-only SQL connection (`core/config.py` `database_url`, env prefix `GUARDRAIL_`, local default `postgresql+asyncpg://…@localhost:5432/hope`) and ignores `DATABASE_URL`. A local e2e stack that exported only `DATABASE_URL=…/hope_1045_e2e` had the gateway on the e2e DB while guardrail read the main `hope` DB, which predated the `medicalWindowScopeCriteria` seed: every per-window medical judgement failed closed (`unsupported_guardrail_type`, 503 in about 2 ms), nothing cached, the governed-prompt policy version came from the wrong DB, and health checks stayed green. Any local stack on a non-default DB must also export `GUARDRAIL_DATABASE_URL="$DATABASE_URL"` (the e2e launcher `stack-e2e.sh` does). When a guardrail verdict looks unseeded, compare the row in the DB guardrail actually reads (inspect the process environment).

## Dev Vault reboots void PHI — 2026-10-06, [TASK-1045](../../archive/TASK-1045-Consultation-Lifecycle-Simplification/README.md)

The dev `hope-vault` runs `server -dev` (in-memory): a reboot of the host re-bootstraps it with new Transit keys, so every ciphertext in every dev DB is undecryptable. The symptom misleads: `GET consultations/:id` answers 404 for rows that exist, because `ConsultationRepository.findWithContext` does `catch { return null }`. Check the PHI key's creation time (`GET transit/keys/<VAULT_TRANSIT_KEY_PHI>`) against the row times. Recovery: drop, create, migrate and `RUN_SEED=all` the DB, run `./scripts/temporal-terminate-orphans.sh`, and reload LM Studio with the loader (`LMS_PRELOAD_PLAN=… node infrastructure/docker/lmstudio/loader/load.mjs`), because nothing stays loaded. Expect a full reseed after any host reboot, and keep durable e2e tooling inside the repository's ignored area, since `/private/tmp` scratch folders are wiped.

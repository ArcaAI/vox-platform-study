# BUG-066: Streaming session abruptly ends with "Live session expired or unauthorized" after about a minute

| Field | Value |
|---|---|
| Status | Review |
| Type | bugfix |
| Source | https://github.com/ArcaAI/project-hope/issues/66 (NeenaPanicker, 2026-10-13, labels `bug`, `Playground`; assignee dohuta; board status Backlog) |
| Severity | High. A live session dies mid-consultation and the clinician must start a new one; audio captured after the drop is lost |
| Related | BUG-036 (close stream session 404), BUG-042 (stale STREAMING jobs; a dropped session can strand its job row), TASK-985 (realtime review, reconnect/resume), TASK-754 (WS session ownership), TASK-450 (stream ticket tenant binding), TASK-456 (finalize reaper), TASK-467 (WS control-frame classification) |

## Requirement Analysis
Reported steps: Admin Console, Playground > Live Transcription > **Streaming session**; Transcription agent = **Tenant default**; Language = **English**; start the session and stream live microphone audio for about one minute. Environment: Windows 11, web client. Reproducibility: "intermittent to frequent" (not deterministic).

Expected: an uninterrupted WebSocket for the whole consultation, with the session token refreshed automatically without dropping the stream. Actual: error card "Session error: Live session expired or unauthorized — reconnect mints a fresh ticket; if it keeps failing, start a new session."; header shows `Live transcript · WS ?sessionId&ticket [Closed]`, footer "Session closed".

Screenshot: https://github.com/user-attachments/assets/75afc1df-aa2e-4f08-994b-9d9bdeaf8d3c

Comments on the issue: none at the time of reading. No session id, timestamp or tenant is given, so server logs cannot yet be correlated.

## Current State Evaluation
- The error string is a constant, not a diagnosis. `GENERIC_AUTH_COPY` (`apps/admin-console/src/features/playground-live-transcription/api/use-live-stt-session.ts:60`) is set in two places: when the initial `client.connect` rejects (`:456-466`, handshake failure) AND when reconnection is exhausted (`client.onReconnectFailed`, `:420-434`). The reconnect client is configured with `maxAttempts: 5`, base delay 1 s, max 15 s (`:373-378`). So ANY cause of a drop that the client cannot recover from within ~5 attempts (network blip, laptop sleep, gateway restart, session reaped, ticket refresh failing) ends as this same "expired or unauthorized" card. The wording is therefore misleading for non-auth causes. The gateway's handshake failures are also deliberately one code, 4401, with no cause (`apps/api/src/modules/streaming/stt-ws.gateway.ts:55-74`).
- Reconnect mints a fresh ticket through `refreshTicket` -> `refreshStreamTicket(sessionId)` (`use-live-stt-session.ts:379-383`; `api/client.ts:30-32`, `POST .../stream/session/:id/refresh-ticket`). Tickets are single-use with a 30 s TTL (`apps/api/src/modules/auth/stream-ticket.service.ts:11`, `:25`, `:87`). The refresh route is tenant-owned and returns 404 on a closed session (`apps/api/src/common/tenant-owned-resource.decorator.ts:61`), so a refresh after the session was reaped fails and the client cannot reconnect.
- The gateway keeps a transient-drop session for a resume grace window and then finalizes it (`stt-ws.gateway.ts:197-208`, `WS_RESUME_GRACE_MS`, governed by `sttStreaming.resumeGraceMs`). It also pings live sockets and terminates ones that miss pongs (TASK-985 M-47, `stt-ws.gateway.ts:654-705`); a socket terminated this way goes into the grace window and "can reconnect onto the same session". STT has its own idle reaper (300 s per the comment at `:661`).
- Supersede path: a resume by the session's owner on another socket closes the old one with 4409 (`stt-ws.gateway.ts:75`, `:94`). If the client reconnect logic or two browser tabs fight over one session, the loser sees a closed socket. Unverified for this report.
- Not yet known: the actual first close code and reason on the reporter's socket. The client collapses them (`onDisconnect` only sets status `reconnecting`, `use-live-stt-session.ts:396-400`; the close code is not surfaced).
- A one-minute interval is suggestive but not proven: it is longer than the 30 s ticket TTL (so a reconnect always needs a refreshed ticket), and shorter than the 300 s STT idle reaper.

## Owner Decisions
- **OD-1 (approved 2026-10-31 by Tap Huynh):** fix the ROOT CAUSE of the mid-session "expired"/"unauthorized" drops, and KEEP the explicit "start a new session" step once reconnects are exhausted. No silent auto-replacement session.
- **OD-2 (owner decision, 2026-10-31, relayed by the orchestrator):** the client reconnect policy (attempts, base delay, cap) and the resume grace window become GOVERNED configuration on the standard tenant → SYSTEM cascade (settings-registry descriptors; SYSTEM defaults 5 / 1 s / 15 s / 15 s). The gateway resolves the policy for the request tenant and returns it on the stream-session CREATE response as an additive optional field; the console hook uses it, and falls back to ONE documented compat constant against an older gateway. The SDK must not abandon a reconnect episode on a transient `refreshTicket` failure, nor fire `onReconnectFailed` after an intentional disconnect.

- **OD-3 (orchestrator under owner delegation, 2026-10-31, wave-2 review):**
  (a) `sttStreaming.resumeGraceMs` returns to PLATFORM-only (`maxScope: 'system'`, `globalOnly: true`): it holds GPU slots shared across tenants, so it is not a tenant preference. This supersedes the grace half of OD-2.
  (b) The three `sttStreaming.clientReconnect*` keys stay tenant-scoped with real bounds: `maxAttempts` 1..10, `baseDelayMs` 250..10 000, `maxDelayMs` from `baseDelayMs` up to 30 000; every timer value below 2^31-1 ms. `TENANT_OVERRIDE_CLAMPS` was checked and is NOT the mechanism: it only stops a tenant LOOSENING the platform value in one direction (rate limits, lifetimes); these need absolute bounds a tenant may move within both ways. The bounds live once in `@arcaai/types` (`STT_RECONNECT_POLICY_BOUNDS`, `clampSttReconnectPolicy`, `sttReconnectPolicyProblem`), used by the descriptor validators, the gateway resolver, the SDK and the console.
  (c) The console hook and the SDK clamp served values to those bounds (defense in depth).
  (d) The client's reconnect budget fits inside the served `resumeGraceMs`: no attempt starts at or after the window (SDK `maxEpisodeMs`). With the default policy (attempts at 1, 3, 7, 15, 30 s) and a 15 s window, attempts 4 and 5 never start.

## Root Cause (2026-10-31, proven by test)
Loki was not reachable from this lane (Grafana answered HTTP 530), so the cause is proven from code and pinned by a failing test, not from the reporter's logs.

A momentary connectivity loss is fatal even though the gateway keeps the session resumable for 15 s:
1. Any socket drop starts the SDK reconnect loop. Before each attempt the SDK awaits the `refreshTicket` callback; if it THROWS, the SDK aborts the WHOLE reconnect episode on that attempt and fires `onReconnectFailed` (`packages/agentic-sdk-v2/src/core/SttWebSocketClient.ts:1085-1099`, D-18). It never consumes the rest of its 5-attempt budget.
2. The console's callback made exactly ONE refresh call and let any failure propagate (`apps/admin-console/src/features/playground-live-transcription/api/use-live-stt-session.ts:379-383`). The first attempt fires ~1-1.5 s after the drop. If the network is still down then (Wi-Fi roam, VPN hiccup, laptop network switch, a Cloudflare tunnel 502/503), the fetch throws, and the session is declared dead after one try.
3. `onReconnectFailed` then always showed `GENERIC_AUTH_COPY` ("expired or unauthorized"), so a network blip was reported as an auth failure (`use-live-stt-session.ts:419-433`).

Meanwhile the gateway held the session for the resume grace window (`sttStreaming.resumeGraceMs`, default 15 000 ms, `stt-ws.gateway.ts:1937-1939`): a refresh retried a few seconds later would have succeeded and the socket would have rebound onto the same session (`rebindSession`, `stt-ws.gateway.ts:1383`).

Ruled out:
- **The 30 s ticket TTL** (`stream-ticket.service.ts:25`). The SDK mints the ticket immediately before each connect (`SttWebSocketClient.ts:1087-1103`) and the connect times out at 10 s, so a ticket is always redeemed well inside 30 s. No TTL change is needed.
- **Gateway auth on reconnect.** `handleConnection` consumes the fresh ticket, checks scope, tenant binding and owner (`stt-ws.gateway.ts:948-1007`) and rebinds within the grace window (`:1094-1098`). This is correct; a regression guard now pins that another tenant's, another user's, or an expired ticket is still refused on a reconnect into a live grace window.
- **Refresh-ticket route.** A 404 there means the session was finalized (grace expired) or is not the caller's (404-over-403, `tenant-owned-resource.decorator.ts`). That is a correct, definitive answer; the client now treats it as terminal instead of retrying.

Why "about a minute" in the report remains unproven: the originating drop is environmental (network, proxy). The keepalive (ping every 20 s, terminate after 2 misses, `stt-ws.gateway.ts:654-705`) can terminate a socket whose uplink is congested at 40-60 s, which would fit; but that path is designed to be resumable, and is resumable after this fix.

## Implementation Plan (2026-10-31)
Acceptance criteria:
- AC-1: a refresh-ticket call that fails TRANSIENTLY (network error, 408, 429, 5xx) is retried on the reconnect backoff schedule, so a short outage inside the resume window recovers the SAME session.
- AC-2: a DEFINITIVE refusal (401, 403, 404) is not retried; the reconnect ends at once.
- AC-3: after reconnects are exhausted the error copy names the real cause (session ended on the server / connection lost / auth), and always tells the user to start a new session (OD-1). No automatic replacement session.
- AC-4: a stop() during a refresh retry ends the retry (no hot loop after the user stopped).
- AC-5: tenant isolation unchanged: a reconnect into a live grace window with another tenant's, another user's or an expired ticket is refused with 4401 and the session is not rebound.

Test list (TDD):
1. `use-live-stt-session.test.tsx` — refreshTicket retries a 503 and a network error, then returns the fresh ticket (RED today: rejects on the first failure).
2. same — refreshTicket does NOT retry a 404; it rejects after one call.
3. same — exhausted reconnect after a 404 refresh shows the "session ended" copy with the start-a-new-session step.
4. same — exhausted reconnect after transient refresh failures shows the "connection lost" copy.
5. same — stop() while a refresh is backing off ends the retry.
6. existing exhaustion tests keep the generic auth copy when no refresh failure was seen (4401 path).
7. `stt-ws.gateway.reconnect-auth.bug066.test.ts` — reconnect into a grace-window session with (a) another tenant's ticket, (b) another user's ticket, (c) an expired/consumed ticket: 4401, session not rebound, grace timer still running.

Test-impact map:
| Changed file | Tests |
|---|---|
| `apps/admin-console/src/features/playground-live-transcription/api/use-live-stt-session.ts` | `api/__tests__/use-live-stt-session.test.tsx`; the page tests that render the hook through mocks are unaffected (no export changed) |
| `apps/api/src/modules/streaming/__tests__/stt-ws.gateway.reconnect-auth.bug066.test.ts` (new, test only) | itself |

No SDK, public route or contract change. The retry reuses the reconnect policy this hook already hands the SDK (5 attempts, 1 s base, 15 s cap) rather than adding a new knob.

## Root Cause (original hypotheses, 2026-10-30)
Unproven at the time. The reported failure is the terminal state after reconnect attempts are exhausted; the originating disconnect is unknown. Ranked hypotheses:
1. A socket drop (network, proxy idle timeout, or gateway keepalive termination) followed by a failed reconnect because the ticket refresh or handshake is refused (session already finalized or reaped, ownership/tenant claim mismatch, or the 30 s ticket expiring before the reconnect connects). Confidence: medium that it is in this family.
2. The browser or an intermediary (the Cloudflare tunnel in front of the gateway, see rule 09) closing an idle or long-lived WebSocket at about a minute. Confidence: low; unverified, needs the close code and Loki lines for the gateway.
3. Genuine auth expiry of the user JWT (about a minute is too short for the normal token TTL, so unlikely). Confidence: low.

## Implementation Plan
Step 0 (diagnosis, before code): ask the reporter for the time of failure and tenant, then read the gateway logs for that window (`stt-ws.gateway.ts` close reasons, resume grace expiry, supersede) via Loki, and check the STT session state. Do not mutate the cluster.

TDD tests first (apps/admin-console, vitest; `use-live-stt-session.test.tsx` already covers handshake and reconnect-exhausted cases at `:308`, `:431`, `:484`):
1. Reconnect exhausted after a non-auth close (simulate close code 1006): the error copy is the NETWORK copy ("Connection lost"), not "expired or unauthorized". Fails today.
2. Reconnect where `refreshTicket` resolves and the new socket opens within the grace window: status returns to `streaming`, finals continue, no error card (regression guard for the happy path).
3. Close code 4401 on reconnect keeps the auth copy.
4. Surface the last close code in the error state (for support).

Backend tests (apps/api) only if step 0 shows a gateway defect, for example: a socket terminated by keepalive resumes onto the same session inside the grace window with a refreshed ticket.

File order:
1. `apps/admin-console/src/features/playground-live-transcription/api/use-live-stt-session.ts` (distinguish causes; expose last close code).
2. Gateway or ticket changes only if step 0 requires them (`apps/api/src/modules/streaming/stt-ws.gateway.ts`).

Verification: `pnpm --filter @arcaai/admin-console test`, lint, then a live 5 minute English session with the tenant default agent, plus a deliberate network drop of 10 s to exercise resume.

## Risks / Open Questions (owner)
- Is this the same family as BUG-036 / BUG-042 (sessions removed by STT or the gateway while the client still thinks they are live)? A dropped session also leaves a STREAMING `TranscriptionJob` row until a sweeper exists (BUG-042).
- OD-1: should the client auto-start a replacement session after exhausted reconnects (data continuity) or keep the explicit "start a new session" step?
- Tickets are 30 s single-use; if the refresh round trip plus connect exceeds that on a slow link, reconnect fails. Is 30 s enough for Windows laptops on poor networks?
- Reproducibility is intermittent; need the reporter's network and browser, and whether other testers hit it.

## Implementation Summary (2026-10-31, branch `agent/bug-066-stream-session-drop-dc7e39`)
Files changed:
- `apps/admin-console/src/features/playground-live-transcription/api/use-live-stt-session.ts` — `refreshTicketWithRetry`: a transient refresh failure (network error, 408, 429, 5xx) is retried on the reconnect backoff (`RECONNECT_POLICY`, the same 5 / 1 s / 15 s the SDK is given); 401/403/404 end it at once; a stop() or new start ends it. Exhaustion copy now names the cause: `SESSION_ENDED_COPY` (refresh 404), `CONNECTION_LOST_COPY` (transient failures ran out), `GENERIC_AUTH_COPY` otherwise (e.g. a 4401 on the reconnect handshake). Every copy keeps the explicit "start a new session" step (OD-1).
- `.../api/__tests__/use-live-stt-session.test.tsx` — five BUG-066 cases (test list 1-5).
- `apps/api/src/modules/streaming/__tests__/stt-ws.gateway.reconnect-auth.bug066.test.ts` (new) — test list 7. Passes on the unchanged gateway: it is a guard that tenant/owner/expiry checks hold on a reconnect into a live grace window.
- No change to the gateway, the ticket service, the SDK, any route or contract.

Evidence:
- RED (before the fix): `AssertionError: promise rejected "TypeError: Failed to fetch" instead of resolving`; `expected 'Live session expired or unauthorized …' to match /ended/i`; `expected [ { …(3) } ] to have a length of 5 but got 1` — `Tests 3 failed | 15 passed (18)`.
- GREEN: `use-live-stt-session.test.tsx` 18/18; `vitest related` (admin-console) `Test Files 3 passed (3)`, `Tests 47 passed (47)`; gateway guard `Tests 5 passed (5)`.
- `pnpm --filter @arcaai/admin-console typecheck` and `lint` exit 0; `pnpm --filter @arcaai/api typecheck` exit 0, `lint` exit 0 (77 pre-existing warnings, none in changed files).

E2E specs for the orchestrator's close gate (not run in this lane): `apps/api/tests/e2e/streaming-ticket-refresh.spec.ts`, `apps/api/tests/e2e/stt-session-cross-tenant.spec.ts`.

Open items:
- The client reconnect policy (5 attempts, 1 s base, 15 s cap) is still a client literal, now named once. Making it governed configuration needs the gateway to publish it (or `sttStreaming.resumeGraceMs`) on the session-create response: a contract change, deferred to the owner.
- SDK defense in depth (separate ticket, needs an SDK release): `SttWebSocketClient` should not abandon the whole reconnect episode on the first `refreshTicket` throw (`SttWebSocketClient.ts:1090-1099`); every other SDK consumer has the same exposure.
- Manual verification still owed: a live session with a deliberate 5-10 s network drop resumes the same session; a drop longer than the 15 s resume window ends with the "session ended" copy.

## Wave 2 — OD-2 configurable policy + SDK defense in depth (2026-10-31)
Files changed:
- `packages/applications/src/services/settings-registry/descriptors/stt-gateway.descriptors.ts` — three new keys `sttStreaming.clientReconnectMaxAttempts` (5), `…BaseDelayMs` (1000), `…MaxDelayMs` (15000): `global-kv`, `maxScope: 'tenant'`, not `globalOnly`, `open-to-default`, positive-integer `validate`. `sttStreaming.resumeGraceMs` moved from platform-only to `maxScope: 'tenant'` (default unchanged, 15000; its deprecated env seed still applies, below any stored row).
- `packages/applications/src/services/stt/streaming/stt-reconnect-policy.ts` (new) — `resolveSttReconnectPolicy(tenantSettings, tenantId)`: tenant row → SYSTEM row → code default per field; an unusable stored value falls to the code default; the cap is raised to the base if below it. Exported through `stt/streaming/index.ts`.
- `apps/api/src/modules/streaming/transcription-job.controller.ts` + `dto/transcription-job.dto.ts` — `StreamSessionResponse.reconnectPolicy?: StreamReconnectPolicyResponse { maxAttempts, baseDelayMs, maxDelayMs, resumeGraceMs }`, resolved for the request tenant; omitted when `TenantSettingsService` is not wired (no fabricated policy).
- `apps/api/src/modules/streaming/stt-ws.gateway.ts` — the grace timer resolves the window for the SESSION's tenant through the same resolver; only with no stored row anywhere does it fall back to the deprecated env seed / code default.
- `packages/agentic-sdk-v2/src/core/SttWebSocketClient.ts` — a transient `refreshTicket` failure spends that attempt and the next attempt retries (same budget); a definitive one (new option `isFatalRefreshError`, default `status` 401/403/404) ends the episode; `fireReconnectFailed` is a no-op after an intentional disconnect; a refresh that settles after `disconnect()` opens no socket and reports nothing. Changeset `.changeset/bug-066-reconnect-refresh-retry.md` (`@arcaai/vox` minor).
- `apps/admin-console/.../use-live-stt-session.ts` + `types.ts` — the SDK budget comes from `created.reconnectPolicy ?? COMPAT_RECONNECT_POLICY` (documented compat set for an older gateway). The hook's own retry loop and backoff budget (wave-1 review fix) are REMOVED: the SDK now owns the one retry loop, under the served policy. The hook makes one refresh per attempt, keeps the per-session failure kind for the exhaustion copy, and keeps the client/session guards on `onReconnectFailed`.

Design note: the wave-1 rule "no refresh starts after the resume window" is now carried by the gateway's answer, not a client clock. Once the window expires the session is finalized and the refresh gets a definitive 404, which ends the episode at once with the "session ended" copy. The window itself is served to the client in `reconnectPolicy.resumeGraceMs`.

Evidence (RED before each fix):
- applications: `Cannot find module '../stt-reconnect-policy'`.
- api gateway: `expected "vi.fn()" to be called with arguments: [ 'sttStreaming.resumeGraceMs', …(1) ]`; controller: `expected undefined to deeply equal { maxAttempts: 5, …(3) }`, `expected undefined to be defined`.
- SDK: `Tests 6 failed | 4 passed` in "fresh ticket on reconnect" (e.g. `expected "vi.fn()" to be called 2 times, but got 1 times`).
- console (new tests run against the wave-1 hook): `expected { enabled: true, maxAttempts: 5, …(3) } to match object { enabled: true, maxAttempts: 9, …(2) }`, `Failed Tests 7`.

Gate ② (GREEN): `vitest related` — applications `Test Files 993 passed`, `Tests 12627 passed`; agentic-sdk-v2 `28 passed`, `338 passed`; admin-console `3 passed`, `52 passed`; api `37 passed | 2 skipped`, `446 passed | 4 skipped`. Typecheck exit 0 for api, applications, admin-console, vox. Lint exit 0 for all four; no finding in a changed file (the remaining warnings are on older lines).

Artifacts to regenerate after merge (orchestrator; not committed here): `apps/api/route-manifest.json` (`pnpm api:route-manifest`), `openapi.json` (`pnpm api:openapi`), the portal (`pnpm api:portal`), `packages/vox-node` admin (`pnpm --filter @arcaai/vox-node gen:admin`). Only the response schema changed (`StreamSessionResponse.reconnectPolicy`, new `StreamReconnectPolicyResponse`); no route was added. SDK release: `pnpm changeset:version` (moves the fixed group, with the other pending changesets). No DB migration.

## Change History

- 2026-10-31: stage-③ fix. `settings-catalog.controller.test.ts` › "a tenant admin sees no … Service Runtime keys" failed because the three tenant-scope `sttStreaming.clientReconnect*` descriptors used `category: 'Service Runtime'`, a platform-only category in the tenant catalog. They now use the existing `'STT Streaming'` category (categories are free strings; no house list to extend); `resumeGraceMs` stays platform-only in `Service Runtime`. That test is unchanged. New guards in `stt-reconnect-policy.bug066.test.ts`: the three keys are tenant-visible under `STT Streaming`, and no tenant-visible key sits in `Service Runtime` (RED `Failed Tests 4`). GREEN: api `src/modules/settings-catalog` 9 files / 57 tests; api bug066 13/13; applications `vitest related` 993 passed + 1 failed: the unrelated timing test `ai-model-download.processor.task1023` › J2 (`expected 128 to be less than 100`) under full-suite load, which passes 3/3 run alone; applications and api typecheck/lint exit 0, no finding in changed files.
- 2026-10-31: wave-2 review fixes (OD-3). (1) SDK `isDefinitiveRefusal` also reads `AgenticError` (`context.status`, or code `NOT_FOUND`/`FORBIDDEN`/`AUTHENTICATION_ERROR`): the SDK's own refresh path (`StreamingSessionManager.refreshTicket` → `AgenticClient`) throws that shape, so a 404 retried all attempts before. Tests throw real `AgenticError`s. (2) Resume grace platform-only again; client keys bounded at write (validator), resolution (gateway clamp), SDK (`applyReconnectPolicy`, wired from `onSessionCreated` in `PluginManager`) and console (`clampSttReconnectPolicy`). (3) SDK `maxEpisodeMs` restores the wave-1 rule that no attempt starts after the window; the console passes `resumeGraceMs`. Response shape unchanged from wave 2 (same four `reconnectPolicy` fields), so no API artifact regeneration is needed beyond what was done. RED: SDK `Tests 6 failed | 13 passed` (e.g. real `AgenticError NOT_FOUND` retried); applications `Failed Tests 8` (`expected 'tenant' to be 'system'`); console `Failed Tests 3`; PluginManager `1 failed`. GREEN: `vitest related` types 1/17, applications 994/12639, agentic-sdk-v2 141/2005, admin-console 3/54, api 35 (+2 skipped)/430 (+4 skipped); typecheck exit 0 for types, api, applications, admin-console, vox; lint exit 0 for api, applications, admin-console, vox with no finding in a changed file (`@arcaai/types` has no lint script).

- 2026-10-31: (orchestrator request, for BUG-069 lane A) `OpenSessionInput.previousConsultationIds?: string[]` added to `@arcaai/vox`, forwarded unchanged on the open body when set and absent when not (`sessionUtils.test.ts`); noted in the same changeset. RED: `TS2561 … 'previousConsultationIds' does not exist in type 'OpenSessionInput'`. GREEN: `vitest related` 131 files / 1753 tests; vox typecheck and lint exit 0.
- 2026-10-31: wave 2 — OD-2 recorded; reconnect policy + resume grace governed (tenant → SYSTEM) and served on stream-session create; SDK retries transient refresh failures and stays silent after an intentional disconnect; hook uses the served policy with a compat fallback.

- 2026-10-31: review fix (HIGH race, found after merge 862e2d135). The SDK fires `onReconnectFailed` even after an intentional disconnect when its reconnect callback is already running, so a stop() during the refresh backoff later showed an error, and after a new start it tore down the NEW session (socket, mic, gateway DELETE). Now: the handler is bound to the client and session it was registered for and returns early otherwise (or while stopping/idle), DELETEs only its own session id; the backoff sleep is aborted on stop / unmount / new start; the refresh failure kind is held per session; the retry stops before an attempt would start past the 15 s resume window (`REFRESH_RETRY_BUDGET_MS` = `maxDelayMs` minus the SDK's max first backoff; refreshes at 0, 1, 3, 7 s). RED: `expected 'error' to be 'idle'`, `expected 'error' to be 'streaming'`, `expected 16500 to be less than 15000`. GREEN: hook suite 21/21; `vitest related` 3 files / 50 tests; admin-console typecheck and lint exit 0.

- 2026-10-31: OD-1 recorded (Tap Huynh). Root cause proven: one failed ticket refresh ended the reconnect episode. Client fix + tenancy regression guard; status Review.

- 2026-10-30: created from GitHub issue #66 (read-only investigation).
- Stage ③ on `dev-2.3` after merges `6f12fdfa5`…`be8ee079a` (orchestrator, 2026-10-31): `turbo run build lint typecheck --filter=...[190db93c3]` 28/28 and `...[3cced692f]` 24/24 green; `turbo run test` (ui excluded per owner directive) — `@arcaai/api` 476 passed, `@arcaai/applications` 1671 passed + 1 PRE-EXISTING failure (`turn-contract.e2e-r20.task1092-w6b`, imports none of the merged files; template library changed by TASK-1102/1106 on 2026-10-30), `@arcaai/database` 2 PRE-EXISTING failures (tenant-scope allow-list 102≠100; `lm-studio` seed URL is localhost; inputs untouched by the merge), `@arcaai/admin-console` load-sensitive axe/timeout failures on unrelated screens that pass in isolation (changed-file related tests 207/207); `pytest apps/stt/tests` 4444 passed; `pytest apps/guardrail` 1224 passed; opus correctness + security review findings fixed in the review-fix merges. e2e NOT RUN: `streaming-ticket-refresh.spec.ts` and `stt-session-cross-tenant.spec.ts` need the test stack, whose init containers (vault-init, qdrant-init, temporal-admin-tools) fail with `Operation not permitted` reading bind-mounted repo scripts (host macOS privacy block on ~/Desktop for Docker). Live 5-10 s network-drop check still owed.
- 2026-10-31: e2e RUN on `dev-2.3` @ `50fb129c4` (orchestrator), after Docker Desktop got Full Disk Access so the test-stack init containers could read their bind-mounted scripts: `RESET_DB=false STREAM_E2E_AGENT_SLUG=realtime-transcription npx dotenv -e .env.test -- npx playwright test streaming-ticket-refresh stt-session-cross-tenant` → `14 passed (3.4s)`, live test gateway :8968 + STT :8961. Without the override the two live-session refresh tests SKIP: `tests/helpers/streaming.helper.ts:70` still defaults to `example-transcription`, which TASK-930 replaced with `realtime-transcription` (gateway answers 404 Agent not found). That stale default was already there before this ticket. Live 5-10 s network-drop check still owed.
- 2026-10-31: stage ③ on `dev-2.3` @ `d24620ad0` (orchestrator, wave 2 + review fixes, artifacts regenerated in `b5c1cfa95`, no drift after the fix round): `turbo build lint typecheck` 34/34; `turbo test` (ui excluded) — api 477, applications 1678, database 140, domains 206, types 17, utils 6, vox-node 66, vox 248 files green; admin-console 666/667, the one failure (`settings-registry-screen`) is a load flake that passes 44/44 alone, twice; `pytest apps/stt/tests` 4473 passed. e2e (live test gateway :8968 + STT :8961 + harness :8966, full suite): 1520 passed, 67 skipped, 4 failed, all unrelated to this ticket: two need the text/LLM service the test stack does not run (503 `GATEWAY.DOWNSTREAM_UNAVAILABLE`), and two are stale specs (`task-635` sends a random `sttSessionId`, refused since TASK-1045 with 409 `STT_SESSION_NOT_ACTIVE`; `workflow-run-live-audio-cross-tenant` compares 404 messages that embed different ids). All 16 streaming tests passed, including `streaming-resume-after-drop`, now unskipped. Opus correctness + security review findings fixed in the wave-2 review-fix merges.

- 2026-10-31 — TASK-1112 cluster e2e (dev-505fa361): PASS — resume within grace, finalize at exactly 15 s past it; SDK retries transient refreshes.
- 2026-11-05: Re-verified on `ddcbf4dce`, ArcaAI UAT, raw WebSocket: resume inside grace and finalize past grace both PASS. See `evidence/reverify-2026-11-05/`.

# BUG-101: Playground hits the wrong inference endpoint

| Field | Value |
|---|---|
| Status | Review (root cause confirmed from the build log; awaiting a decision on the fix) |
| Type | bugfix (build-time configuration) |
| Tier | Major if the runtime fix is chosen (infra/deploy risk flag); the rebuild alone is Trivial |
| Source | https://github.com/ArcaAI/project-hope/issues/101 |
| Reporter | akbwork |

## Requirement Analysis

On an on-prem deployment of `project-vox-admin-console:2610.23-sha-5aeb64cc`, with `API_URL` and `NEXT_PUBLIC_API_HOST` both set to `http://192.168.112.6:32458`, Live Transcription and Consultation Scribe do not reach the local API. The reporter asks whether the URL is hardcoded at Docker build time.

**Answer: yes.** It is fixed at build time in the console's browser bundle, not in the backend. This image carries `https://api-dev.taphuynh.dev`, our dev cluster gateway.

Acceptance criteria for a fix:

- Given a console deployed on-prem, when Live Transcription or Consultation Scribe starts, then the browser opens its WebSocket to the on-prem gateway.
- Given the same image in two environments, when each sets its own gateway host, then each browser uses its own host (runtime option only).

## Current State Evaluation

### Root cause (confirmed)

The console has two routes to the gateway, configured separately:

| Traffic | Path | Host comes from | Read at |
|---|---|---|---|
| REST | browser → `/api/hope/*` BFF → gateway | `API_URL` (`apps/admin-console/src/server/gateway.ts:7`) | runtime, so the on-prem value works |
| WebSocket and SSE | browser → gateway directly | `publicEnv.apiHost` (`apps/admin-console/src/config/public-env.ts:12`) | build time, inlined into the client bundle |

1. `NEXT_PUBLIC_API_HOST` is a Docker build `ARG` (`apps/admin-console/Dockerfile:57-58`). Setting it on the running container has no effect on the bundle.
2. A `dev` pipeline pins the value: `CONSOLE_GATEWAY_HOST: "https://api-dev.taphuynh.dev"` (`.gitlab/ci/build.yml:213-214`, `:221`; the same at `5aeb64cc`).
3. Pipeline #1524, job 26388 (`build-admin-console`, `dev-2.2`, `5aeb64cc`) logged `gateway host baked into the console bundle — https://api-dev.taphuynh.dev` and tagged `dev-5aeb64cc sha-5aeb64cc`.
4. Both features use that value for the audio socket:
   - Live Transcription: `apps/admin-console/src/features/playground-live-transcription/api/use-live-stt-session.ts:518`.
   - Consultation Scribe: `apps/admin-console/src/features/playground-consultation/components/consultation-demo-screen.tsx:233`, used by `packages/agentic-sdk-v2/src/core/StreamingSessionManager.ts:180`.
5. The gateway returns only a path (`/ws/stt/stream`, `apps/api/src/modules/streaming/transcription-job.controller.ts:1200`), so the host is entirely the console's choice.

This is not model or provider resolution. The failure comes before any inference routing, so TASK-1150 and BUG-1149 are not involved. The internal `dev` pipeline image was never portable to another environment.

### Also affected (same `publicEnv.apiHost`, by code reading)

- `apps/admin-console/src/shared/streams/use-event-stream.ts:54` (shared SSE)
- `apps/admin-console/src/features/consultations/live/live-stream.ts:92`
- `apps/admin-console/src/shared/sandbox/api/use-run-trace-stream.ts:48`
- `apps/admin-console/src/shared/sandbox/api/use-sandbox-recording.ts:189`

### Confirmed versus suspected

| Claim | State |
|---|---|
| Image built from `5aeb64cc` in CI has `api-dev.taphuynh.dev` baked in | Confirmed (job log) |
| Runtime `NEXT_PUBLIC_API_HOST` cannot change the bundle | Confirmed (code; `hope-v2-deployment/docs/deployment-runbook.md:1057` documents it) |
| The on-prem image is that CI image, retagged | Suspected: the sha matches, and `docs/operations/image-download/README.md:5` records fetching `5aeb64cc`. The bundle itself was not inspected |
| The browser calls `api-dev.taphuynh.dev` on-prem | Suspected: follows from the above; no reporter network trace |
| The socket then fails, because a ticket minted by the on-prem gateway is unknown to the dev gateway | Suspected, not traced |

### Security note (suspected, needs a look)

The on-prem browser sends the session id, single-use ticket and tenant id in the socket URL to a host outside the customer's network (`apps/admin-console/src/features/playground-live-transcription/api/client.ts:45-49`). If the socket is rejected, no audio should leave, but that was not verified. If a customer on-prem network must not reach outside, this matters beyond the failed feature.

## Implementation Plan (proposed, not approved)

**Step 1, unblock on-prem (no code change).** Rebuild the console with `--build-arg NEXT_PUBLIC_API_HOST=http://192.168.112.6:32458`, from a non-`dev` pipeline with the variable set, or a manual `docker build`. Verify with a grep of `.next/static` for that host, and of the absence of `api-dev.taphuynh.dev`. The `dev` rule always overrides the variable, so a `dev` pipeline cannot do this.

**Step 2, approved: resolve the gateway origin at runtime.** The server reads a new non-`NEXT_PUBLIC_` env var, `CONSOLE_GATEWAY_ORIGIN`, at request time and passes it to the client. When it is unset, the browser uses its own origin (same-origin, for sites whose ingress routes `/ws` and `/api/v1` to the gateway). One image then serves every environment.

- Layers: `apps/admin-console` (config, root layout, call sites and tests), then the Dockerfile, CI, env descriptors and generated env docs. The deployment repo's env files and runbook check follow separately.
- Risk flags: infra/deploy; env contract. No tenancy, schema or API change.
- Test impact: `use-live-stt-session.test.tsx`, `live-transcription-api.test.ts`, `use-event-stream.test.tsx`, and any other test that mocks `public-env`.
- Risk: the read must stay at request time, or prerendering freezes the value.

**Step 3, approved: log the resolved origin at startup, and add a CI guard** that fails the build if the console bundle contains an environment hostname.

**Step 4, approved, separate work:** audit the other images for build-time environment values.

## Approval

- 2026-11-06, owner ("approve, now go"): OD-1 runtime gateway origin with same-origin default; OD-2 startup log and CI bundle guard. Step 1 (on-prem rebuild) stays with the owner.

## Open Questions

2. Can the reporter confirm the socket host from the browser network tab, or with `grep -rl api-dev.taphuynh.dev .next/static` in the container?
3. Who builds on-prem images, and from which pipeline? The issue's registry and tag are not produced by our CI.
4. Should on-prem browsers ever have been able to reach the dev gateway, and does the ticket exposure above need reporting?

## Implementation Summary

Steps 2 and 3 are done, uncommitted, in worktree `../hope-v2-bug-101` on branch `agent/bug-101-runtime-gateway` (base `de840ad16`).

- `publicEnv.apiHost` now resolves at runtime: `CONSOLE_GATEWAY_ORIGIN`, injected by the root layout, otherwise the page origin. Call sites are unchanged.
- The root layout is `force-dynamic`, so every page renders per request.
- The build arg is gone from the Dockerfile, CI, `services.json` and `turbo.json`. The Dockerfile now fails the build if the bundle contains `taphuynh.dev` or `localhost:8868`.
- A startup log of the resolved origin was added to `apps/admin-console/instrumentation.ts`, but it did NOT appear in three local standalone runs. Step 3 is not finished. The existing `[service-release]` lines from that hook appeared in one earlier run and not in the later ones, so the hook timing needs checking.

Evidence: typecheck, lint, `next build` and `env:sync --check` pass. One build served `{"gatewayOrigin":"http://192.168.112.6:32458"}` and `{"gatewayOrigin":""}` from `/login` by env var alone. The bundle grep found 0 files.

Full console suite: the last full run had 5 failures of 6732, and the failing tests differed between runs. Those files passed alone (226 of 226), so they look load-related, but a clean full run was not achieved.

Not run: a real WebSocket session in a browser, the Docker build itself, e2e.

Required before deploying: every environment must set `CONSOLE_GATEWAY_ORIGIN`, or have an ingress for `/ws` and `/api/v1`. The dev cluster and local `.env.dev` need it, or streams go to the console origin and fail. The deployment repo is not changed.

## Change History

- 2026-11-05: Ticket created from the GitHub issue audit, with a code-reading hypothesis.
- 2026-11-06: Implemented steps 2 and 3 in the worktree, uncommitted.
- 2026-11-06: Owner approved the runtime origin plan (OD-1, OD-2).
- 2026-11-06: Root cause confirmed from pipeline #1524 job 26388: the `dev` pipeline baked `https://api-dev.taphuynh.dev` into the image. Added evidence, affected call sites and fix options.
- 2026-11-06: Owner asked to commit and merge. Commit `7244fcb5f`, merged into `dev-2.3` as `610aeff65`, not pushed. After the merge: typecheck and lint exit 0, `env:sync --check` OK, 183 tests in `src/config`, `src/shared/streams` and `src/features/consultations/live` pass. Still open: startup log does not appear, no clean full console suite run, no browser stream, Docker build or e2e run, `CONSOLE_GATEWAY_ORIGIN` not set in any environment.
- 2026-11-06: Startup log root cause: `instrumentation.ts` sat at `apps/admin-console/` while the app uses `src/app`, and Next.js only loads the hook from `src/` in that layout, so it never ran (the `[service-release]` registration and heartbeat never ran either). Moved to `src/instrumentation.ts`; new `src/__tests__/instrumentation.test.ts` (RED: 3 failed, GREEN: 3 passed) pins the location and the log line. Stale `NEXT_PUBLIC_API_HOST` comment in the generated env sample headers corrected (`scripts/env-sync.mts` and both `.env.sample` files; `env:sync --check` NOT RUN, needs built packages).
- 2026-11-06: Call-site audit of `apps/admin-console`: no other baked-in origin. `NEXT_PUBLIC_*` is absent, every `publicEnv.apiHost` caller is runtime, and the only literals are the `API_URL` default (server, BFF), the `HOPE_API_URL` doc snippets and form placeholders.

## Remaining (deployment repo `hope-v2-deployment`, not edited here)

- Set `CONSOLE_GATEWAY_ORIGIN` on the admin-console Deployment in every environment: dev `https://api-dev.taphuynh.dev`; on-prem `http://192.168.112.6:32458` (or leave unset only if the ingress routes `/ws` and `/api/v1` to the gateway).
- Remove any `NEXT_PUBLIC_API_HOST` and `CONSOLE_GATEWAY_HOST` build arg or env reference; update `docs/deployment-runbook.md:1057`, which still describes a build-time value.
- Cluster QA: console pod log shows `[admin-console] browser gateway origin: ...` and `[service-release]` lines; Live Transcription socket opens to that origin on dev and on-prem.

## Cluster QA (2026-11-07, build dev-734675c8, read-only)

| Check | Result | Evidence |
|---|---|---|
| Runtime config carries the origin | PASS | `curl https://admin.taphuynh.dev/login` serves `__HOPE_RUNTIME_CONFIG__={"gatewayOrigin":"https://api-dev.taphuynh.dev"}` |
| Startup log appears in the pod | PASS | Loki, ns `hope-v2-dev`, pod `hope-admin-console-555857ff96-qqrzw`: `[admin-console] browser gateway origin: https://api-dev.taphuynh.dev` |
| Hook now runs (service-release) | PASS, with a defect | `[service-release] registration rejected 401` every 5 min, as predicted: the gateway guard has no admin-console secret. Non-fatal; needs a gateway-side token (owner decision) |
| Bundle has no baked host | PASS (partial scope) | 11 JS chunks referenced by `/login` contain neither `taphuynh.dev` nor `localhost:8868`; the Dockerfile guard covers all of `.next/static` |
| Live Transcription and Consultation Scribe sockets reach the right gateway | NOT RUN | needs a signed-in session plus microphone audio; I may not enter credentials. The code path reads the same `publicEnv.apiHost` shown above |
| On-prem site | NOT RUN | not reachable from here |

### Cluster QA re-check (2026-11-07, build dev-1d0c6ecb, browser pane, signed in as super_admin working on ArcaAI)

- Live Transcription: PASS. With `getUserMedia` stubbed in-page by a silent synthetic stream (the pane blocks the microphone), Start session opened `wss://api-dev.taphuynh.dev/ws/stt/stream?sessionId=…&ticket=REDACTED&tenantId=…`, the page-level `WebSocket` log recorded `open`, and the UI showed "Live", "WS live", "Streaming live audio". The session was stopped afterwards.
- Consultation Scribe: NOT RUN. `POST /api/hope/consultations/open` for patient `QA-1107-101` returned 404 `HTTP.NOT_FOUND` while "Acting as yourself" under super_admin; the controller documents 404 for a clinician who is not a user of the tenant. Passing needs "Act as" a tenant user (impersonation), which the auto-mode classifier denied (no identity authorised for me). No consultation was created, nothing was impersonated, so nothing to revoke.
- Note for the owner: a super_admin working on a tenant cannot open a consultation without impersonating a clinician. That looks intended, not an #101 defect.


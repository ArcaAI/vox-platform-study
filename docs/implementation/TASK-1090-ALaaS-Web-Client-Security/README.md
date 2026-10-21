# TASK-1090 — ALaaS Web Client Security

**Status:** Blocked (on hold by owner 2026-10-21) · **Type:** bugfix · **Branch:** `dev-2.2` (+ ALaaS `design/web-ui-shadcn-redesign`)
**Origin:** owner review of TASK-1079 / TASK-1080, 2026-10-21.

## Requirement Analysis
ALaaS web-ui security findings (TASK-1080 A2 audit): `VITE_EMR_BEARER_TOKEN` is compiled into the browser bundle (`apps/web_ui/components/RichTextEditor.jsx:10`); `postMessage(..., "*")` to the EMR parent (`services/audioService.js:~105`); `API_KEY` sent from client code (`ClinicalUIPopUp.jsx:~399`, `src/constants`).

## Current State Evaluation
Any user of the page can read the bundled token and key; `*` lets any embedding origin receive EMR status messages (PHI-adjacent).

## Implementation Plan
1. Move EMR calls and API-key-bearing calls server-side (audio-stream-svc BFF route with the user's session), delete the `VITE_*` secret, rotate the exposed token and key. 2. `postMessage` to the configured EMR origin(s) only, and validate `event.origin` on receipt. 3. Add a build check that fails if a secret-looking `VITE_*` var reaches the bundle; gitleaks rule. Best practice: OWASP — no secrets in client code; least-privilege targetOrigin.

## Agent assignment (rule 14 — tier per stage)
| Stage | Agent | Tier / effort |
|---|---|---|
| Design (BFF shape, rotation plan) | `Plan` | opus, medium |
| BFF + client changes | `hope-lane-deep` | sonnet, high |
| Review (security lens) | `hope-reviewer` | opus, medium |

Lane rules: own worktree off `dev-2.2` (sibling dir, node_modules symlinked, never `pnpm install` inside), own test files only, never push, no attribution trailer, no model loads; orchestrator merges and runs `scripts/gate.sh` once after all lanes.

## Implementation Summary
ALaaS worktree `ALaaSv3.0-1090`, branch `task-1090` (from `design/web-ui-shadcn-redesign`), commit `78d3e47` — not pushed, not merged.

**Design (BFF).** There was no user session between `web_ui` and `audio-stream-svc`: every REST call carried the service's static `API_KEY` from the bundle (the consultation WebSocket is unauthenticated by owner decision OD-11).
- `POST /api/v1/web-session` (`@Public`) mints a short-lived token `ws1.<exp>.<nonce>.<HMAC-SHA256>` signed with `WEB_SESSION_SECRET` (TTL `WEB_SESSION_TTL_SECONDS`, default 12 h), only when the request `Origin` is in `CORS_ALLOWED_ORIGINS` + the built-in CORS defaults; no secret = 503, never a fallback. `Cache-Control: no-store`.
- `AppAuthGuard` accepts, in the same `authkey` header, the machine `API_KEY` (server-to-server only) OR a valid, unexpired web-session token.
- `web_ui` awaits `ensureWebSession()` before rendering, refreshes at ~80 % of TTL, and reads the token at call time (`webSessionToken()`) on every request (~100 call sites, 25 files).
- CUSTOM EMR: `POST /api/v1/emr/custom/current-encounter` and `POST /api/v1/emr/custom/case-note` call the EMR with the server-held `EMR_BEARER_TOKEN` and return its raw reply (client parsing unchanged; EMR errors → 502 without upstream detail). Mock mode never reaches an EMR.
- `postMessage` only to `VITE_EMR_PARENT_ORIGINS` (comma-separated exact origins; unset = nothing posted, console-warned once); the window `message` listener drops other origins; service-worker listeners require the page's own origin.
- `config/noSecretEnv.mjs` (Vite plugin, `enforce: 'pre'`) fails `vite` / `vite build` when a VITE_ variable named like TOKEN/SECRET/KEY/PASSWORD/PWD/CREDENTIAL/PRIVATE is set or referenced; a source-scan test pins it.
- Removed: `VITE_API_KEY`, `VITE_EMR_BEARER_TOKEN`, `VITE_EXTERNAL_API`, `VITE_AUDIO_AGENT_USERNAME/PASSWORD` (code, `Dockerfile.ui`, both compose files, Playwright config), `src/emrBaseUrl.js`. `.env.example` placeholders replace real-looking Azure keys.

**Evidence.** jest (auth + emr-providers) 4 suites / 22 tests pass; `node --test` affected set 828/828; `tsc -p tsconfig.json` (web_ui) and `tsc --noEmit -p tsconfig.build.json` (svc) exit 0; `vite build` passes and fails with the plugin message when `VITE_API_KEY` is present. Playwright browser specs were updated (fixtures for the new routes) but NOT run.

**Owner actions.** Rotate: the audio-stream-svc `API_KEY`, the CUSTOM EMR bearer token, and the Azure Speech / Azure Storage keys and Service Bus password that sat in the committed `apps/web_ui/.env.example`. Set on audio-stream-svc: `WEB_SESSION_SECRET` (required), `EMR_BEARER_TOKEN` + `EXTERNAL_API_URL` (already read by the CUSTOM provider), optionally `WEB_SESSION_TTL_SECONDS`, and the UI origin in `CORS_ALLOWED_ORIGINS` if not a default. Set on the UI build: `VITE_EMR_PARENT_ORIGINS`; remove `VITE_API_KEY` from any local/host `.env` (the build now refuses it).

**Residual risk / follow-ups.** The mint proves the request came from an allowed page origin, not who the user is (a non-browser client can forge `Origin`); real user auth needs an EMR-signed launch token. The mmr_agent login (`admin`/`admin` defaults) is still in the bundle — the agent runs on the clinician's machine and needs a pairing design. EMR status messages target `window.parent`, which is the page itself when the EMR opens ALaaS with `window.open` (pre-existing). Several ALaaS docs (`docs/BACKEND_INTEGRATION_CONFIGURATION.md`, `docs/LOCAL_DEV_WITH_HOPE.md`, `docs/hope-integration/04-local-dev-and-verification.md`) still describe `VITE_API_KEY`.

## Change History
- 2026-10-21 — ticket opened from the TASK-1080 owner review.
- 2026-10-21 — lane `task-1090` implemented (ALaaS `78d3e47`): web-session BFF auth, CUSTOM EMR passthrough routes, origin-bound postMessage, no-secret-env build check. Status → Review.
- 2026-10-21 — owner put the ticket on hold; ALaaS merge 53969af reverted (work recoverable from that commit).

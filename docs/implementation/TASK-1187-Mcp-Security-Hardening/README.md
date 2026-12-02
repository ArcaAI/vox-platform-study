# TASK-1187 — Platform MCP server: security hardening (P0 + P1)

| | |
| --- | --- |
| **Status** | Review |
| **Type** | bugfix / security |
| **Tier** | Major — risk flags: authz, PHI/secrets, public tool contract |
| **App** | `apps/mcp` (`@arcaai/mcp`), follows TASK-1186 |

## Requirement Analysis

A review of TASK-1186 found that the HTTP transport hands the configured credential to any caller, that path parameters can escape their action, and that destructive calls and secret-bearing responses reach the agent unguarded. This ticket fixes those (P0) and the hardening items found alongside them (P1).

### Acceptance criteria

| # | Given / When / Then |
| --- | --- |
| AC-1 | Given `MCP_TRANSPORT=http`, when a request to `/mcp` has no valid `Authorization: Bearer`, then the response is 401 and no tool runs. |
| AC-2 | Given HTTP mode, when the `Host` or `Origin` header is not in the allowed list, then the request is rejected (the SDK's DNS-rebinding protection is on). |
| AC-3 | Given `MCP_HOST` is not loopback, when no bearer token is configured, then startup fails with a `ConfigError`. |
| AC-4 | Given a path param of `.`, `..`, an empty string, or one containing `/` or `\` (raw or encoded), when `hope_invoke` fills the path, then it throws `InvokeError`, and the built URL path always equals the template with each segment substituted. |
| AC-5 | Given read-only mode, when a non-GET action is invoked, then it is refused before any gateway call, and the write tool is not registered. |
| AC-6 | Tools carry correct annotations: the read tool `readOnlyHint: true`; the write tool `destructiveHint: true, idempotentHint: false`. |
| AC-7 | Given a gateway response containing secret-named fields (`secret`, `clientSecret`, `apiKey`, `token`, `accessToken`, `password`, `privateKey`, presigned URL signature params), then those values are replaced with `"[redacted]"` in the tool result. |
| AC-8 | Actions on the default deny list (API-key / service-account secret issuance and rotation, storage credentials) are hidden from the catalog unless explicitly allowed. |
| AC-9 | Given a non-loopback `HOPE_API_BASE_URL` with `http://`, then startup fails. |
| AC-10 | Request bodies over 1 MiB get 413. Gateway responses are read with a streaming cap; past the cap the read stops and `truncated: true` is returned. |
| AC-11 | Given N concurrent calls that all need a token, then exactly one token exchange runs. |
| AC-12 | A 401 is retried once only in service-account mode and only after a forced refresh; API-key mode never retries. |
| AC-13 | After any token refresh, if the tenant id changed, or the tier is tenant-admin and the tenant is SYSTEM, the call fails closed and the session refuses further calls. |
| AC-14 | Every gateway fetch has a timeout and honours the MCP request's abort signal. |
| AC-15 | Each invoke writes one stderr audit line `{actionId, method, status, requestId, durationMs}` with no bodies or secrets, and the result includes `requestId`. HTTP handler errors are logged, not swallowed. |

### Out of scope

Per-action schemas, compact list output, structured output, resources/prompts, CI catalog check (P2/P3, a later ticket). Full OAuth 2.1 per-client auth (see OD-1). PHI tagging of actions (P2).

### Assumptions

- The MCP process has no DB or Vault access. Its configuration is deployment bootstrap, so env is the only tier available (see OD-3).
- TASK-1186 has no external consumers yet, so the tool contract can change.

## Open decisions (recommendation first)

- **OD-1 HTTP auth.** (a, recommended) A static bearer token `MCP_HTTP_TOKEN`, compared in constant time, now; per-client OAuth with the gateway as the authorization server in its own ticket. (b) OAuth now.
- **OD-2 Tool split.** (a, recommended) Replace `hope_invoke` with `hope_read` (GET only) and `hope_write` (everything else). (b) Keep `hope_invoke` and only add the annotation.
- **OD-3 Read-only mode / allow-deny lists as env** (`HOPE_MCP_READONLY`, `HOPE_MCP_ALLOW_ACTIONS`, `HOPE_MCP_DENY_ACTIONS`). This is an exception to "minimise env vars", because the process has no DB tier. Recommended: accept, with the default deny list in code.
- **OD-4 Redaction.** (a, recommended) Field-name redaction plus the action deny list. (b) Also redact PHI fields now (needs a PHI field list; deferred to P2).
- **OD-5 API-key scope check.** Trust `HOPE_API_KEY_SCOPES` until the gateway has an introspection route (none found in `route-manifest.json`). Recommended: defer, and state it in the README.

## Approval

2026-11-21, approved by the owner (Tap Huynh) in chat: OD-1a, OD-2a, OD-3 accepted, OD-4a, OD-5 deferred.

Execution note: `apps/mcp` (TASK-1186) is not yet committed, so a worktree off `dev-2.3` would not contain it. The single lane runs in the primary checkout as the only writer instead of in `../hope-v2-task-1187`.

## Implementation Plan

### Test list (Vitest, `apps/mcp/src/__tests__/`)

| File | Covers |
| --- | --- |
| `http.test.ts` (new) | AC-1, AC-2, AC-10 (413), AC-15 (handler error logged) — a real `listenHttp` on port 0 |
| `config.test.ts` (new) | AC-3, AC-9, OD-3 env parsing |
| `runtime.test.ts` | AC-4, AC-5, AC-8, AC-13, AC-15 (result `requestId`) |
| `client.test.ts` (new) | AC-7, AC-10 (stream cap), AC-11, AC-12, AC-14 |
| `server.test.ts` | AC-5 (tool registration), AC-6 |

### Test-impact map

- `server.test.ts`, `runtime.test.ts`: every `hope_invoke` reference changes to `hope_read`/`hope_write` (OD-2a).
- `catalog.test.ts`: action counts change once the deny list hides actions.
- `README.md` (app) and the TASK-1186 README: tool names and env vars.
- `turbo.json#globalEnv`: add `MCP_HTTP_TOKEN`, `MCP_ALLOWED_HOSTS`, `MCP_ALLOWED_ORIGINS`, `HOPE_MCP_READONLY`, `HOPE_MCP_ALLOW_ACTIONS`, `HOPE_MCP_DENY_ACTIONS`, `HOPE_MCP_TIMEOUT_MS`.

### File order and lanes

All changes are in `config.ts`, `http.ts`, `hope/client.ts`, `runtime.ts`, `server.ts` and a new `hope/redact.ts`. These files are tightly coupled, so this is **one lane** (`hope-lane-deep`, opus) in worktree `../hope-v2-task-1187`, branched from `dev-2.3`. Order: config → client (+ redact) → runtime → server → http.

Gate ②: `pnpm --filter @arcaai/mcp test`, `typecheck`, `lint`. Gate ③ (orchestrator, after merge): `pnpm turbo run build lint typecheck test --filter=@arcaai/mcp...`, plus a read-only opus security review of the merged diff.

## Implementation Summary

All 15 acceptance criteria are implemented in `apps/mcp/src` using TDD. A lane agent (opus) wrote a failing test for each one first; the RED lines are listed in its report. An independent opus security review then found four defects plus five lower-severity issues, and all of them were fixed with TDD:
- redaction missed `rawKey` and other names;
- a malformed escape bypassed the path-decode check;
- non-JSON bodies were not redacted;
- truncated text leaked object and array values.

**What changed**
- **Tools:** `hope_invoke` is replaced by `hope_read` (GET only, `readOnlyHint`) and `hope_write` (non-GET, `destructiveHint`). `hope_write` is not registered in read-only mode.
- **HTTP transport:** requires `MCP_HTTP_TOKEN` (at least 32 characters, compared in constant time) on every bind, loopback included. DNS-rebinding protection is on, with Host/Origin allow-lists. Request bodies are capped at 1 MiB.
- **Path parameters:** values whose decoded form contains `.`, `..`, an empty value, `/` or `\` are rejected. Decoding runs until the value is stable, and a malformed escape is rejected. The final URL path is checked against the template.
- **Redaction:** matches normalised secret-like field names, in parsed bodies, non-JSON bodies and truncated text.
- **Deny list:** API-key and webhook secret issuance and rotation, admin password reset, and presigned URLs are denied by default. `HOPE_MCP_ALLOW_ACTIONS` only lifts entries from the default deny list. Ids not in today's catalog are kept in `RESERVED_DENY_ACTIONS`, and a test pins them.
- **Gateway URL:** `http://` to a non-loopback host is refused, and `*.localhost` is not treated as loopback.
- **Gateway calls:** responses are read with a streaming cap. Token refresh is single-flight. A 401 is retried only for service accounts. The tenant is checked on the first token exchange and after every refresh, and a failed check blocks all later calls. Each call has a timeout and passes on the caller's abort signal.
- **Logging:** one stderr audit line per gateway call, and `requestId` in the result. HTTP and tool errors are logged.

**Files:** `apps/mcp/src/{config,http,runtime,server}.ts`, `src/hope/{client,redact}.ts`, `src/__tests__/{config,client,http,runtime,server}.test.ts`, `apps/mcp/README.md`, `turbo.json#globalEnv` (7 env vars), and the new e2e spec `apps/api/tests/e2e/task-1187-mcp-server.spec.ts`.

### Gate evidence (2026-11-21)

- Gate ② `pnpm --filter @arcaai/mcp test` → `Test Files 7 passed (7) / Tests 87 passed (87)`. `typecheck`, `lint` and `build` are clean.
- Gate ③ `pnpm turbo run build lint typecheck test --filter=@arcaai/mcp...` → `Tasks: 4 successful, 4 total`.
- E2E, on the local dev stack started with `pnpm stack:dev -- api` (gateway on 8868). Command: `API_URL=http://localhost:8868/api/v1 RESET_DB=false npx dotenv -e .env.dev -- npx playwright test task-1187-mcp-server --project=api-tests` → `12 passed (1.8s)`. The spec starts real MCP HTTP processes. It covers: bearer 401, a bad Host header, whoami for the three credential setups, a read with its audit line, path traversal (no gateway call), read-only mode and annotations, read/write method separation, a department create/patch/delete with If-Match (missing and stale If-Match both refused), deny-listed actions, tenant-admin seeing no platform actions, and an API key seeing no admin actions.

### Found, not fixed (out of scope)

- **Gateway defect:** a SUPER_ADMIN service account gets 403 on `GET /admin/ai-models`. `UnifiedAuthGuard` sets only the CLS `serviceAccount` (`packages/applications/src/authorization/unified-auth.guard.ts:599`), so `assertPlatformRegistryAdmin(this.requestUser)` (`packages/applications/src/services/ai-model/aiModel.service.ts:1039`) sees null. It is pinned by `test.fail` in the e2e spec; remove the `test.fail` once the defect is fixed.
- **Service-account DTO:** `@IsUUID` rejects the seeded Global tenant id `50000000-…`.
- **Base URL:** a path prefix on `HOPE_API_BASE_URL` is still dropped. This was already true before this ticket.
- **API-key scopes:** still trusted as configured (OD-5).
- **E2E reruns:** the login throttle causes 429 if the spec is rerun within about 60 seconds.


## Change History

| Date | Change |
| --- | --- |
| 2026-11-21 | Implemented. Security-review findings fixed. Gates ②/③ and the dev-stack e2e are green. Status: Review. |
| 2026-11-21 | Plan approved (OD-1a, OD-2a, OD-3, OD-4a, OD-5 deferred). |
| 2026-11-21 | Ticket opened from the TASK-1186 review; plan drafted. |

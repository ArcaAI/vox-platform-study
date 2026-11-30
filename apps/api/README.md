# @arcaai/api — NestJS API gateway

Purpose: the `@arcaai/api` NestJS 11 application. It is the single entry point for every client
(web, mobile, API-key integrator, service account): it terminates HTTP/WebSocket traffic on
port 8868 under the `api/v1` global prefix, enforces auth/tenancy/consent, and proxies or
health-monitors the six downstream Python services (STT, Text, Guardrail, NLP, Harness, TTS).
Business logic lives one layer down in `@arcaai/applications`/`@arcaai/domains` — this app holds
no Prisma access and no domain rules of its own.

Last verified: 2026-11-30 against hope-v2@9454ba28f.

## Port & entry point

| | |
|---|---|
| Port | `8868` (`PORT`; e2e gateway on `8968` under `.env.test`) |
| Gateway entry | `src/main.ts` (`dist/main.js`, started with `--import ./dist/instrumentation.js`) |
| Worker entrypoints (same image) | `src/checkpoint-worker.main.ts` (tenant-checkpoint export/restore queues; `pnpm checkpoint:dev`), `src/model-publisher.main.ts` (`DownloadAiModel` queue; `pnpm publisher:dev`), `src/recording-backfill.main.ts`, `src/recording-cleanup.main.ts` (one-shot, bucket-scoped, destructive with `--apply`) |

## Layout

| Path | What it holds |
|---|---|
| `src/main.ts` | Bootstrap: env load, global prefix, validation pipe, ETag interceptor, session cookie, security headers, and the boot-time audits (below) |
| `src/app.module.ts` | Root module — global guards/interceptors/filters, and the import list for all feature modules |
| `src/modules/` | 87 feature module directories (one per business/admin surface), each `<name>.controller.ts` + `<name>.module.ts` |
| `src/bootstrap/` | The boot-time audit functions `main.ts` runs (route-permission, API-key/service-account scope, consent coverage, OCC coverage, CASL-enforce reachability, WS gateway ownership, JWT-secret placeholder, GenAI content capture) |
| `src/guards/` | `JwtAuthGuard`, `OidcAuthGuard`, `TenantLockGuard`, `OriginTenantBindingGuard`, `PatientConsentGuard` (+ `internal-tenant-lock.guard.ts`) |
| `src/interceptors/` | `ContextInterceptor`, `ExceptionInterceptor`, `MaintenanceInterceptor`, `ImpersonationAuditInterceptor`, `MetricsInterceptor`, `ETagInterceptor` |
| `src/filters/` | `HttpExceptionEnvelopeFilter`, `DataNotFoundExceptionFilter`, `ConsentExceptionFilter` |
| `src/decorators/` | `@RequiresIfMatch()`/`@ExpectedVersion()` (OCC), `@TenantLockExempt()`, `@ApiEndpoint(...)`, `@ApiDeprecated()` |
| `src/common/` | `TenantOwnedResourceSseGuard`/interceptor/decorator (404-over-403 for `@Sse()` routes), `stream-session-tenant-binding.service.ts`, `gateway-http-agent.ts` |
| `src/openapi/` | `tags.ts` (the `@ApiTags` taxonomy), `api-exclude-metadata.ts`, `operation-security.ts` |
| `src/scripts/` | `emit-openapi.ts`, `emit-route-manifest.ts` (the offline generators behind `pnpm api:openapi`/`api:route-manifest`), `cleanup-orphan-consultations.ts` |
| `src/config/` | `env.schema.ts`/`env.descriptors.ts` — the zod-validated env surface read via `apiEnv()`; the bootstrap floor only |
| `src/shared/` | `base-proxy.controller.ts` (currently unused by any controller), `tenant-scope.ts`, `table-export.ts` |
| `tests/{unit,integration,e2e,helpers,setup}/` | Vitest unit/integration specs, Playwright e2e specs (205 `.spec.ts` files, including 42 `*cross-tenant*.spec.ts`), shared fixtures |
| `test/` | Legacy Jest e2e scaffold (`app.e2e-spec.ts`, `jest-e2e.json`) — no script in `package.json` runs it; e2e is Playwright via `tests/e2e/` |
| `route-manifest.json` | Generated authorization oracle — 937 routes |
| `openapi.json` | Generated OpenAPI document |
| `docs/` | Narrative docs — see `docs/README.md` in this directory for what is current |

## Run (dev / test / lint)

| Command | Effect |
|---|---|
| `pnpm api:dev` | `nest start --debug --watch` against this package only (inspector on `API_INSPECT_HOSTPORT`, default `127.0.0.1:9229`) |
| `pnpm api:dev:watch` | Same, plus watches `@arcaai/applications` |
| `pnpm api:build` | `nest build` + `tsc-alias` -> `dist/` |
| `pnpm api:start` | Runs the built `dist/main.js` with OpenTelemetry instrumentation |
| `pnpm api:test` / `api:test:watch` / `api:test:cov` | Vitest unit + integration suites |
| `pnpm api:test:e2e` | Playwright e2e against a **live** gateway on port 8968 (`.env.test`) — start it first with `pnpm test:up:api` |
| `pnpm api:lint` / `api:lint:fix` | ESLint over `{src,tests}` |
| `pnpm api:typecheck` | `tsc --noEmit` |
| `pnpm api:format` / `api:format:check` | Prettier over `apps/api/{src,tests}` |
| `pnpm api:route-manifest` | Build, then emit `route-manifest.json` |
| `pnpm api:openapi` | Build, then emit `openapi.json` |
| `pnpm api:portal` | Join the two into `apps/admin-console/src/server/api-docs/openapi.{admin,business}.json` |
| `pnpm api:openapi:check` / `api:portal:check` | Drift gates for the two artifacts above |
| `pnpm --filter @arcaai/vox-node gen:admin` / `gen:admin:check` | Regenerate/verify the SDK's `hope.admin.*` surface from the same two artifacts |
| `pnpm api:cleanup-orphan-consultations` | Build, then run the orphan-consultation cleanup script |

## Configuration

Bootstrap env only, validated by zod in `src/config/env.schema.ts` (descriptors in `env.descriptors.ts`); `.env.dev` / `.env.test` per `.claude/rules/00-project-context.md`. Everything else (providers, thresholds, prompts, policies) is DB/Vault tier. The process refuses to boot on a missing or placeholder JWT secret.

## API surface (summary)

Every route is under `/api/v1` (except `/metrics`). The authoritative catalogue is `route-manifest.json` / `openapi.json`; the interactive Swagger UI is at `/api/v1/docs` in a running dev instance. Narrative docs: `apps/api/docs/README.md`.

**Global prefix.** `API_GLOBAL_PREFIX = 'api/v1'` (`src/global-prefix.config.ts`). Excluded from
it: `/metrics` only. The v1-compat surface (`TextCompatModule`, `SttCompatModule`, and the
literal `api/smr/*` / `api/stt/*` paths they served) is removed; a controller declaring an
`api/stt` or `api/smr` route anywhere in the tree fails `src/__tests__/compat-removed.test.ts`.

**Guard pipeline, in declaration order** (`app.module.ts`) — order is load-bearing, each guard
depends on state the one before it resolved:

1. `TieredThrottlerGuard` — runs before auth so abusive traffic is rejected before the heavier auth/tenant work.
2. `ClsGuard` — establishes the CLS context.
3. `UnifiedAuthGuard` — deny-by-default JWT / API-key / service-account auth. `@Public()` is the only opt-out.
4. `TenantLockGuard` — while a tenant checkpoint restore holds the tenant, every request in its context is 423 `TENANT_RESTORE_IN_PROGRESS` unless the handler is `@TenantLockExempt()`; fails closed (503) when the lock state is unreadable.
5. `PatientConsentGuard` — consent/ABAC, unconditional, no kill-switch. Must run after auth (needs the resolved tenant/user) and before the OCC guard (a consent denial must never reach it).
6. `TenantOwnedResourceSseGuard` — pre-stream tenant assertion for `@Sse()` routes (closes a cross-tenant leak the ordinary interceptor catches too late for a stream already open).
7. `OriginTenantBindingGuard` — binds a browser `Origin` to its registered tenant; reads the CLS tenant, so it must stay after `UnifiedAuthGuard`.
8. `RequiresIfMatchGuard` — propagates the `@RequiresIfMatch()` marker for the OCC param decorator.

Interceptors run in this order (`app.module.ts`): `MetricsInterceptor`, `RateLimitHeadersInterceptor`,
`ContextInterceptor`, `ExceptionInterceptor`, `MaintenanceInterceptor`,
`ImpersonationAuditInterceptor`, plus the globally-registered `ETagInterceptor` from `main.ts`.
Filters: `HttpExceptionEnvelopeFilter` (catch-all envelope, registered first so the two specific
filters below win), `DataNotFoundExceptionFilter`, `ConsentExceptionFilter`.

**Boot-time audits** (`main.ts`, functions in `src/bootstrap/`) refuse to start the process on
authorization drift rather than let it reach production: every route must carry `@Public()` or a
permission decorator; every API-key-reachable route must declare `@RequiredScopes(...)`;
`/internal/*` routes must sit off the API-key surface; admin controllers must declare no API-key
scopes and must carry `@ForbidApiKey()`; `:patientId` routes must carry a consent decorator; the
service-account surface (a third credential class alongside JWT and API key) must not leak into
either of the other two; WebSocket gateways must be classified for caller ownership; CASL-enforced
pairs must be able to actually produce their denial. One audit (`auditOptimisticConcurrencyCoverage`)
is warn-only by design — it reports versioned PATCH/PUT routes missing `If-Match` without refusing
boot, because closing that gap is a breaking client migration, not startup drift.

**Optimistic concurrency (OCC).** `_version` on an entity becomes a strong `ETag`
(`ETagInterceptor`); the client resends it as `If-Match`; `@RequiresIfMatch()` (missing header ->
428) + `@ExpectedVersion()` (header overrides body) feed `repository.updateWithVersion(...)`;
drift throws `OptimisticConcurrencyException` -> 412.

**Authorization decorators** (from `@arcaai/applications`, re-exported via `src/decorators`):
`@Public`, `@Authorize(['manage', 'Department'])`, `@AuthorizeAny`, `@CanRead/CanList/CanCreate/
CanUpdate/CanDelete/CanManage('Resource')`, `@CanAny/CanAll`. Class-level `@CanManage('X')` gates
a whole admin controller. Cross-tenant access is always 404, never 403 (404-over-403) — the two
documented exceptions are super-admin-only privilege gates on specific routes (see
`.claude/rules/05-nestjs-api.md` for the full list and the `// AUTH-NOTE:` marker convention).

**Downstream proxying.** The gateway does not proxy every Python service. Gateway proxy routes
exist for STT (streaming audio via `src/modules/streaming/stt-ws.gateway.ts`, REST under
`audio/transcription-jobs`), Text (`text-proxy.controller.ts`, `@Controller('text-generations')`)
and TTS (`src/modules/speech/speech-proxy.controller.ts`, `speech/synthesize` + `speech/voices`,
and `tts-ws.gateway.ts`); `workflow-ws.gateway.ts` serves workflow streams. NLP, Guardrail and
Harness are reached by other Python services directly (`/internal/*` controllers) or are
health-monitored only — they have no business-plane proxy route. `src/shared/base-proxy.controller.ts`
is an abstract base class that currently has zero controller subclasses; it is dead code, not a
pattern in active use.

**The five artifacts that must be regenerated together whenever a route changes** — path, verb,
DTOs, guards, or Swagger decorators:

```bash
pnpm api:build && pnpm api:route-manifest && pnpm api:openapi && pnpm api:portal && pnpm --filter @arcaai/vox-node gen:admin
```

`route-manifest.json` is the authorization oracle (per-route `isPublic`, `requiredPermissions`,
`apiKeyScopes`, `svcScopes`, `requiresIfMatch`, ...) that the e2e authorization matrix
(`tests/e2e/task-776-route-authz-matrix.spec.ts`) and the credential-class specs drive from;
`openapi.json` is the request/response type document; `api:portal` joins both into the
admin-console's audience-scoped projections; `vox-node gen:admin` regenerates the SDK's
`hope.admin.*` surface from the same two files. Full pipeline: `docs/operations/api-documentation.md`.

## Gotchas

- `pnpm api:route-manifest` and `pnpm api:openapi` each re-run `pnpm api:build` themselves —
  running both back to back builds twice. If that ~20s matters, build once and call the
  package-level `route-manifest`/`openapi` scripts directly.
- None of the five documentation artifacts are checked by `pnpm verify` (lint + typecheck + test).
  A green `verify` says nothing about documentation drift; run the `*:check` gates separately.
- `pnpm api:test:e2e` needs a **live** gateway on port 8968 under `.env.test` — start it with
  `pnpm test:up:api` first. `pnpm test:e2e -- <filter>` does not filter (the `--` is swallowed
  by the underlying script); use `npx dotenv -e .env.test -- npx playwright test <filter>`.
- `apps/api/test/` (singular) is a leftover Jest e2e scaffold with no wired script — do not
  confuse it with `apps/api/tests/` (plural), which is the real, currently-used test tree.
- `src/shared/base-proxy.controller.ts` has no subclasses today — do not extend it as if it were
  an established pattern without first checking whether it is still meant to be one.

## Dependencies

Postgres (via `@arcaai/domains` repositories), Redis (throttling, BullMQ), Vault, MinIO/SILO, Temporal (workflows), and the Python services above. Workspace libs: `@arcaai/applications`, `@arcaai/domains`, `@arcaai/database`, `@arcaai/exceptions`, `@arcaai/async-contract`.

## Tests

`tests/{unit,integration,e2e}` plus colocated `src/**/__tests__`; run commands above. API test standard: `.claude/rules/05-nestjs-api.md` §API Test Standard.

## Further docs

- `.claude/rules/05-nestjs-api.md` — full guard pipeline detail, the authorization split-gate
  patterns, the API test standard, and the credential-class matrix
- `.claude/rules/01-development-workflow.md` — layer gates and TDD lifecycle
- `.claude/rules/00-project-context.md` — monorepo map, ports, ticket workflow
- `docs/operations/api-documentation.md` — the documentation-artifact pipeline in full
- `apps/api/docs/README.md` — this app's narrative documentation set
- `packages/applications/README.md`, `packages/domains/README.md`, `packages/database/README.md` — the layers this gateway calls into

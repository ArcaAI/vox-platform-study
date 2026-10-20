# Implementation and development guide

Verified against the HOPE checkout on 2026-10-19.
This guide describes the current implementation and the repository's required development conventions.
It complements [local development](./local-development.md) and the [admin console user guide](./admin-console-user-guide.md).
Examples use synthetic identifiers and no deployed credentials.
The verification for this document was source and manifest inspection; it did not execute services, migrations, deployments, or tests.

## 1. How to use this guide

Start with the ownership map, then follow the section for the layer you are changing.
Use the validation matrix to choose checks for the packages you touched.
Read the applicable repository rules before implementation.
A stated convention is not automatically a claim that every existing file satisfies it.
Where a convention is advisory or a script omits a package, this guide says so.

The instruction entry point is [AGENTS.md](../../AGENTS.md).
It delegates project conventions to [.claude/rules](../../.claude/rules).
The established reference is [development patterns and standards](../development-patterns-and-standards.md).
That reference contains useful implementation detail but has version and architecture drift.
Prefer the cited current source and manifests when a historical statement disagrees.
The general engineering preference is small, behavior-driven changes with clear verification.
Avoid unrelated refactoring while adding a feature or fixing a defect.

### Engineering principles and delivery contract

The repository's gold standard is a change whose behavior, tenant boundary and operational
effects are explicit and verified. It is an engineering requirement, not a claim that the
existing codebase already meets every target. Read the
[development workflow](../../.claude/rules/01-development-workflow.md) and
[general engineering preferences](../../.claude/rules/_karpathy.md).

- **Understand before changing:** state the requirement, acceptance criteria, assumptions,
  affected owners and failure modes. Prefer the existing implementation pattern when it
  satisfies the requirement; do not introduce speculative abstractions or adjacent refactors.
- **Keep ownership visible:** implement database → domain → application → API, then the
  consumer. A helper or controller must not become a hidden second business-logic layer.
- **Make boundaries explicit:** validate untrusted data, preserve tenant context, enforce
  permission and credential scope, and refuse unresolved model/secret selection by name.
- **Make mutations recoverable:** use transactions, optimistic concurrency, idempotency
  where supported, soft deletion and audit events. Never report success before persistence.
- **Keep configuration owned:** an endpoint, model, threshold, prompt or tenant policy is
  not an arbitrary source literal. Use the designated settings/configuration and secret tier.
- **Prove behavior:** tests describe observable outcomes and boundary cases. Passing a
  build or a mocked happy path does not establish isolation, replay or runtime usability.
- **Keep the diff focused:** update required exports, registrations and docs; preserve
  unrelated user changes. Fix a newly exposed unrelated issue only when it is in scope.

For a nontrivial implementation, use the repository's five-phase lifecycle: receive and
confirm → explore/research → plan → implement → verify/document. Record work in the
applicable ticket document using its required requirement analysis, current-state evaluation,
plan, implementation summary and change history. Use a supplied ticket identifier; resolve
new-ticket ownership according to project instructions rather than guessing from an old
branch. The current human request and applicable higher-priority instructions take precedence
over historical workflow notes.

The implementation expectation is **TDD red → green → refactor**: write a behavioral test,
observe the intended failure, implement the smallest correct change, then refactor with it
green. Exercise negative cases that matter to the feature: another tenant, insufficient
ability or scope, stale version, missing configuration, malformed payload, retry/replay and
downstream failure. Documentation-only edits need source/link/command review; do not invent
runtime tests merely to mirror prose.

Before handing off an implementation, run the affected package checks from section 11,
review generated diffs and migration SQL, and record the actual results and limitations.
For UI work, verify the running screen as well as its compile/test results. Update these
instructions when their commands, contracts or user procedures change. A green aggregate
that omits a changed package is incomplete evidence.

### Current toolchain declarations

The root [package manifest](../../package.json) declares Node `>=22.12.0` and `pnpm@10.34.5`.
Its development ranges include TypeScript `^6.0.3`, ESLint `^10.10.0`, Vitest `^5.0.0`, and Turbo `^2.10.12`.
These are manifest declarations, not an assertion about a globally installed binary.
The resolved dependency graph is in [pnpm-lock.yaml](../../pnpm-lock.yaml).
The console declares its own Next.js dependency in [its manifest](../../apps/admin-console/package.json).
Python projects declare `>=3.11,<3.12`; use Python 3.11.
Local Python commands use the shared conda environment `arcaenv`.
Dependency resolution for the main Python workspace belongs to [pyproject.toml](../../pyproject.toml) and [uv.lock](../../uv.lock).
`apps/vllm` is an explicit exception with its own project and lockfile.

## 2. Ownership and complete package inventory

HOPE is a multi-tenant healthcare AI platform with a NestJS gateway, a Next.js console, Python inference/orchestration services, browser and server SDKs, and shared contracts.
The TypeScript workspace patterns are declared in [pnpm-workspace.yaml](../../pnpm-workspace.yaml).
They cover `apps/*`, `packages/*`, and `packages/agentic-sdk-v2/examples/*`.
At inspection time, the examples pattern contained no child package manifest.
Generated caches, installed dependencies, and local tooling directories are not product workspaces.

### TypeScript and JavaScript applications

| Path                 | Package                 | Responsibility                                                                                                       |
| -------------------- | ----------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `apps/api`           | `@arcaai/api`           | NestJS gateway, authentication, tenancy, REST, native WebSocket and SSE delivery, workers and administration modules |
| `apps/admin-console` | `@arcaai/admin-console` | Next.js App Router admin console, encrypted-cookie BFF, shared UI consumption                                        |

### Backend and contract packages

| Path                          | Package                      | Responsibility                                                                                        |
| ----------------------------- | ---------------------------- | ----------------------------------------------------------------------------------------------------- |
| `packages/database`           | `@arcaai/database`           | Prisma schema, generated client, tenant/soft-delete extensions, migrations and seeds                  |
| `packages/domains`            | `@arcaai/domains`            | Entities, factories, mappers, repositories, domain enums and database modules                         |
| `packages/applications`       | `@arcaai/applications`       | Application services, request/response DTOs, authorization, config and integration adapters           |
| `packages/exceptions`         | `@arcaai/exceptions`         | Domain, application and persistence exception vocabulary                                              |
| `packages/types`              | `@arcaai/types`              | Shared wire/domain types, lifecycle vocabulary and resolved ASR contracts                             |
| `packages/utils`              | `@arcaai/utils`              | Shared utilities including release-version grammar                                                    |
| `packages/tools`              | `@arcaai/tools`              | Prisma/domain reconciliation, model generation, service/controller generators and development helpers |
| `packages/async-contract`     | `@arcaai/async-contract`     | Async envelope, idempotency/resume conventions and run protocol v2                                    |
| `packages/workflow-contract`  | `@arcaai/workflow-contract`  | Workflow graph validation/compiler, vocabulary, prompt composition and shared authoring contracts     |
| `packages/json-schema-subset` | `@arcaai/json-schema-subset` | Dependency-free supported JSON Schema validation primitives                                           |

### Browser, server SDK and UI packages

| Path                        | Package                    | Responsibility                                                                                                |
| --------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `packages/agentic-sdk-v2`   | `@arcaai/vox`              | Browser SDK, React provider/hooks, private per-provider Zustand store and capture orchestration               |
| `packages/vox-node`         | `@arcaai/vox-node`         | Server SDK, `HopeClient`, consultations, agents, workflows, runs, jobs and generated administration resources |
| `packages/vox-codegen`      | `@arcaai/vox-codegen`      | Published build-time CLI for tenant context-schema and agent/workflow input/output types                      |
| `packages/vox-node-codegen` | `@arcaai/vox-node-codegen` | Private generator for the server SDK administration namespace from gateway contracts                          |
| `packages/room`             | `@arcaai/room`             | Browser audio tracks, capture/mixing and processor contracts                                                  |
| `packages/stt`              | `@arcaai/stt`              | Browser capture helpers, worklet loader and backend streaming transport                                       |
| `packages/pipeline`         | `@arcaai/pipeline`         | Sequential and parallel processing primitives                                                                 |
| `packages/ui`               | `@arcaai/ui`               | Shared React components, registries, workflow canvas, clinical composites and CSS tokens                      |

### Tooling packages

| Path                                     | Package                         | Responsibility                                                               |
| ---------------------------------------- | ------------------------------- | ---------------------------------------------------------------------------- |
| `packages/config-eslint`                 | `@arcaai/config-eslint`         | Shared flat ESLint presets and Prettier settings                             |
| `packages/config-ts`                     | `@arcaai/config-ts`             | Shared TypeScript configurations including Next.js                           |
| `packages/config-rollup`                 | `@arcaai/config-rollup`         | Shared Rollup build configuration                                            |
| `packages/config-tailwind`               | `@arcaai/config-tailwind`       | Historical compatibility shell; not the theme source                         |
| `packages/eslint-plugin-arcaai-internal` | `eslint-plugin-arcaai-internal` | Architecture rules such as controller/Prisma and downstream URL restrictions |

There are 2 application manifests and 23 immediate `packages/*/package.json` manifests in these tables.
The infrastructure helper [LM Studio loader](../../infrastructure/docker/lmstudio/loader/package.json) is also a JavaScript project.
It is outside the declared workspace patterns and has native Node tests for its model-loading transport.
Its package name is `hope-lmstudio-loader` and its role is preloading through the LM Studio SDK.
Do not treat local `.ds-sync` or `.e2e-tools` cache manifests as product packages.

### Python applications

| Path             | Distribution / import     | Responsibility                                                                               | Test location                        |
| ---------------- | ------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------ |
| `apps/stt`       | `stt` / `stt`             | Streaming and batch ASR, VAD, denoise, diarization, Dramatiq worker                          | `apps/stt/tests`                     |
| `apps/text`      | `text` / `text`           | Multi-provider text generation and SSE; provider credentials/config resolved by the control plane | `apps/text/src/text/tests`           |
| `apps/guardrail` | `guardrail` / `guardrail` | Safety and policy decisions; delegates inference rather than owning a second inference stack | `apps/guardrail/src/guardrail/tests` |
| `apps/nlp`       | `nlp` / `nlp`             | NER, text/token classification and associated model runtime                                  | `apps/nlp/tests`                     |
| `apps/harness`   | `harness` / `harness`     | Clinical-documentation orchestration and Temporal interpreter/worker                         | `apps/harness/src/harness/tests`     |
| `apps/tts`       | `tts` / `tts`             | Multi-provider text-to-speech, resolved per-request selection                                | `apps/tts/src/tts/tests`             |
| `apps/vllm`      | `hope-vllm` / `hope_vllm` | OpenAI-compatible Whisper ASR serving pool                                                   | `apps/vllm/src/hope_vllm/tests`      |

The six main services are root uv workspace members.
The vLLM service is not a member of that root workspace.
Its [project](../../apps/vllm/pyproject.toml) resolves shared packages with relative path sources and owns [apps/vllm/uv.lock](../../apps/vllm/uv.lock).
Do not say that changing any Python service always requires only the root lockfile.

### Shared Python packages

| Path                            | Distribution / import                               | Responsibility                                                                                                |
| ------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `packages/py-env`               | `hope-env` / `hope_env`                             | Shared env-file policy, settings sources, build identity, CPU sizing and service-release registration helpers |
| `packages/py-obs`               | `hope-obs` / `hope_obs`                             | Structured logging, PHI handling, request context, worker observability and OpenTelemetry setup               |
| `packages/py-otel`              | `hope-otel` / `hope_otel`                           | W3C trace propagation across queue/stream boundaries                                                          |
| `packages/py-runtime-models`    | `hope-runtime-models` / `hope_runtime_models`       | Shared model cache, pins, residency, device and VRAM policy                                                   |
| `packages/py-async-contract`    | `hope-async-contract` / `hope_async_contract`       | Python mirror of async envelope/run wire contracts                                                            |
| `packages/py-workflow-contract` | `hope-workflow-contract` / `hope_workflow_contract` | Python read-only consumer mirror of compiled workflow/data contracts                                          |

All six shared Python packages are root uv workspace members.
There is no separately packaged Python HOPE consumer SDK in the inspected manifests.
The Python contract packages are internal wire/runtime libraries; they are not an alternative `HopeClient` implementation.
Python integrators can use the published HTTP contracts rather than importing service internals.

## 3. Architecture and dependency direction

The backend ownership chain is database → domains → applications → API.
The request execution chain runs API controller → application service → domain repository → extended Prisma client.
The domain entity/factory participates in that service/repository flow.
Do not interpret the diagram as permission for controllers to reach database delegates directly.

The gateway owns public authentication, tenancy and product contracts.
Python services own their inference or workflow execution capabilities.
The console owns its BFF, view composition and user interactions.
Browser capture belongs to `room` and `stt`; browser application state belongs behind SDK hooks.
Workflow authoring/compilation belongs to the TypeScript contract/control plane.
The Python workflow contract is the consumer half of a compiled artifact.

### What is enforced

Read [the core lint preset](../../packages/config-eslint/flat/core.js) and [the internal plugin](../../packages/eslint-plugin-arcaai-internal/index.js).
`no-controller-direct-prisma` rejects the canonical direct database-service client chain in controllers.
`no-direct-downstream-url-env` rejects direct downstream URL environment reads in gateway modules.
The service repository rule restricts the canonical `databaseService.client` syntax in application services.
A restricted-import rule governs the unscoped platform Prisma accessor.
These AST checks are specific controls, not a complete proof of every possible dependency direction.

The [library preset](../../packages/config-eslint/flat/library.js) loads `eslint-plugin-only-warn`.
Consequently architecture findings in library packages can be warnings while the API preset treats them as errors.
Treat new architecture warnings as defects during review even if the command exits successfully.
Existing service-boundary exclusions cover audit, tenant, user-role-assignment and base-service plumbing.
Do not copy an excluded service's direct access as the pattern for a new application service.

## 4. Add or change a database-backed resource

Implement from persisted schema outward.
Finish the model and persistence contract before exposing its DTO and API route.
A useful existing example is the Department chain.
For richer configuration behavior, compare the AI provider connection service and its domain artifacts.

### 4.1 Prisma schema

The schema directory is [packages/database/src/prisma/db_main](../../packages/database/src/prisma/db_main).
It is not `packages/database/prisma`.
[schema.prisma](../../packages/database/src/prisma/db_main/schema.prisma) declares the PostgreSQL datasource and generated client.
Models are split into domain files under that directory.
The datasource uses PostgreSQL schemas `public` and `core`, with the vector extension in `public`.
Models declare their SQL schema explicitly.
The generated Prisma client lives under `packages/database/src/generated/core-prisma-client`.
Do not import a separately generated client from `node_modules`.

Preserve the section order used in [department.prisma](../../packages/database/src/prisma/db_main/department.prisma):

1. Metadata, version and UUIDv7 identity.
2. Tenant identifier where the model is tenant scoped.
3. Business columns.
4. Resource-status fields where soft deletion applies.
5. Audit timestamps and actor identifiers.
6. Tags, relations, indexes and SQL schema annotation.

The conventional identity is `String @id @default(uuid(7))`.
The model's `version` maps to the `_version` database column.
The metadata property maps to `_metadata`.
Tenant-scoped rows use a non-null tenant identifier.
Platform rows use the SYSTEM tenant rather than `NULL = global` semantics.
Include the tenant in business uniqueness constraints when identity is tenant-local.
Index tenant identifiers and relationship lookup columns according to access patterns.

`@@unique(..., name: ...)` names the Prisma client compound-key API.
Use `map:` when you need to name the physical unique index.
Do not hand-author SQL assuming `name:` and `map:` are interchangeable.
Review uniqueness SQL against the declared Prisma mapping to avoid permanent ledger drift.

### 4.2 Client access and tenant filtering

Use [getExtendedPrismaClient](../../packages/database/src/client.ts) through the normal database service/repository path.
Its extensions combine soft-delete filtering and tenant scoping.
The tenant extension's explicit lists are in [tenant-scope.ts](../../packages/database/src/extensions/tenant-scope.ts).
Adding a schema model alone does not add it to those lists.
Update `TENANT_SCOPED_MODELS` for a new tenant model.
Only add a model to `SYSTEM_SHARED_READ_MODELS` when shared platform reads are deliberate.
A new content entity must not acquire SYSTEM runtime fallback accidentally.
Models deliberately lacking soft-delete columns belong in `MODELS_WITHOUT_SOFT_DELETE` in the client module.

`getPlatformAdminPrismaClient_Unscoped` bypasses both isolation and soft-delete extensions.
It is restricted to specific seeds, maintenance/backfill paths, fixtures and database plumbing.
Never use it to make an ordinary application query easier.
The gateway registers CLS-backed tenant context in [tenant-context.provider.ts](../../apps/api/src/database/tenant-context.provider.ts).
A seed or standalone CLI without that provider does not gain HTTP tenant isolation automatically.
Administrative and transaction code must state the intended tenant explicitly when using an unscoped client.

### 4.3 Migration authoring

Read [.claude/rules/02-database-prisma.md](../../.claude/rules/02-database-prisma.md) before authoring SQL.
The documented local developer database is push-managed and is not the migration authoring ledger.
Author migrations against an explicitly disposable shadow database with the full ledger replayed.
Never baseline or reset the shared developer database just to silence migration drift.
Database creation/removal and schema synchronization are mutations; coordinate them with the database owner.

The supported authoring sequence is:

1. Change the relevant multi-file Prisma schema.
2. Provision a disposable database and point both runtime/direct connection variables at it.
3. Replay committed migrations with the package's `db:migrate:deploy`.
4. Run `pnpm --filter @arcaai/database db:migrate:create -n task_<number>_<description>`.
5. Review every generated SQL statement, including data effects and index names.
6. Apply the migration to the disposable database.
7. Compare the migrated database to the declared schema and confirm an empty diff.
8. Remove the disposable connection overrides before any developer-database action.
9. Coordinate developer schema synchronization separately; review destructive changes and obtain explicit authorization before data removal.
10. Commit schema changes and the new migration together.

Do not put draft SQL under the active `migrations/` directory.
Prisma deploy applies every migration subdirectory with a `migration.sql`, even one named `PENDING_*`.
Store non-executable proposal SQL in the task documentation until it is ready to ship.
Do not edit a committed migration; roll forward with another migration.
A package-level `-n` avoids the root alias argument-forwarding trap.
The root [Prisma config](../../prisma.config.ts) and [database package config](../../packages/database/prisma.config.ts) are the CLI authorities.
Inspect them when reasoning about `DATABASE_URL`, `DIRECT_URL` or a shadow connection.

Useful command surfaces, to run only against the intended environment:

```sh
pnpm --filter @arcaai/database db:migrate:status
pnpm --filter @arcaai/database db:migrate:deploy
pnpm --filter @arcaai/database db:migrate:create -n task_123_example
pnpm db:generate
pnpm db:migrate:compat
```

`db:migrate:compat` is a repository compatibility check, not a database backup or authorization to apply SQL.
`db:push:force`, `db:migrate:reset` and `db:all` are destructive paths.
The current `db:all` also terminates orphaned Temporal workflows after the forced reset.
Never run those commands as a harmless build prerequisite.
If a deployment uses a pooler, migration connections must bypass it; do not assume every deployment has PgBouncer.
Cluster topology belongs to the separate deployment repository.

After replaying and applying the migration to the disposable target, the drift proof is:

```sh
# In packages/database, with DATABASE_URL/DIRECT_URL still naming the disposable DB:
pnpm exec prisma migrate diff --from-config-datasource --to-schema src/prisma/db_main --script
```

The expected result is `-- This is an empty migration.`. A nonempty diff must be
resolved before accepting the migration. Clear disposable URL overrides before returning
to the normal root development workflow. Review required backfills, locking and rollout
compatibility; do not hide them inside a schema-only change. Follow the database rule's
throwaway DB recipe for creation/cleanup, and never issue destructive cleanup against a
database whose identity and ownership have not been established.

### 4.4 Domain artifacts

The domain directories named `generated/core` contain both generated and hand-maintained code.
Only the model generator is the routine schema scaffolder.
The entity and factory tools reconcile committed files/barrels and check schema coverage.
They do not create a missing entity or factory for a brand-new model.
The mapper and repository generators have documented destructive/broken behavior and are guarded.
Do not run `gen:mapper` or `gen:repository` as part of a normal resource addition.

The safe sequence is:

```sh
pnpm db:generate
pnpm gen:model
# Hand-author entity, factory, mapper and repository.
pnpm gen:entity
pnpm gen:factory
pnpm gen:check
```

Review generated diffs instead of assuming a command named `gen:*` is harmless.
The rule's mapper warning is material: losing version stripping can break optimistic concurrency.
Use [DepartmentEntity](../../packages/domains/src/entities/generated/core/DepartmentEntity.ts), [DepartmentFactory](../../packages/domains/src/factories/generated/core/DepartmentFactory.ts), [DepartmentEntityMapper](../../packages/domains/src/mappers/generated/core/DepartmentEntityMapper.ts) and [DepartmentRepository](../../packages/domains/src/repositories/generated/core/DepartmentRepository.ts) as concrete examples.

Entities hold structure and change tracking.
Factories create identities, apply defaults and produce valid aggregate instances.
Mappers translate between entity and persistence representations.
Repositories own data-access details and transaction-client propagation.
Services create entities through factories rather than constructing entities directly.
Setters call `setProperty`, which lets `entity.changes` describe the update.
Do not assign private state directly or return a mutable entity to an HTTP caller.
Keep structural invariants in `validate()` and cross-aggregate business rules in services.

The base [Repository](../../packages/domains/src/common/repository.ts) persists changes and exposes `updateWithVersion`.
`findById` and `findFirst` throw `DataNotFoundException` when absent.
They are not nullable lookup APIs.
For an ordinary optional read, the current repository also provides `findByIdOrNull`, which catches only the specific absence.
Use that helper where an id lookup is optional; otherwise catch the specific absence or use an appropriate collection lookup.
Do not catch every database error and call it absence.
The repository also wraps relevant reads with registered PHI decryption when the secret service is wired.
Do not bypass that read path with raw delegates for convenience.

Register new repositories as providers and exports in [CoreDatabaseModule](../../packages/domains/src/common/databaseServices/core/core.database.module.ts).
Update mapper and repository barrels by hand.
If the resource emits sys-events, add its resource enum to both Prisma and domain representations.
The audit resource-type enum needs its own migration change when applicable.
Missing enum parity can turn an otherwise valid mutation into an audit-persistence failure.

### 4.5 Application service

Use the [Department service directory](../../packages/applications/src/services/department) as the basic folder pattern.
A feature usually has an `IXxxService` symbol/interface, service class, Nest module, DTO mapper, DTO directory, tests and barrel.
The service extends [BaseService](../../packages/applications/src/common/base.service.ts).
The base supplies tenant/request context, entity updates and sys-event broadcasting.
Inject repositories and infrastructure interfaces through the existing DI graph.
A service module normally imports common service plumbing and the domain database module.
Export its injection token for consumers.

A create flow uses factory → repository create → mutation sys-event → response DTO mapper.
An update resolves the resource and ownership → applies DTO changes → rejects a no-op where required → CAS repository update → sys-event → DTO.
A delete uses the resource's soft-delete behavior and publishes the deletion event.
Public service responses should be DTOs rather than domain entities.
Request DTOs declare all accepted fields with class-validator decorators.
Swagger decorators document those fields for the OpenAPI artifact.
Dates remain `Date` objects internally and become ISO strings at response boundaries.

Use the helpers in [tenant-guards.ts](../../packages/applications/src/common/tenant-guards.ts) for parent/tenant checks.
A foreign tenant's identifier returns 404 to avoid exposing existence.
A caller lacking the privilege for a known in-scope action can correctly receive 403.
Read imperative service gates as well as controller decorators before changing a permission.
A route's `AUTH-NOTE` often explains a deliberately stronger service boundary.

### 4.6 Transactions, events and audit

Use callback transactions with the established transaction client propagation.
The applications unit-of-work also offers `runInTransaction(work)`.
Avoid the deprecated imperative begin/end wrapper.
There are domain and application classes with similar unit-of-work names; import the correct layer.
A raw `baseClient` transaction does not erase the need to constrain every operation to its tenant.
Publish domain events after successful persistence.
Do not emit a success sys-event for a transaction that later rolls back.

[SysEventService](../../packages/applications/src/services/sysEvent/sysEvent.service.ts) handles mutation/read events and queues audit/activity/webhook work.
Read events are not necessarily audit records: forced read auditing is an explicit choice.
The event payload must not leak plaintext secrets or unnecessary clinical content.
Mutation auditing is part of the resource contract, not optional debug logging.
Audit persistence and append-only feature history are different mechanisms.
Use the established encrypted audit repository behavior instead of inventing a plaintext copy.

### 4.7 Optimistic concurrency

Versioned mutations use strong entity tags and compare-and-set persistence.
Read the current row/version.
Send its strong `ETag` back in `If-Match`.
`@RequiresIfMatch()` marks routes that require the precondition.
`@ExpectedVersion()` parses it and gives the header precedence over the body value.
The repository `updateWithVersion` performs the atomic comparison.
Missing required precondition means 428.
Stale precondition means 412.
A stale edit is a reload/reconcile operation, not an automatic blind retry.

The first-write convention accepts `If-Match: "0"` when a configuration row has not materialized.
A version-zero placeholder is not proof that the row remains absent.
The service must still CAS create intent against the actual state.
If another writer creates it first, return 412.
Mappers must not write the version property.
Soft deletion and restore also advance the version so a stale writer cannot silently resurrect a row.
Sources: [expected-version decorator](../../apps/api/src/decorators/expectedVersion.decorator.ts) and [repository](../../packages/domains/src/common/repository.ts).

## 5. Add or change a public API

Routes live under [apps/api/src/modules](../../apps/api/src/modules).
Controllers stay thin and delegate to application service tokens.
Use the existing authorization decorators and route helpers.
The global HTTP prefix is `/api/v1`; avoid duplicating it in controller paths.
The metrics exception and route prefix options are declared by gateway bootstrap.
Swagger UI is a non-production development surface.
Generated [openapi.json](../../apps/api/openapi.json) and [route-manifest.json](../../apps/api/route-manifest.json) are contract artifacts.
An artifact is only current after its corresponding generator/check has run on the edited source.

### Actual global guard order

The current [app.module.ts](../../apps/api/src/app.module.ts) registers:

1. `TieredThrottlerGuard` before expensive identity resolution.
2. `ClsGuard` to establish request context.
3. `UnifiedAuthGuard` for identity and deny-by-default authorization.
4. `TenantLockGuard` to block a tenant being restored.
5. `PatientConsentGuard` for routes carrying consent requirements.
6. `TenantOwnedResourceSseGuard` before an SSE stream can expose a resource.
7. `OriginTenantBindingGuard` to bind a browser origin to its registered tenant.
8. `RequiresIfMatchGuard` for concurrency preconditions.

Do not reorder those guards casually.
An origin guard that runs before tenant resolution can silently become a no-op.
SSE ownership must be asserted before the response stream opens.
Tenant restore locks report 423 and fail closed when lock state is unavailable.
Consent enforcement is enabled by default, with route-coverage auditing at boot.
Do not describe it as an optional rollout kill-switch.
A browser CORS allow-list alone does not enforce origin-to-tenant ownership.
The origin binding guard supplies the server-side boundary.

### Validation, errors and logging

[createGlobalValidationPipe](../../apps/api/src/filters/validation-violations.ts) uses transform, whitelist, forbidNonWhitelisted and forbidUnknownValues.
Adding a TypeScript property without validation metadata does not make it an accepted request field.
The validation logger records property paths and constraint names, not submitted clinical values.
Keep request validation at the boundary and business invariants in the appropriate deeper layer.
Use repository/domain exception types where they carry the intended mapping.
`ArgumentInvalidException` is a service-level validation refusal and maps to 400.
Foreign-tenant rows map to the same 404 posture as unknown rows.
Terminal filters produce the unified error envelope and one failure log.
Do not add duplicate failure logs in every guard/interceptor.

Use the shared logging service rather than recreating a logger package.
`@arcaai/logger` is not an extant workspace.
Request identifiers, tenant/user context and tracing are attached centrally.
The gateway validates or mints a request id and carries it to downstream work.
Use the correlation id when diagnosing a failed request.
Do not log tokens, raw request bodies, patient notes, ciphertext secrets or provider keys.
PHI redaction at a central logging hook is defense in depth, not permission to over-log.

### Contract generation and checks

```sh
pnpm api:openapi
pnpm api:route-manifest
pnpm api:openapi:check
pnpm api:portal:check
pnpm --filter @arcaai/vox-node gen:admin:check
```

The generation commands build or rewrite artifacts; use the check variants when validating drift.
The server SDK admin generator cross-checks route metadata and OpenAPI schemas.
Do not manually repair generated administration resource methods after a controller change.
Change the source contract, regenerate with its owner tool, and review the resulting diff.
Check both request and response DTO fidelity.
A route's authentication class and required scopes are part of its public contract.

## 6. Tenancy, identity and secrets

The SYSTEM tenant `00000000-0000-0000-0000-000000000000` is the platform configuration/reference tier.
The reserved `50000000-…` Global tenant is a customer/build tenant.
It is not a platform fallback tier.
Never use that customer tenant as a missing-header default.
Per-tenant caches and persisted browser state must include the tenant identity in their key.
A service account's working tenant is fixed at token exchange.
Use another client/token to work in another tenant.

### Content versus configuration

Configuration resolves tenant → SYSTEM on absence, unless a documented platform-only boundary applies.
A tenant's explicit disabled state is a veto, not absence.
A keyed tenant BYO connection wins over a SYSTEM connection.
Named sibling connections are selected through model bindings; provider-level default/veto semantics apply to the default connection.
Entitlements constrain what the tenant may select; they do not supply configuration values.

Content follows a different ownership model.
Agents, prompt templates, workflow definitions and consultation context schemas are cloned into tenant ownership from a reference set.
Runtime content resolution does not widen to SYSTEM on missing tenant content.
The tenant can edit its cloned content while retaining provenance.
Platform service agents are a documented configuration exception rather than ordinary tenant-visible content.
Read the current context rule before adding another exception.
Sources: [project context](../../.claude/rules/00-project-context.md) and [tenant-scope allow-lists](../../packages/database/src/extensions/tenant-scope.ts).

### Choose a configuration storage tier

| Value class                     | Normal home                                                         | Design consequence                                         |
| ------------------------------- | ------------------------------------------------------------------- | ---------------------------------------------------------- |
| Bootstrap topology and identity | Host env / local env file                                           | Restart-bound; declare in Turbo env surface                |
| Shared infrastructure secret    | Vault KV                                                            | Operator-managed and rotatable                             |
| Tenant BYO secret               | DB ciphertext using Vault Transit or an established Vault reference | Write-only API input; no plaintext fallback                |
| Tenant behavioral configuration | Dedicated DB table and scoped resolver                              | OCC, audit and tenant-first resolution                     |
| Platform non-secret knob        | Governed GlobalSetting descriptor                                   | Catalog metadata and cache invalidation                    |
| Enforcing kill-switch           | Governed flag mechanism                                             | Default OFF unless an explicit stronger requirement exists |
| Plan capabilities and limits    | Entitlements                                                        | Bounds values rather than replacing tenant choice          |

The detailed normative storage classification is [configuration-storage-classification.md](../architecture/configuration-storage-classification.md).
The typed registry is under [settings-registry](../../packages/applications/src/services/settings-registry).
A descriptor declares tier, scope, sensitivity, editor and failure posture.
Do not add an ungoverned environment variable for a model, prompt, provider, threshold or taxonomy.
Prefer the existing DB control-plane surface.
Unresolved secrets and provider/model selection fail closed.
Tuning defaults are explicit descriptor policy, not an invitation to hide backend failures.

### Secret writes and rotations

Encrypt tenant secrets through the established secret-field helpers.
Reject secret writes when required Vault support is absent.
Do not downgrade to plaintext because a local environment lacks Transit.
Check concurrency before paying for encryption so a stale edit stays a 412 even during a Vault outage.
Omitting a secret field on a non-secret edit preserves the existing ciphertext.
Read DTOs expose safe state such as `hasKey`, never ciphertext or the raw value.
Secret reveal, where implemented, has its own step-up/audit path.
Do not add a generic secret echo to make integration debugging easier.

### Environment loading

The TypeScript authority is [env-file-resolution.ts](../../packages/applications/src/common/env/env-file-resolution.ts).
The Python counterpart is [hope_env](../../packages/py-env/src/hope_env/__init__.py).
Host environment values win over file values, including deliberate empty exports.
The file is selected by `NODE_ENV`, with no root `.env` fallback for application config.
CI and production use host configuration instead of loading local env files.
The Python map also supports staging; consult the implementation rather than assuming only three names exist.
Database bootstrapping has a mirrored loader to avoid a circular package edge.
The console's Next config has its own explicit development-only load path; not every loader imports the same TS module.
A change to the policy needs cross-runtime and bootstrap parity checks.

New runtime env variables must be declared in `turbo.json#globalEnv` and the relevant samples.
Run `pnpm env:sync:check` and the Python surface check when changing configuration.
Compose interpolation input is generated separately by infrastructure tooling.
Never import its generated `.env` as application configuration.
Never paste values from `.mcp.json`, Vault bootstrap output or local env files into tracked documentation.

## 7. Python service development

Most services use a `src/<package>` layout and FastAPI lifespan-managed resources.
NLP's live factory is `nlp.app:get_app`, which is a notable difference from the generic `main.py:create_app` example.
The vLLM launcher uses `hope_vllm.main:create_app`.
Use [dev-service.sh](../../scripts/dev-service.sh) to verify the actual launch target.
Local service launch defaults to loopback.
The vLLM port override is `HOPE_VLLM_PORT`, not `VLLM_PORT`, because the engine also consumes the latter name.

### Service responsibilities

STT receives a gateway-resolved `ResolvedAsrSpec` for a session or batch job.
It does not query PostgreSQL for agent/model selection.
Do not reintroduce the retired `pipelineId` selection path.
The gateway chooses the tenant's agent and resolves the spec.
The Python mirror lives in [stt/pipeline/spec.py](../../apps/stt/src/stt/pipeline/spec.py).
The TypeScript side lives in [asr-spec.ts](../../packages/types/src/asr-spec.ts).
Parity is pinned by a shared fixture under `tests/contracts`.

TTS follows resolved request selection rather than selecting a model from a browser flag.
Text owns text-generation provider adapters.
NLP owns NER/classification inference.
Guardrail delegates those capabilities and owns safety policy/decisions.
Do not grow another vendor stack in a service that should call an existing peer.
Check the existing call graph before adding a peer request that would create a cycle.
Explicitly bound retries, timeouts and failure behavior belong to every new peer edge.

Guardrail's read-only tenant configuration SQL is a documented exception to gateway injection.
Its callers can be peer services, so forcing every config read through the gateway would close a safety-sensitive dependency cycle.
The exception does not authorize SYSTEM-only resolution or a missing tenant cache key.
Provider/model selection remains tenant-aware and fail closed.
Keep the per-service effective-config client duplication until an intentional shared-package decision changes it.

### Settings and auth

Use pydantic-settings with the existing concern-specific prefixes and `SecretStr` fields.
Guardrail has both `GUARDRAIL_V2_` root and surviving concern-specific prefixes.
Do not re-add removed engine credentials or model defaults to its settings.
Load local env through `hope_env` before creating settings.
Do not read `os.environ` ad hoc throughout request handlers.
Use the standard settings-source helpers for file-mounted secrets and rotations where the service already does.

Internal calls carry `X-Service-Token` and tenant-scoped work carries `X-Tenant-Id`.
Use constant-time token validation and the service's existing production checks.
An empty development-token bypass in a legacy middleware does not establish a production policy for a new service.
The [vLLM auth middleware](../../apps/vllm/src/hope_vllm/api/middleware/auth.py) additionally accepts `Authorization: Bearer` for OpenAI clients.
Its `/v1/*` routes require `X-Tenant-Id` and return OpenAI-shaped errors.
It uses pure ASGI middleware so disconnect detection remains available to abort inference.
Preserve cancellation behavior when changing middleware around streaming/inference handlers.

### Health, release registration and observability

Use the shared health contract and live/ready/startup behavior applicable to the service.
Expose metrics through the established instrumentator.
Use [hope_obs](../../packages/py-obs/src/hope_obs) for logging/tracing/context/PHI behavior.
Do not independently configure structlog, tracer providers and request-id middleware in each service.
Configure middleware in the app factory before Starlette builds its middleware stack.
For NLP, moving observability installation into lifespan can silently lose request context.
Worker processes use the shared worker observability entry point.
An OTLP endpoint controls trace export; do not add another boolean enable flag as the main control.
Logs follow stdout collection rather than a second OTLP log-export route.

The old statement that Python services never self-register is incomplete.
Current STT/Text/Guardrail/Harness/TTS lifespans call `hope_env.service_registration.start_registration` and `stop_registration`.
NLP's lifecycle is organized separately.
This is service-release/instance registration, not permission for a service to create its own public gateway routing policy.
Read the existing registration helper before adding another heartbeat implementation.
Sources: [service_registration.py](../../packages/py-env/src/hope_env/service_registration.py) and each service lifecycle.

### Model lifecycle

Use [hope_runtime_models](../../packages/py-runtime-models/src/hope_runtime_models) for shared cache/residency behavior.
Its async and synchronous cache skins share one policy core.
Pin resources while an inference request uses them.
A cache may exceed its soft size ceiling rather than evict an in-use model.
Use the shared clock and policy hooks in conformance tests.
Service-specific loader/unloader behavior stays in the owning service.
Do not duplicate TTL/LRU/VRAM/pin policy in a fresh cache abstraction.
Text retention can be a provider hint rather than an in-process weight cache.

## 8. Workflow and asynchronous contracts

### Async envelope

The TypeScript entry point is [async-contract/src/index.ts](../../packages/async-contract/src/index.ts).
The Python mirror is [py-async-contract](../../packages/py-async-contract).
The normative schema and shared fixtures underpin both implementations.
The envelope carries schemaVersion, id, tenantId, type, occurredAt, correlationId, causationId and idempotencyKey.
Exactly one of inline `payload` and claim-check `payloadRef` is required.
That XOR is a runtime invariant; the TS interface alone cannot enforce it.
Validate at the producer/consumer boundary with the shared parser/problem helpers.
Unknown schema versions are refused, not best-effort coerced.
Tenant identity is mandatory even for platform work, which uses SYSTEM.
Correlation describes the causal request/session; do not remint it on every hop.
The envelope idempotency convention is intent-derived.

### Run protocol v2

[run-protocol.ts](../../packages/async-contract/src/run-protocol.ts) defines shared run events, visibility and resume behavior.
SSE and WebSocket share an event vocabulary; transport framing does not create a second semantic protocol.
Public event projection must not expose admin-debug/PHI fields.
Use existing serializers and parsers rather than improvising an event envelope.
A reconnect must respect replay cursors, resync conditions and terminal state.
The browser and server SDK contain consumer parsers tested against shared fixtures.
Guardrail notices and holds are represented as protocol state rather than an unstructured transport error.
Preserve cancellation and final-result integrity semantics.

### Workflow compiler and interpreter

[workflow-contract](../../packages/workflow-contract/src/index.ts) is a dependency-free TypeScript graph/compiler contract.
It contains node/action vocabularies, validation helpers, bindings, template grammar and prompt composition.
The server validates and compiles a graph before publishing the executable artifact.
The Python package [py-workflow-contract](../../packages/py-workflow-contract/README.md) consumes compiled configuration.
It does not author graphs or reimplement the compiler.
Unknown format versions and checksum mismatches must refuse execution.
Do not parse a damaged compiled artifact and continue with whatever fields happen to validate.

The shared sources include node registry, action catalogue and their parity fixtures.
The Python interpreter lives under [harness/temporal/interpreter](../../apps/harness/src/harness/temporal/interpreter).
A node vocabulary change can affect workflow scheduling and in-flight replay.
Do not rely on a Temporal patch marker to rescue a node implementation that has been removed entirely.
Follow the deprecation/drain procedure for vocabulary removals.
The package's own header distinguishes compiler mechanism from draft clinician-unreviewed rule instances.
Do not present a draft ruleset as a validated clinical safety boundary.

Prompt-template syntax and message composition are shared contracts too.
Use the shared `renderTemplate`, scope/binding helpers and `composeMessages` machinery.
Do not add a new syntax sniffing renderer to a feature.
Changes require both language fixture suites and downstream prompt-consumer checks.
A schema or checksum change is a cross-runtime compatibility change, not just a UI editor change.

### Temporal implementation rules

Temporal workflows must remain deterministic.
Network, environment, wall-clock/random and other side effects belong in activities.
Activities retry, so effects need feature-specific idempotency or a documented safe retry behavior.
Use bounded retry policies and cancellation propagation.
The harness worker is a separate process from the HTTP service.
The HTTP app can degrade when Temporal is unavailable; the worker needs Temporal to run.
Replay compatibility tests are necessary when editing workflow scheduling logic.
Keep the normal harness unit suite hermetic.
Move live provider/infrastructure scenarios to explicit integration/e2e runs.

## 9. SDK integration

### Choose the runtime

Use `@arcaai/vox` for a browser React application that captures audio and renders results.
Use `@arcaai/vox-node` for a server, telephony bridge or machine integration.
Use `@arcaai/vox-codegen` at build time to type the tenant's published schema/products.
The browser SDK and server SDK share product semantics, not a runtime implementation.
There is no browser model runtime in the supported capture graph.
ASR/VAD/denoise/diarization decisions are server-side agent decisions.
A browser chooses an `agentSlug`, not an engine/model/pipeline identifier.
Native microphone echo/noise constraints are capture options rather than ML inference.

The SDK family manifests currently declare version `5.1.0`.
The fixed-version group is in [.changeset/config.json](../../.changeset/config.json).
It contains eight packages, including private `vox-node-codegen`.
Do not infer an active merge target from that file's historical `baseBranch` value.
Published package registry settings live in each manifest.
The browser SDK exports exactly `.`, `./core` and `./plugins`.
Use `/core` for dashboard/admin consumers that do not need audio capture imports.
Do not recommend removed compat or browser-medical-NER entries.

### Server credentials

`HopeClient` accepts either an API key or service-account credentials, never both.
An API key is sent as `X-API-Key`.
A service account exchanges its client credentials for a short-lived opaque token.
For direct HTTP calls, that opaque token goes in `X-Service-Account-Token`; do not
substitute an `Authorization: Bearer` header merely because an exchange response
labels a token type. The SDK supplies the correct header. Human session JWTs use
`Authorization: Bearer`, a different credential path.
The client refreshes/exchanges that token as needed.
Service-account `workingTenantId` binds at exchange.
Do not add an `X-Tenant-Id` override to those requests.
The administration namespace requires a service account with the appropriate granted scopes.
An API key cannot gain `/admin/*` access by requesting another business scope.
Agents, workflows and consultation operations support the machine credential classes allowed by their actual gateway routes.
Some high-level client comments still say API-key-only; the current resources/routes supersede those comments.

### Minimal server example

`HopeClientOptions.baseUrl` is the gateway host; the transport owns `/api/v1` routing.
The following uses an already provisioned, scoped API key and a published agent whose schema accepts `text`.
The slug and schema are tenant-authored, so substitute the actual published contract.

```ts
import { HopeClient } from '@arcaai/vox-node';

const hope = new HopeClient({
  baseUrl: process.env.HOPE_API_URL!,
  apiKey: process.env.HOPE_API_KEY!,
});

const agents = await hope.agents.list({ task: 'TEXT_GENERATION' });
const agent = agents.find((item) => item.slug === 'note-writer');
if (!agent) throw new Error('Publish the tenant note-writer agent first.');

const run = await hope.agents.run('note-writer', { text: 'Synthetic visit text' });
for await (const chunk of run.text()) {
  process.stdout.write(chunk);
}
const output = await run.result();
```

The run input is flat for agents; do not wrap it in `{ input }` at the caller.
The server SDK's workflow `run(slug, input)` method applies the workflow envelope itself.
Do not reuse an agent body wrapper to call a workflow HTTP route by hand.
A generic output type documents a consumer expectation; it does not replace server schema validation.
The generated product types are a stronger integration aid when publishing contracts change.
Sources: [agents.ts](../../packages/vox-node/src/resources/agents.ts), [workflows.ts](../../packages/vox-node/src/resources/workflows.ts), [run-handle.ts](../../packages/vox-node/src/core/run-handle.ts).

For a published workflow, pass its actual input object directly and reuse a stable key
for retries of the same business intent:

```ts
const run = await hope.workflows.run('note-writer', { note: 'Synthetic visit text' }, { idempotencyKey: `note-${visitId}` });
const delivered = await run.result();
```

Here `visitId` is an identifier supplied by the host application, and `note` must exist in
that tenant's published workflow input schema. Reusing a key with an unchanged request body joins the corresponding run;
choosing a new key creates a new intent. Reusing a key with a different body returns
409 `IDEMPOTENCY_KEY_REUSED`. Disconnection does not cancel a run. Call
`run.cancel()` deliberately when the business action is cancellation. Awaiting it confirms
the cancellation request was sent; use `await run.wait()` to observe the terminal outcome.
Aborting a local wait also leaves the durable run running. Handle a refused,
failed or canceled result separately from successful completion; do not copy streamed
partial text into the clinical record as if it were the delivered result. See the
[client integration guide](../guides/client-integration-guide.md) for completion,
claim-check and reconnect procedures.

### Service-account client example

```ts
import { HopeClient } from '@arcaai/vox-node';

const hope = new HopeClient({
  baseUrl: process.env.HOPE_API_URL!,
  serviceAccount: {
    clientId: process.env.HOPE_SVC_CLIENT_ID!,
    clientSecret: process.env.HOPE_SVC_CLIENT_SECRET!,
    workingTenantId: process.env.HOPE_WORKING_TENANT_ID!,
  },
});

const available = await hope.workflows.list();
```

Provision the service account and scopes before expecting a call to succeed.
The sample does not create credentials or grant permissions.
Keep client secrets in a server secret store and never in browser bundle configuration.
Use the generated `hope.admin` surface for administration rather than guessing raw route shapes.
Verify an individual admin method against the generated declarations and gateway manifest.

### Consultations and audio

`hope.consultations.open(...)` returns a consultation handle.
The machine opener must supply the clinician identity required by the route.
A service account is the actor; it is not the clinician recorded as the treating doctor.
`departmentId` affects workflow/prompt assignment.
The source `language` describes what is spoken; output language is its own tenant policy.
The lifecycle has seven statuses and a separate processing marker.
A finished background job must not invent another consultation status.
Both SDKs use `X-Hope-Lifecycle: 2` for the current vocabulary.
Without it, the gateway can project status onto the legacy vocabulary.

The seven statuses are OPEN, RECORDING, PAUSED, STOPPED, APPROVED, CLOSED_COMPLETE and CLOSED_INCOMPLETE.
Processing includes IDLE, FINALIZING_TRANSCRIPT, SUMMARIZING, PROCESSING_ATTACHMENT, AWAITING_REVIEW and FAILED.
Use the shared `isNoteReady` semantics rather than `status === 'STOPPED'` alone.
Approval, close and reopen have version/concurrency behavior.
A guardrail hold is explicit state requiring the permitted resolution action.
Do not treat a hold as an invitation to retry inference until it clears.

For server audio that already exists, `hope.stt` creates sessions and builds `RealtimeSttSocket`.
The socket sends PCM16 little-endian mono frames and receives typed events.
The handshake uses a single-use ticket, never a JWT or key in a URL.
Reconnect requires a fresh ticket and the resume contract.
The server SDK does not capture microphones, run VAD or load ASR weights.
For a standalone live-audio workflow, use `runWithAudio` and its declared audio field.
Finalize audio to end capture while allowing the run to complete.

Batch transcriptions have their own audio-job namespace.
Use `hope.agents.transcriptionJob` or `waitForTranscription` for those ids.
Do not pass a transcription id to `hope.jobs`, which tracks consultation jobs.
Clinical summary submission is asynchronous; do not call removed synchronous summary routes.
Use current SDK methods instead of archived v1 compatibility examples.

### Browser provider and hook rules

`AgenticProvider` owns one isolated store per mounted provider.
Use the exported hooks/accessors rather than importing its internal store.
Browser `ApiConfig.baseUrl` includes `/api/v1`, unlike the server host example above.
A missing prefix can produce a plausible but incorrect root route and a 404.
`useArcaSession().open` opens the consultation before lifecycle/capture work.
`useConsultation` composes capture, lifecycle, attachments, feedback, notices and summaries.
Use its current return types instead of copying an older `audio.start/stop` sequence into new code.

A minimal provider shell, with caller-owned authentication, is:

```tsx
'use client';

import { AgenticProvider } from '@arcaai/vox/core';
import type { AgenticConfig } from '@arcaai/vox/core';

export function ClinicalSdkRoot({ config, children }: { config: AgenticConfig; children: React.ReactNode }) {
  return <AgenticProvider config={config}>{children}</AgenticProvider>;
}
```

The host chooses an authentication architecture appropriate to its application.
This wrapper is not a recommendation to embed a service-account secret or privileged key in a browser.
The console's mandatory architecture is its encrypted-cookie BFF.
Provider tenant switches clear tenant session data before resolving the new configuration.
Persistence uses tenant/user namespacing.
Cross-tab channels and cryptographic keys remain tenant scoped.
Keep those isolation patterns when adding a hook or SDK cache.

### Code generation and release checks

`vox-codegen --tenant` types consultation-context schemas using supported JWT or service-account credentials.
The API-key mode types published agents/workflows.
Prefer environment credential inputs over argv values visible in process listings.
`vox-node-codegen` is a private build tool for the administration surface.
It is not the context-schema generator.
The Changesets fixed group keeps the SDK family aligned.
Use the repository release workflow instead of independently bumping one linked package.
Consumer exports and zero-runtime-dependency checks matter for the server SDK.
Logger/tracing hooks must keep request bodies and secrets out of diagnostics.

## 10. Console and shared UI implementation

Read [apps/admin-console/AGENTS.md](../../apps/admin-console/AGENTS.md) and the applicable frontend skills.
The console is a Next.js App Router app, not a Vite/TanStack Router app.
Pages/layouts/route handlers live under `src/app`.
Feature code belongs under `src/features`.
Cross-feature helpers and UI composition live under `src/shared`.
Server-only session/proxy logic belongs under `src/server` with `server-only` guards.
Features must not import each other to bypass this ownership model.

The [Next config](../../apps/admin-console/next.config.ts) transpiles `@arcaai/ui` and builds standalone output.
It also carries upload/body-size and traced-file behavior required by the deployment image.
Do not simplify those settings without validating the scenario their comments document.
Cache Components are not enabled in that config.
Adopting them is a separate deliberate migration, not an incidental performance flag.
Keep interactive behavior at client leaves and use server components for routing/shell work where practical.

### BFF and state

Tokens are sealed in encrypted httpOnly session cookies.
The [hope proxy](../../apps/admin-console/src/server/hope-proxy.ts) attaches gateway authentication and working-tenant context.
It passes concurrency headers and opts into the current lifecycle vocabulary.
Do not move tokens to localStorage or pass them through ordinary page props.
SSE/WS can use direct gateway streams with narrowly scoped single-use tickets.
TanStack Query owns server state.
Zustand owns pure client interaction state.
URL search parameters own shareable grid/filter state.
Do not fetch application data in component `useEffect`.

### Screen composition

Use the existing `ScreenTemplate` page frame.
Use `AdminDataGrid` and its query/persistence adapters for full-page lists.
Use the shared detail drawer for record details and longer edits.
Give real grids stable ids and use the shared personalization persistence path.
Use the shared JSON/code editor when editing structured values.
A page's visible navigation, route guard and tenant requirement must agree.
Feature gates are console visibility controls and do not replace backend authorization.
`console.tools.mcp.enabled` is currently in `LOCKED_OFF_GATES`; the console parks
Tools & MCP regardless of its backend setting. See [feature-gate keys](../../apps/admin-console/src/shared/feature-gates/keys.ts).

Read [nav-config.ts](../../apps/admin-console/src/shared/navigation/nav-config.ts) for the current navigation inventory.
Do not enumerate screens from an old capabilities screenshot or Figma allocation ledger alone.
Global-tier access and working-tenant data selection are different concerns.
A super-admin-only page can still require a working tenant to read tenant-scoped data.
Playground screens live outside the tenant-only tier and can be open to all signed-in callers.
Keep nav tests aligned with any deliberate information architecture change.

### Shared components and accessibility

Extend shared primitives in `packages/ui` instead of copying them into a feature.
Use React 19 function components with ref-as-prop conventions.
Use `cva` variants, `data-slot` attributes and `cn()` class composition.
The canonical token source is [globals.css](../../packages/ui/src/styles/globals.css).
The shared Tailwind JavaScript package is not the theme authority.
Use semantic tokens and verify light/dark states.
Check focus, keyboard access, labeling, errors, reduced motion and responsive behavior.
A successful build does not prove a dialog, grid or form is usable.
Use the Next runtime verification skill when changing the running console.
Use Storybook and component testing when modifying shared primitives.

The repository requires WCAG 2.2 AA behavior, not an automated score alone. Use semantic
controls, associated labels and descriptions, visible keyboard focus, dialog focus return,
announced asynchronous status, and errors connected to their fields. Meet the project target
sizes (at least 32px for pointer controls and 44px on touch surfaces), support reduced motion,
and never convey status through color alone. Verify both themes, keyboard-only interaction,
200% zoom/reflow and the screen's axe scan with zero violations. Provide alternatives for
drag actions and keep sticky UI from obscuring focused controls. See the
[UX and accessibility rules](../../.claude/rules/11-ux-ui-principles.md).

Use container-first responsive layout, fluid spacing/type and bounded content rather than
fixed desktop dimensions. Exercise narrow and wide layouts, long translated labels, validation
errors, empty/loading/failure states and overflowing tables. Loading uses content-shaped
skeletons in the appropriate boundary, not a blank page or full-page spinner. Shared tokens
in Tailwind v4 remain the visual authority; avoid raw color literals, a second UI toolkit or
forked primitives. Read the matching project skills for responsive design, accessibility,
Tailwind and shadcn when implementing those surfaces. The source
[design workflow](../../.claude/rules/12-design-workflow.md) requires a useful screen brief;
a Figma frame can inform it but does not gate nonvisual implementation.

## 11. Verification by changed surface

Select checks for the changed package and the contracts it affects.
Do not run destructive setup as a reflex to a unit-test failure.
Read command definitions before using an aggregate.
A command name ending in `format` commonly rewrites files; `format:check` is the validation form.
A package lacking a `lint` script is not automatically covered by `turbo lint`.
A passing aggregate only establishes coverage for what its script actually invokes.

### TypeScript check matrix

| Surface                                | Build/type check                                                | Behavior check                            | Additional check                                                            |
| -------------------------------------- | --------------------------------------------------------------- | ----------------------------------------- | --------------------------------------------------------------------------- |
| API                                    | `pnpm api:build`, `pnpm api:typecheck`                          | `pnpm api:test`                           | `pnpm api:lint`, targeted API E2E and contract checks                       |
| Admin console                          | `pnpm admin:build`, `pnpm admin:typecheck`                      | `pnpm admin:test`                         | `pnpm admin:lint`, running-browser verification                             |
| Database                               | `pnpm --filter @arcaai/database build`; package `typecheck`     | `pnpm --filter @arcaai/database test`     | Schema/migration review; generated client and scope lists                   |
| Domains                                | `pnpm --filter @arcaai/domains build`; package `typecheck`      | `pnpm --filter @arcaai/domains test`      | Package `lint`, generation checks and tenant/OCC tests                      |
| Applications                           | `pnpm --filter @arcaai/applications build`; package `typecheck` | `pnpm --filter @arcaai/applications test` | Package `lint`, DTO/sys-event/tenant assertions                             |
| Browser SDK                            | `pnpm sdk:build`, `pnpm sdk:typecheck`                          | `pnpm sdk:test`                           | `pnpm sdk:lint`; relevant package E2E                                       |
| Server SDK                             | `pnpm sdk-node:build`, `pnpm sdk-node:typecheck`                | `pnpm sdk-node:test`                      | `pnpm sdk-node:lint`, `pnpm sdk-node:check:exports`, admin generation check |
| UI                                     | `pnpm ui:build`, `pnpm ui:typecheck`                            | `pnpm ui:test` when UI is changed         | `pnpm ui:lint`, component tests, stories, themes/accessibility              |
| room / stt / pipeline                  | Each package `build`, `typecheck`                               | Each package `test`                       | Each package `lint`; transport/capture E2E as relevant                      |
| async-contract                         | Package `build`, `typecheck`, `lint`                            | Package `test`                            | Python mirror and fixture parity                                            |
| workflow-contract                      | Package `build`, `typecheck`, `lint`                            | Package `test`                            | Python mirror, interpreter and compile/publish contracts                    |
| json-schema-subset                     | Package `build`, `typecheck`, `lint`                            | Package `test`                            | Consumers that author/validate the changed schema feature                   |
| vox-codegen / vox-node-codegen         | Each package `build`, `typecheck`, `lint`                       | Each package `test`                       | Generated diff/consumer compile contract                                    |
| exceptions                             | Package `build`, `typecheck`, `lint`                            | Package `test`                            | API mapping for changed exception semantics                                 |
| types / utils                          | Each package `build`, `typecheck`                               | Each package `test`                       | No package lint script in inspected manifests; validate consumers           |
| tools                                  | Package `typecheck`                                             | Targeted generator checks                 | No standard package test/build/lint script; review generator diffs          |
| config packages/internal ESLint plugin | Consumer checks                                                 | Relevant plugin/native tests if present   | These manifests do not declare ordinary package suites                      |

Invoke scripts separately unless using an established aggregate.
For example, `pnpm --filter @arcaai/domains build` and then `pnpm --filter @arcaai/domains test`.
Do not assume `pnpm --filter <package> build lint test` runs three scripts; it can pass extra words to one command.
The package's [manifest](../../package.json) and Turbo task graph remain the command authorities.
Builds can depend on generated database client and upstream package builds.
Prefer the root targeted build alias when it includes the intended dependency closure.

### Python check matrix

| Surface              | Normal commands                                                                          | Extra compatibility checks                                                |
| -------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| STT                  | `pnpm stt:test`, `stt:lint`, `stt:typecheck`, `stt:format:check`                         | Resolved spec parity, stream/callback contracts, separate worker behavior |
| Text                 | `pnpm text:test`, `text:lint`, `text:typecheck`, `text:format:check`                     | BYOK/provider behavior, stream resume, async-envelope parity              |
| Guardrail            | `pnpm guardrail:test`, `guardrail:lint`, `guardrail:typecheck`, `guardrail:format:check` | Tenant SQL cascade and failure posture, delegated inference boundaries    |
| NLP                  | `pnpm nlp:test`, `nlp:lint`, `nlp:typecheck`, `nlp:format:check`                         | Factory middleware, classification/NER contract and residency             |
| Harness              | `pnpm harness:test`, `harness:lint`, `harness:typecheck`, `harness:format:check`         | Temporal replay and cross-language workflow fixtures                      |
| TTS                  | `pnpm tts:test`, `tts:lint`, `tts:typecheck`, `tts:format:check`                         | Resolved TTS spec and stream behavior                                     |
| vLLM                 | `pnpm vllm:test`, `vllm:lint`, `vllm:typecheck`, `vllm:format:check`                     | OpenAI wire, auth/tenant/cancel behavior and separate lockfile            |
| py-env               | `pnpm py-env:test`, `py-env:lint`, `py-env:typecheck`                                    | TS/env mirror and worktree source guard                                   |
| py-obs               | `pnpm py-obs:test`, `py-obs:lint`, `py-obs:typecheck`                                    | `pnpm test:obs-parity` and health parity as appropriate                   |
| py-otel              | `pnpm py-otel:test`, `py-otel:lint`, `py-otel:typecheck`                                 | Queue/stream trace propagation consumers                                  |
| py-async-contract    | Direct conda pytest using its project                                                    | TS counterpart and normative fixtures                                     |
| py-workflow-contract | Direct conda pytest using its project                                                    | TS compiled-config and data-contract fixtures                             |
| py-runtime-models    | Direct conda pytest against package tests                                                | Both synchronous/async cache conformance and consumer services            |

Commands for shared packages without root test aliases:

```sh
conda run -n arcaenv --no-capture-output pytest packages/py-async-contract
conda run -n arcaenv --no-capture-output pytest packages/py-workflow-contract
conda run -n arcaenv --no-capture-output pytest packages/py-runtime-models
```

Use each project's mypy/ruff configuration for direct lint/type commands.
The current `test:py` aggregate includes py-env, py-otel, py-obs, observability/health parity and the six main services.
It omits vLLM and the direct async-contract/workflow-contract/runtime-model packages' own suites.
The `lint:py` and `typecheck:py` aggregates omit some shared packages, including py-obs, and vLLM.
A change in one of those packages needs its explicit commands even if the aggregate passed.
`format:all` is a mutating formatter, not a read-only quality check.

### Test environments and safety

Unit tests should mock repository/infrastructure dependencies rather than require a live cluster.
Integration tests have their own root config and run sequentially against isolated test infrastructure.
API E2E uses Playwright and a live test gateway, normally on port 8968.
The [Playwright config](../../playwright.config.ts) is the source for projects and inference/exclusive/isolated subsets.
The [global setup](../../tests/setup/playwright.global-setup.ts) can reset and seed the test database.
Read it before running a single spec against an existing seeded environment.
`RESET_DB=false` opts out of that destructive setup step when appropriate.
Do not treat `SKIP_DB_PRECHECK` as a fix for an infrastructure test that really needs a database.
A targeted command uses dotenv plus Playwright directly so the filter reaches the runner.

```sh
RESET_DB=false pnpm exec dotenv -e .env.test -- pnpm exec playwright test apps/api/tests/e2e/optimistic-locking.spec.ts
```

That example assumes the test gateway and seeded test infrastructure are already running.
It was verified as a script shape against the repository, not executed in this documentation audit.
The UI unit suite is owner-scoped: run it when changing `packages/ui`, not as an unrelated gate for every backend change.
When an aggregate surfaces an unrelated UI failure, report scope instead of expanding the task into UI repairs.
No verification should reset another writer's test database without coordination.

### Worktree provenance

Python editable installs can point to the primary checkout even when pytest runs from another worktree.
Each service's pytest `pythonpath` and source-tree guard exist to catch that false-green failure.
The launcher also exports the invoking tree's source paths and verifies them.
Do not remove the guard to make a worktree suite pass.
Fix source resolution or run the intended checkout explicitly.
Read [.claude/rules/14-multi-agent-worktrees.md](../../.claude/rules/14-multi-agent-worktrees.md) before parallel implementation.
Read-only exploration needs no worktree; parallel writers require isolated ownership.
The orchestrator owns shared database/infrastructure/install/merge operations.
Do not infer the user's merge target from a historical branch name.

## 12. Deployment and integration boundaries

This repository owns application code, images and image-build/promote CI.
The sibling `hope-v2-deployment` repository owns Kubernetes/Argo/Kustomize manifests.
The current checkout has no `deployment/` directory; the contrary description in older rules is stale.
Read the [infrastructure README](../../infrastructure/README.md) and the sibling deployment repository for the current ownership split.
Do not recreate an in-repo deployment-manifest tree.
Use the deployment repository's current README and render checks when changing a workload.
Historical infrastructure notes are not live cluster inventory.

Local Compose definitions live under `infrastructure/docker` and isolated test definitions under `tests`.
A development setup command can reset/reseed data; consult the local-development companion before running it.
Cluster delivery follows image build/scan/promotion and GitOps state.
Do not make a lasting deployment change through a live UI or ad-hoc cluster edit.
Digest pins, promotion freshness and environment overlays belong to the deployment workflow.
Do not copy LAN endpoints or cluster-specific secrets into application defaults.

Existing integrations include object storage, Vault, Redis/BullMQ/Streams, Temporal, Qdrant, text/model providers, identity providers, webhooks and MCP connectors.
Use their owning application adapters and configuration resolvers.
The presence of a dependency in a manifest does not establish that an integration is enabled for every tenant.
Test enabled, absent and explicit-disabled configuration states.
For callbacks/webhooks, preserve tenant binding, signature verification and idempotent retry behavior.
The server SDK exports webhook signature helpers; delivery verification and inbound trigger signing use distinct headers/contracts.
Do not conflate those two signed payload formats.

### Protocol selection and integration procedure

| Boundary                  | Contract to use                                       | Required behavior                                                                                                                |
| ------------------------- | ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Public application REST   | Gateway origin plus `/api/v1`                         | Declared DTOs, correct credential class/scopes, tenant binding and version headers on protected mutations                        |
| Console requests          | Same-origin BFF `/api/hope/*`                         | Encrypted httpOnly session; server attaches gateway credentials and selected tenant                                              |
| Consultation state/events | Current lifecycle REST and SSE                        | Send lifecycle version 2; preserve event sequence/replay and separate processing from capture                                    |
| Realtime STT              | Gateway-issued session/ticket and `/ws/stt/stream`    | PCM framing and SDK transport contract, fresh single-use tickets, explicit finalization                                          |
| Agent/workflow runs       | SDK RunHandle over run protocol v2                    | Idempotent start, event/resume contract, terminal result or verified claim-check; socket support does not imply SSE-style replay |
| Internal Python HTTP      | Owning service's API, behind the gateway/peer client  | `X-Service-Token`, mandatory tenant identity for tenant work, bounded timeout/retry and declared failure posture                 |
| Worker/stream messages    | Shared async envelope and transport-specific contract | Tenant, correlation, causation, schema version, idempotency and ack/replay semantics                                             |
| Durable orchestration     | Temporal workflow/activity contracts                  | Deterministic workflow, idempotent activities, bounded retries and replay compatibility                                          |
| External notification     | Existing webhook delivery contract                    | Verify exact signature scheme on raw bytes, replay controls, least-privilege fetch of claim-check content                        |
| vLLM inference            | Serving shell's `/v1/*` contract                      | Service auth plus tenant identity; gateway `/api/v1` routes are a different API                                                  |

An internal callback can have a different tenant-header and credential contract. STT
segment ingest requires `X-Internal-Tenant-Id` matching its body tenant, the reserved
internal API-key scope, and `X-Internal-Service-Key` for the privileged tenant pin. Do
not send the ordinary peer-call `X-Tenant-Id` as a substitute: a cross-tenant worker
callback can be rejected before reaching its handler. Ordinary tenant-scoped peer HTTP
calls still require `X-Tenant-Id`. Read the [STT internal controller](../../apps/api/src/modules/internal/stt-internal.controller.ts)
and the owning DTO rather than copying one transport's header convention onto another.

To add an integration:

1. Identify the owning application adapter/service and public contract. Define inputs,
   outputs, asynchronous completion, error codes, cancellation and data sensitivity.
2. Decide configuration and credential ownership. Add registry/schema fields at the
   appropriate tenant or platform tier, with a clear absent/disabled/invalid state. Do not
   turn a tenant-owned provider into a process-wide environment key.
3. Preserve the effective tenant through HTTP, queues, callbacks, caches and retries.
   Do not trust a user-supplied tenant identifier as authorization. Authenticate internal
   peers and validate callback identity before accepting clinical results.
4. Use least-privilege credential scopes and abilities. Test both credential classes if
   the route claims to support both; administration is not opened by a business API key.
5. Add timeouts and cancellation; bound retries to transient failures and retry only
   operations whose idempotency contract permits it. A 412 requires reconciliation, a
   permanent validation refusal requires correction, and a 429 requires the advertised
   backoff. Do not repeatedly issue a new billable run on every disconnect.
6. Validate provider responses at the boundary and map errors into the established
   vocabulary. Preserve request/trace correlation without logging clinical payloads or
   credentials. Never fabricate a successful label or safety verdict during an outage.
7. Add positive and negative contract tests, tenant-isolation tests, duplicate/replay
   behavior and failure/posture tests. Update both language mirrors and their fixture
   parity if changing a shared contract.
8. Update API artifacts, SDK types and generated consumers, provider setup instructions
   and the affected console procedure. Verify the configured integration with synthetic
   data in its intended environment and report any unexercised external dependency.

For a consuming application, the onboarding handoff consists of the tenant key, stable
department/staff/patient identifier contract, published agent/workflow slugs and schema
versions, configured allowed origin, credential/scopes and result-consumption policy.
Use the [console guide](./admin-console-user-guide.md) for the administrative half and
[client integration guide](../guides/client-integration-guide.md) for extended consumer
examples. Send credentials through an approved secure channel, separately from general
documentation. Publication does not automatically install a provider or assign the workflow.

## 13. Review checklist

A reviewer should be able to answer these questions from the diff and its verification evidence:

- Is each change in the package that owns the behavior?
- Are DTO, schema, generated-artifact and consumer changes consistent?
- Does every tenant-scoped read/write/cache preserve the tenant boundary?
- Does content remain tenant-owned while configuration cascades only on absence?
- Are privilege 403s distinguished from foreign-resource 404s?
- Are consent, tenant restore locks, origin binding and stream ownership preserved?
- Does a versioned write require and atomically honor the expected version?
- Are secrets encrypted, write-only and excluded from events/logs?
- Are successful mutations audited through the established sys-event path?
- Are database/migration effects explicit and reviewed?
- Does a protocol change pass both language fixtures and the relevant SDK consumers?
- Are Temporal scheduling/replay and retry/idempotency effects understood?
- Does a UI change work in a running app with keyboard, themes and responsive layout?
- Do the reported checks cover the changed packages, including omissions in aggregates?
- Are limitations and unrun checks stated honestly?

## 14. Known drift and limits of this guide

The repository rules are normative developer instructions but some descriptive statements lag current source.
The following findings were verified during this audit and should not be copied into new onboarding prose:

| Older statement                                                    | Current evidence / correction                                                                                 |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| TypeScript 5.9 or Vitest 4 / ESLint 9 as the current root baseline | Root manifest declares TypeScript 6, Vitest 5 and ESLint 10 ranges                                            |
| SDK release 3.x/4.x as the current family version                  | Eight linked SDK-family manifests declare 5.1.0                                                               |
| Every Python app shares only root uv.lock                          | apps/vllm is separate and owns its own lockfile                                                               |
| All services use main:create_app                                   | NLP launches nlp.app:get_app; vLLM has its own factory                                                        |
| Python services never self-register                                | Several lifespans register release/instance heartbeats through hope_env                                       |
| Global guard chain stops at auth/SSE/OCC                           | Current chain includes CLS, tenant restore lock, consent and origin binding                                   |
| The validation pipe is constructed inline in main.ts               | main.ts delegates to createGlobalValidationPipe with PHI-safe violation logging                               |
| One TS env loader is imported by every consumer                    | Database has a policy mirror and Next config has a local development load path                                |
| All Python checks are covered by test:py/lint:py/typecheck:py      | vLLM and several shared-package checks require explicit invocation                                            |
| vox-node workflows/agents are API-key-only                         | Current resource implementations support service accounts with matching scopes                                |
| Browser SDK and server SDK take the same base URL form             | Browser includes /api/v1; server client example uses the gateway host                                         |
| A package.json named generated implies scaffolding is safe         | Only gen:model is routine scaffolding; entities/factories reconcile and mapper/repository paths are hazardous |
| API E2E defaults to development port 8868                          | Current root Playwright default is test port 8968/api/v1                                                      |
| Every package has a package lint/test/build command                | Config/tools/types/utils manifests have meaningful differences listed above                                   |
| Nullable repository reads always require a custom catch            | Current Repository provides findByIdOrNull for expected absence                                               |
| In-repo deployment/README.md and vault-agent still exist           | Current deployment/ tree is absent; infrastructure README describes the sibling ownership split               |
| Platform fallback is the customer Global tenant                    | SYSTEM is the platform tier; Global is a customer/build tenant                                                |
| There is an extant @arcaai/logger package                          | Shared logging lives in applications; no logger workspace manifest exists                                     |

These are documentation corrections, not an instruction to refactor unrelated production code.
No deployed version, credential, runtime health or cluster topology was asserted by this source-only audit.
Re-run package inventory and selected checks when updating this guide after architectural changes.
Keep [local-development.md](./local-development.md), this guide and [admin-console-user-guide.md](./admin-console-user-guide.md) linked as separate operational, implementation and product references.

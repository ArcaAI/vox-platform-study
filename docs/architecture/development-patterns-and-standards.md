# HOPE — Development Patterns and Standards

The conventions the code actually follows, with the file and symbol that proves each one. It is the primary code-pattern reference for agents and engineers.

Last verified: 2026-11-30 against hope-v2@9454ba28f

See also: [configuration-storage-classification.md](./configuration-storage-classification.md) · [api-request-pipeline.md](./api-request-pipeline.md) · [data-and-domain-model.md](./data-and-domain-model.md) · [`.claude/rules/README.md`](../../.claude/rules/README.md)

Contents: [1. Backend DDD patterns](#1-backend-ddd-patterns) · [2. Python service patterns](#2-python-service-patterns) · [3. Frontend patterns](#3-frontend-patterns) · [4. Testing standards](#4-testing-standards) · [5. Tooling and process](#5-tooling-and-process) · [6. Cross-cutting integrity standards](#6-cross-cutting-integrity-standards) · [7. Known internal inconsistencies](#7-known-internal-inconsistencies) · [8. Quick reference](#8-quick-reference)

How to read the citations: each one links the file and names the symbol. Line numbers are deliberately left out because they drift; search the file for the symbol. Command-level how-to (starting the stack, per-suite runners, troubleshooting) is in [development-guide.md](../operations/development-guide.md).

Monorepo shape: Turborepo + pnpm workspace ([`pnpm-workspace.yaml`](../../pnpm-workspace.yaml): `apps/*`, `packages/*`, `packages/agentic-sdk-v2/examples/*`). The pinned tool versions (pnpm via `packageManager`, TypeScript, Prisma, NestJS, Vitest) are in the root [`package.json`](../../package.json); Python is 3.11 in the shared conda env `arcaenv`, resolved by one uv workspace ([`pyproject.toml`](../../pyproject.toml) + `uv.lock`).

---

## 1. Backend DDD patterns

Layering (lint-enforced, see [1.7](#17-dependency-direction-rules)): `packages/database` → `packages/domains` → `packages/applications` → `apps/api`.

### 1.1 Prisma schema conventions

The schema is multi-file: `packages/database/src/prisma/db_main/*.prisma`. [`schema.prisma`](../../packages/database/src/prisma/db_main/schema.prisma) holds only the datasource and generator; models live in per-domain files; enums are centralised in [`enums.prisma`](../../packages/database/src/prisma/db_main/enums.prisma).

- Datasource: PostgreSQL, schemas `["public", "core"]`, `vector` extension; every model declares `@@schema("core")`.
- Generator: Prisma 7 `prisma-client` provider, output `packages/database/src/generated/core-prisma-client`, preview features `fullTextSearchPostgres`, `postgresqlExtensions`, `relationJoins`, `views`, `typedSql`.

Every model follows the same field-section order — meta → tenant → core → resource status → audit → tags → relations → named indexes. Exemplar: `model UserRoleAssignment` in [`user.prisma`](../../packages/database/src/prisma/db_main/user.prisma):

```prisma
model UserRoleAssignment {
  // meta fields
  metaData Json?  @map("_metadata") @db.JsonB
  version  Int    @default(1) @map("_version")
  id       String @id @default(uuid(7))

  // multi tenant fields
  tenantId String
  // ... core fields, resource status fields, audit fields, relations ...
  @@unique([userId, roleId, tenantId], name: "UserRoleAssignment_userId_roleId_tenantId_unique")
  @@index([tenantId], name: "UserRoleAssignment_tenantId_idx")
  @@schema("core")
}
```

| Concern | Convention |
|---|---|
| id | `String @id @default(uuid(7))` — UUIDv7, sortable. No autoincrement or cuid. |
| Meta | `metaData Json? @map("_metadata") @db.JsonB` and `version Int @default(1) @map("_version")` first. `_version` is the optimistic-concurrency counter and is never written by mappers. |
| Tenant | `tenantId String` (NOT NULL, no default) on tenant-scoped models. `NULL = global` is banned; platform-wide rows use the SYSTEM tenant `00000000-0000-0000-0000-000000000000`. |
| Soft delete | `resourceStatus ResourceStatusType @default(ENABLED)` + `resourceStatusUpdatedAt DateTime?` + `resourceStatusUpdatedBy String?`. Statuses `ENABLED, DISABLED, SUSPENDED, ARCHIVED, DELETED`. Tables that omit it (version history, WORM audit tables such as `HarnessAuditEvent`, `TranscriptionJob` with its own status enum) must be in `MODELS_WITHOUT_SOFT_DELETE` in [`client.ts`](../../packages/database/src/client.ts). |
| Audit | `createdBy String? @default("60000000-0000-0000-0000-000000000000")` (system user), `updatedBy String?`, `createdAt DateTime @default(now())`, `updatedAt DateTime @updatedAt`. |
| Tags | `tags String[] @default([])` when applicable. |
| Indexes | Explicit names (`@@index([tenantId], name: "Model_tenantId_idx")`); always index `tenantId` and FKs; composite uniques include `tenantId`. |
| Enums | PascalCase names, SCREAMING_CASE members, `@@schema("core")`, in `enums.prisma`. |

### 1.2 Migration workflow

- Config: root [`prisma.config.ts`](../../prisma.config.ts) (Prisma 7 `defineConfig`) points at `packages/database/src/prisma/db_main` and its `migrations/`. It resolves the env file through the shared contract ([5.7](#57-env-file-strategy)).
- Scripts (root `package.json` delegates to [`packages/database/package.json`](../../packages/database/package.json)): `pnpm db:migrate` (`prisma migrate dev` + barrel regeneration), `db:migrate:create` (`--create-only`), `db:migrate:deploy`, `db:migrate:status`, `db:push` / `db:push:force`, `db:generate` (also regenerates the barrel via `@arcaai/tools generate-prisma-index`), `db:seed`, `db:studio`.
- Migration folders are named `<timestamp>_task_<nnn>_<snake_case_description>` (e.g. `20260925043212_task_1006_drop_asr_pipeline_and_stt_config`). Never edit committed migration SQL. Full procedure: [`.claude/rules/02-database-prisma.md`](../../.claude/rules/02-database-prisma.md).
- Seeds live in `packages/database/src/prisma/db_main/seed/` (phased, FK-ordered `NN-name.ts`); reserved ids such as `SYSTEM_TENANT_ID` and `SEED_TENANT_ID` are in [`seed/00-constants.ts`](../../packages/database/src/prisma/db_main/seed/00-constants.ts).
- PgBouncer (from the [`client.ts`](../../packages/database/src/client.ts) docstring): migrations use `DIRECT_URL`; pool size comes from `PRISMA_PG_MAX`, not the v6 `connection_limit` URL parameter.

### 1.3 Prisma client access tiers (load-bearing)

[`client.ts`](../../packages/database/src/client.ts) composes two `$extends` extensions — soft-delete filtering and tenant-scope injection — into the default client returned by `getExtendedPrismaClient()`.

- DO use `getExtendedPrismaClient()` (in NestJS, `CoreDatabaseService.client`). It injects `tenantId` into reads and writes of the models in `TENANT_SCOPED_MODELS` and filters `resourceStatus: { not: 'DELETED' }` on reads.
- DON'T import `getPlatformAdminPrismaClient_Unscoped` — it bypasses both extensions. ESLint blocks it everywhere except seeds, back-fill scripts, test fixtures and `CoreDatabaseService.baseClient` ([1.7](#17-dependency-direction-rules)).
- Tenant scope ([`tenant-scope.ts`](../../packages/database/src/extensions/tenant-scope.ts)): `TENANT_SCOPED_MODELS` mirrors the schema; `User*` identity tables are deliberately global (membership is `UserRoleAssignment` / `UserDepartment`). `SYSTEM_SHARED_READ_MODELS` widens READS of the platform catalogues (configuration, never content — see the content-vs-configuration rule in [`.claude/rules/00-project-context.md`](../../.claude/rules/00-project-context.md)) to `tenantId IN [caller, SYSTEM]`; writes are never widened. The set is the source of truth — read it there rather than copying it. The tenant id comes from a host-registered provider; NestJS wires the CLS-backed one in [`tenant-context.provider.ts`](../../apps/api/src/database/tenant-context.provider.ts). Without a provider the extension is pass-through (seeds, CLI).

### 1.4 Domain layer (`packages/domains`)

Folder layout: `entities/generated/core/`, `factories/generated/core/`, `mappers/generated/core/`, `models/generated/core/`, `repositories/generated/core/` — one file per Prisma model (`XxxEntity.ts`, `XxxFactory.ts`, `XxxEntityMapper.ts`, `XxxModel.ts`, `XxxRepository.ts`). Hand-written repository extensions live outside `generated/`.

Only `pnpm gen:model` scaffolds (from the Prisma DMMF). `gen:entity` and `gen:factory` are barrel reconcilers and schema-coverage checkers that never create files; `gen:mapper` is destructive (it strips the `_version` OCC guard) and `gen:repository` is broken — both route through [`scripts/gen-guard.sh`](../../scripts/gen-guard.sh). Entities, factories, mappers and repositories are therefore hand-authored; the new-model checklist is in [`.claude/rules/03-domain-layer.md`](../../.claude/rules/03-domain-layer.md). CI drift gates `generate-data-model-check`, `generate-data-entity-check` and `generate-factory-check` live in [`.gitlab/ci/validate.yml`](../../.gitlab/ci/validate.yml).

Exemplar trio — Department:

- **Entity** — `DepartmentEntity` in [`DepartmentEntity.ts`](../../packages/domains/src/entities/generated/core/DepartmentEntity.ts): extends `BaseTenantEntity`, private fields, getters/setters routed through `setProperty()` (change tracking on `BaseEntity`, [`base.entity.ts`](../../packages/domains/src/common/baseEntity/base.entity.ts)), a `validate()` override and domain methods. Base hierarchy (`packages/domains/src/common/baseEntity/`): `BaseEntity` → `BaseAggregate` (`addEvent()` / `publishEvents()` for `DomainEvent`s) → `BaseTenantEntity` (`tenantId`) → `BaseTaggedEntity` (`tags`).
- **Factory** — `DepartmentFactory.CreateDepartment(props)` in [`DepartmentFactory.ts`](../../packages/domains/src/factories/generated/core/DepartmentFactory.ts): static `CreateXxx` methods, `generateId()` (UUIDv7, [`generateId.ts`](../../packages/domains/src/utils/generateId.ts)), defaults applied with `??`.
- **Mapper** — `DepartmentEntityMapper` in [`DepartmentEntityMapper.ts`](../../packages/domains/src/mappers/generated/core/DepartmentEntityMapper.ts): extends `BaseMapper<Entity, Model>`, implements `toPersistence` / `toPersistenceChanges` / `toDomainEntity`, and strips the DB-owned `version` field from every write path (`FIELDS_NOT_WRITABLE = ['version']`).
- **Repository** — `DepartmentRepository` in [`DepartmentRepository.ts`](../../packages/domains/src/repositories/generated/core/DepartmentRepository.ts):

```ts
@Injectable()
export class DepartmentRepository extends Repository<DepartmentEntity, Department> {
  constructor(private readonly unitOfWorkService: CoreUnitOfWorkService) {
    super(unitOfWorkService, 'department', DepartmentEntityMapper.getInstance());
  }
```

Base `Repository` methods ([`repository.ts`](../../packages/domains/src/common/repository.ts)): `create`, `findById`, `findByIdOrNull`, `findFirst`, `findAll`, `count`, `update`, `updateWithVersion` (compare-and-set on `_version`, throws `OptimisticConcurrencyException`), `delete` (hard — avoid), `softDelete`, `restore`. `softDelete` / `restore` set `resourceStatus`, stamp `resourceStatusUpdatedAt/By`, increment `version`, and throw for models in `MODELS_WITHOUT_SOFT_DELETE`.

`findById` and `findFirst` THROW `DataNotFoundException` on no match. For an optional read (a not-yet-materialised config row, an existence probe) use `findByIdOrNull`, `findAll(...)[0] ?? null`, or catch and map the exception. An uncaught throw becomes a 404 for the whole request.

Validation placement: structural invariants in `entity.validate()`; business and cross-aggregate rules in application services with the tenant guards ([1.5](#15-application-layer-packagesapplications)); DTO shape at the HTTP boundary ([1.6](#16-api-layer-appsapi)).

Registration: every repository is provided and exported by `CoreDatabaseModule` ([`core.database.module.ts`](../../packages/domains/src/common/databaseServices/core/core.database.module.ts)). Barrel `index.ts` files must be updated (CI checks them).

### 1.5 Application layer (`packages/applications`)

Service folder pattern (mirrored across `services/*`; exemplar `packages/applications/src/services/department/`):

```
department/
├── IDepartmentService.ts          # Symbol injection token + interface
├── department.service.ts          # @Injectable class extends BaseService
├── department.service.module.ts   # NestJS module
├── department.dto.mapper.ts       # Entity -> Response DTO (static methods)
├── dto/                           # create-*.request.ts, update-*.request.ts, *.response.ts
├── __tests__/                     # Vitest unit tests
└── index.ts                       # barrel
```

- Services extend `BaseService` ([`base.service.ts`](../../packages/applications/src/common/base.service.ts)): `broadcastSysEvent(type, data)`, `updateEntity(entity, dto)` (change-tracked updates), and CLS-backed getters `requestUser`, `requestUserId`, `tenantId` plus request metadata.
- DI is interface-token based: `export const IDepartmentService = Symbol(...)`; the module provides `{ provide: IDepartmentService, useClass: DepartmentService }`; controllers inject with `@Inject(IDepartmentService)`.
- Module registration ([`department.service.module.ts`](../../packages/applications/src/services/department/department.service.module.ts)): import `CommonServiceModule` ([`common.service.module.ts`](../../packages/applications/src/services/baseServices/common.service.module.ts) — config, secrets, redis, storage, health, observability) and `CoreDatabaseModule`; provide and export both the token and the class.
- Sys-events after EVERY mutation (and reads, as `ResourceViewed`) via `this.broadcastSysEvent(...)` with `SysEventType` from [`sysEventType.enum.ts`](../../packages/domains/src/enums/sysEventType.enum.ts). From `DepartmentService.create` ([`department.service.ts`](../../packages/applications/src/services/department/department.service.ts)):

```ts
const saved = await this.departmentRepository.create(department);

this.broadcastSysEvent(SysEventType.ResourceCreated, {
  resourceId: saved.id,
  createdAt: saved.createdAt,
  data: { code: dto.code, name: dto.name },
});

return DepartmentDtoMapper.toResponse(saved);
```

  `SysEventService` ([`sysEvent.service.ts`](../../packages/applications/src/services/sysEvent/sysEvent.service.ts)) consumes them with `@OnEvent(SysEventType.*)` and enqueues BullMQ jobs for audit-log persistence, user activity and webhooks. Reads are audited only with `forceAuditLog: true`.
- Request DTOs use `class-validator` + `@nestjs/swagger` (`@ApiProperty` / `@ApiPropertyOptional`); every field must be declared or the global pipe rejects the request. Response DTOs are plain classes with timestamps as ISO strings.
- Update flow (`DepartmentService.update`): `findById` → tenant-ownership check (mismatch throws `NotFoundException`, never `ForbiddenException`) → `this.updateEntity(entity, dto)` → `entity.hasChanges` guard (`ArgumentInvalidException` when empty) → `repository.updateWithVersion(id, entity, expectedVersion)` → broadcast `ResourceUpdated` with `previousVersion` / `newVersion`.
- Delete flow: `repository.softDelete(id)` → broadcast `ResourceDeleted`.
- Tenant guards for cross-aggregate checks: `assertEqualTenants`, `assertParentInScope`, `assertUserBelongsToTenant`, `isSuperAdmin` in [`tenant-guards.ts`](../../packages/applications/src/common/tenant-guards.ts).
- Transactions: the production pattern is `this.databaseService.baseClient.$transaction(callback)` (documented in the applications [`core.unitOfWork.ts`](../../packages/applications/src/services/baseServices/unitsOfWork/core/core.unitOfWork.ts), which also offers `runInTransaction(work)`); repositories accept an optional `tx` client and the domains `CoreUnitOfWorkService` propagates it.
- Entitlements ([`enforcement.ts`](../../packages/applications/src/services/entitlements/enforcement.ts)) are gated by the global kill-switch `entitlements.enabled`, which ships OFF and is read on every check. Two paths: the block-new quota precheck `IEntitlementsService.assertQuantityQuota` (`QuotaExceededException` → **409**) and the rolling-monthly meter capabilities backed by `TenantUsageMeter` (→ **429**). Usage is metered and surfaced regardless of the switch; only the block verdict is gated.

### 1.6 API layer (`apps/api`)

- Bootstrap ([`main.ts`](../../apps/api/src/main.ts)): global prefix `api/v1` excluding `/metrics` ([`global-prefix.config.ts`](../../apps/api/src/global-prefix.config.ts)), Swagger at `/api/v1/docs` (non-production only), `BoundedWsAdapter` ([`ws-adapter.ts`](../../apps/api/src/ws-adapter.ts)), `enableShutdownHooks()`, `ETagInterceptor` registered with `app.useGlobalInterceptors`, and the global pipe from `createGlobalValidationPipe()` ([`validation-violations.ts`](../../apps/api/src/filters/validation-violations.ts)) — a violation-logging `ValidationPipe` subclass with `transform`, `whitelist`, `forbidNonWhitelisted` and `forbidUnknownValues` all true.
- Global guards, interceptors and filters are registered in [`app.module.ts`](../../apps/api/src/app.module.ts) (filters in [`global-filters.ts`](../../apps/api/src/filters/global-filters.ts)). Their order and what each does is documented once, in [api-request-pipeline.md](./api-request-pipeline.md). `UnifiedAuthGuard` ([`unified-auth.guard.ts`](../../packages/applications/src/authorization/unified-auth.guard.ts)) is default-deny; `@Public()` is the explicit opt-out.
- Controllers live in `apps/api/src/modules/<feature>/` as `<feature>.controller.ts` + `<feature>.module.ts` (+ `__tests__/`). Conventions, from [`department.controller.ts`](../../apps/api/src/modules/department/department.controller.ts):
  - Route naming: admin surfaces are `@Controller('admin/<plural>')`; user self-service under `user/me/...`; internal endpoints under `internal/`; versioning comes only from the `api/v1` prefix.
  - Authorization decorators ([`decorators.ts`](../../packages/applications/src/authorization/decorators.ts), re-exported by [`apps/api/src/decorators/index.ts`](../../apps/api/src/decorators/index.ts)): `@Public`, `@Authorize(['manage','Department'])`, `@AuthorizeAny`, `@CanRead/CanList/CanCreate/CanUpdate/CanDelete/CanManage('Resource')`, `@CanAny/CanAll`, and the credential-class markers `@RequiredScopes` / `@ForbidApiKey` (API key) and `@RequiredSvcScopes` / `@ForbidServiceAccount` (service account). The department controller is class-gated with `@ForbidApiKey()`, `@RequiredSvcScopes('svc:admin:department:manage')` and `@CanManage('Department')`. How to read them per route: [api-controller-inventory.md](./api-controller-inventory.md#how-to-read-auth).
  - `@ApiEndpoint({ returnedModel, method, path, by, multi })` ([`apiEndpoint.decorator.ts`](../../apps/api/src/decorators/apiEndpoint.decorator.ts)) wraps route + Swagger boilerplate; plain `@Get()` etc. with explicit `@ApiOperation` are used when it does not fit.
  - Optimistic concurrency on PATCH: `@RequiresIfMatch()` + `@ExpectedVersion()` ([`requiresIfMatch.decorator.ts`](../../apps/api/src/decorators/requiresIfMatch.decorator.ts), [`expectedVersion.decorator.ts`](../../apps/api/src/decorators/expectedVersion.decorator.ts)); missing `If-Match` → 428, version drift → 412 via `OptimisticConcurrencyException`.
  - Controllers hold no business logic and no Prisma access (lint-enforced); they inject `I*Service` tokens and `ClsService` only.
- Errors: domain and persistence exceptions come from `@arcaai/exceptions` (`packages/exceptions/src/` — `common/`, `domain/`, `backend/application/`, `backend/persistence/`). `ArgumentInvalidException` (code `GENERIC.ARGUMENT_INVALID`) is mapped to **400** by `ExceptionInterceptor` ([`exception.interceptor.ts`](../../apps/api/src/interceptors/exception.interceptor.ts)); it is the house signal for a service-level validation refusal (unwritable settings tier, type mismatch, no-op update, bad slug).
- Logging: `LoggingService` ([`logging.service.ts`](../../packages/applications/src/services/baseServices/logging/logging.service.ts), token `ILoggingService`) is the shared logger and Nest's global logger; it injects trace and request context and redacts PHI at one chokepoint. Bootstrap registers crash handlers that flush it ([`crash-handlers.ts`](../../apps/api/src/crash-handlers.ts)).
- Python-service proxying: the Text proxy is the standalone `TextProxyController` ([`text-proxy.controller.ts`](../../apps/api/src/modules/streaming/text-proxy.controller.ts)) — upstream URL from `IConfigService`, service token from `SecretsService`. `BaseProxyController` ([`base-proxy.controller.ts`](../../apps/api/src/shared/base-proxy.controller.ts)) has no subclass ([7](#7-known-internal-inconsistencies)). WebSocket bridges are gateways: `SttWsGateway` (`/ws/stt/stream`), `TtsWsGateway` (`/ws/tts/stream`), `WorkflowWsGateway` (`/ws/workflows`) — see [api-controller-inventory.md](./api-controller-inventory.md#websocket-gateways).

### 1.7 Dependency-direction rules

ESLint 9 flat config: every package has an `eslint.config.mjs` spreading a preset from `packages/config-eslint/flat/` (`library.js` for packages, `nestjs.js` for `apps/api`, `next.js` for `apps/admin-console`, `react-library.js` for React packages, all on `core.js`). Custom rules live in [`packages/eslint-plugin-arcaai-internal/`](../../packages/eslint-plugin-arcaai-internal/) (registered in its `index.js`).

Architecture rules in [`flat/core.js`](../../packages/config-eslint/flat/core.js):

| Rule | Scope | What it enforces |
|---|---|---|
| `arcaai-internal/no-controller-direct-prisma` (error) | `**/modules/**/*.controller.ts` | No `<x>.databaseService.client` chain in controllers. Escape hatch `/** @allowedDirectPrisma <reason> */`, currently unused in `apps/api/src`. |
| `no-restricted-syntax` (service analogue) | `**/services/**/*.service.ts` | No `<x>.databaseService.client` in services — route through a repository. `ignores`: `services/audit/**`, `services/tenant/**`, `services/user/userRoleAssignment/**`, `services/baseServices/**` (the last is permanent: it hosts `CoreDatabaseService` plumbing). |
| `arcaai-internal/no-direct-downstream-url-env` (error) | `**/modules/**/*.ts` | No `process.env` read of the downstream URLs (`TEXT_URL`, `TEXT_SERVICE_URL`, `STT_URL`, `STT_V2_URL`, `NLP_URL`, `GUARDRAIL_URL`, `HARNESS_URL`); inject `IConfigService` and call `getConfigValue(...)` ([`config.service.ts`](../../packages/applications/src/services/baseServices/_meta/config/config.service.ts)). |
| `no-restricted-imports` (error, repo-wide) | all | Bans `getPlatformAdminPrismaClient_Unscoped` from `@arcaai/database` and deep paths, except seeds, `packages/database/scripts/**`, test fixtures and `CoreDatabaseService.baseClient`. |
| `arcaai-internal/require-internal-tenant-header` (error) | `**/src/**/*.ts` (not tests) | Internal service calls must carry `X-Tenant-Id` (owner directive in [`.claude/rules/00-project-context.md`](../../.claude/rules/00-project-context.md)). |
| `arcaai-internal/require-api-key-justification` (error) | controllers | A `@ForbidApiKey()` on a business-plane controller must carry an `// API-KEY-NOTE` saying why. |
| `arcaai-internal/no-silent-catch` (warn) | `**/src/services/**`, `**/src/modules/**` | No swallowed exceptions. |

`@typescript-eslint/no-unused-vars` honours the `_` prefix for intentionally unused identifiers. `flat/library.js` adds `eslint-plugin-only-warn`, so inside `packages/*` all of these surface as warnings ([7](#7-known-internal-inconsistencies)).

Import direction:

- Controllers import DTOs and tokens from `@arcaai/applications`; they never touch Prisma or `process.env.<downstream URL>`.
- Application services import repositories, factories and enums from `@arcaai/domains`; they never import runtime code from `@arcaai/database` (type-only imports are the sanctioned exception — see [`modelFilterTypes.ts`](../../packages/applications/src/common/modelFilterTypes.ts)).
- Domain entities are DB-agnostic; only mappers, repositories and database services know Prisma models.

### 1.8 Config-plane service patterns

The DB is the control plane ([6.10](#610-settings-storage--vault-vs-database)); these services in `packages/applications/src/services/` turn typed descriptors into enforced reads and writes. The normative classification (tiers, descriptor anatomy, `failMode`, guard order) is [configuration-storage-classification.md](./configuration-storage-classification.md); this section only names the code patterns.

- **Settings registry.** `SettingsRegistry` ([`settings-registry.ts`](../../packages/applications/src/services/settings-registry/settings-registry.ts)) is a DI-free `Map<key, SettingDescriptor>` assembled once as `HOPE_SETTINGS_REGISTRY` ([`registry.ts`](../../packages/applications/src/services/settings-registry/registry.ts)) from `descriptors/*.descriptors.ts`. A `SettingDescriptor` ([`registry.types.ts`](../../packages/applications/src/services/settings-registry/registry.types.ts)) is metadata only: `tier`, `maxScope` (`system < tenant < department < doctor`), `sensitivity`, `editableBy`, `globalOnly`, `category`, `killSwitch`. `register` throws on a duplicate key. The catalog is served RBAC-filtered at `GET /api/v1/admin/settings/catalog`.
- **Write lane.** `SettingsRegistryWriteService` ([`settings-registry-write.service.ts`](../../packages/applications/src/services/settings-registry/settings-registry-write.service.ts)) is the single enforcement point for `global-kv` keys: unknown key → 400; `sensitivity: 'secret'` refused; `globalOnly && !isSuperAdmin` → **403**; `assertWithinMaxScope` → 400; tier ≠ `global-kv` → 400; then a compare-and-set upsert of the backing `GlobalSetting` row and `appSettings.refreshCache()`. `If-Match`-gated (428 / 412).
- **Kill-switch invariant.** `SettingsRegistry.killSwitches()` throws if any `killSwitch: true` descriptor defaults truthy; a governance test calls it so a default-ON switch fails CI.
- **Read side.** `EffectiveSettingsService` ([`effective-settings.service.ts`](../../packages/applications/src/services/settings-registry/effective-settings.service.ts)) answers "effective value of K and which tier set it"; `EffectiveConfigService` ([`effective-config.service.ts`](../../packages/applications/src/services/effective-config/effective-config.service.ts)) serves the service-level subset the Python pull clients read at `GET /api/v1/internal/effective-config?service=<name>`. Both refuse secret keys and 400 on an unknown key. A control-plane read failure degrades to `env-fallback` with a null value, so the client keeps its bootstrap value. Model SELECTION is not a setting: it resolves through `AiRoutingPolicyService.resolveDefault` or the agent ([model-and-config-plane.md](./model-and-config-plane.md)).
- **Provider credentials — `AiProviderConnectionService`** ([`ai-provider-connection.service.ts`](../../packages/applications/src/services/ai-provider-connection/ai-provider-connection.service.ts)). Privilege boundaries are both **403** (rules about the caller's own tenant, not the cross-tenant 404 posture): a SYSTEM row is writable only by a super admin; a TENANT row is allowed only for a provider `mayTenantHold` accepts — a cloud vendor or the tenant's own `openai-compatible` endpoint — never a platform engine endpoint. `isCloudByoProvider` means "a cloud vendor" and is not interchangeable with `mayTenantHold`.
  - The `apiKey` is write-only and goes through `encryptSecretField` (Vault Transit) only: a key write is rejected when `SecretsService` is absent, a Transit outage maps to **503**, no route returns the ciphertext, and the sys-event records only that a key rotated (`connection-key-rotated`).
  - OCC before encryption: the compare-and-set verdict is decided against the just-read row before any Vault call (`expectedVersion === 0` creates; drift fast-fails 412); encrypt only after the precondition passes and only when a key was supplied. `updateWithVersion` remains the atomic backstop.

---

## 2. Python service patterns

Services: `apps/stt`, `apps/text`, `apps/guardrail`, `apps/nlp`, `apps/harness`, `apps/tts` (uv workspace members), plus `apps/vllm` (`hope_vllm`, the vLLM serving pool; its own `pyproject.toml`, not a workspace member — see [vllm-whisper-serving.md](./vllm-whisper-serving.md)). Service rules: [`.claude/rules/06-python-services.md`](../../.claude/rules/06-python-services.md).

### 2.1 Layout and packaging

PEP-621 `pyproject.toml`, `src/<package>/` layout. Standard internal structure: `main.py` (FastAPI `create_app()` factory + `lifespan`), `core/` (`config.py`, `logging.py`, service-specific), `api/endpoints/` (+ `api/middleware/`), `services/`, `models/`. Tests live in `src/<pkg>/tests/` (text, guardrail, harness, tts, vllm) or a top-level `tests/` (stt, nlp) — see `testpaths` in each `pyproject.toml`.

### 2.2 Config and env handling

pydantic-settings `BaseSettings` classes with a per-concern `env_prefix`, a `get_settings()` singleton, settings on `app.state.settings`, secrets as `SecretStr`, structured logging via `structlog`. Example prefixes: harness `HARNESS_`, `HARNESS_MCP_`, `HARNESS_RETRIEVAL_`, `HARNESS_CLAIM_CHECK_`, `TEMPORAL_` ([`harness/core/config.py`](../../apps/harness/src/harness/core/config.py)); text `TEXT_*` ([`text/core/config.py`](../../apps/text/src/text/core/config.py)). Model ids, engine names, thresholds and provider credentials are NOT env settings — they come from the control plane ([configuration-storage-classification.md](./configuration-storage-classification.md)).

### 2.3 Environments: conda `arcaenv` + uv workspace

- Local dev and tests run in the shared conda env `arcaenv`, created by [`scripts/setup-python-env.sh`](../../scripts/setup-python-env.sh); every root `<svc>:*` script wraps commands in `conda run -n arcaenv --no-capture-output ...`, and [`scripts/dev-service.sh`](../../scripts/dev-service.sh) does the same for dev servers (with an in-tree `PYTHONPATH` and the worktree source guard, see [`.claude/rules/14-multi-agent-worktrees.md`](../../.claude/rules/14-multi-agent-worktrees.md)).
- Dependencies are resolved by the uv workspace in the root [`pyproject.toml`](../../pyproject.toml) (`[tool.uv.workspace] members` — the six services and the shared `packages/py-*` libraries) with one `uv.lock`. Docker builds use `uv sync --frozen --package <svc>`. Run `uv lock` after changing any member's dependencies.

### 2.4 pytest layout and markers

Uniform `[tool.pytest.ini_options]`: `-ra --strict-config --strict-markers`, `python_files = ["test_*.py", "*_test.py"]`, `asyncio_mode = "auto"`, plus a `pythonpath` that puts the invoking tree's `src/` first. Tooling: ruff (lint and import sorting), black (line length 100), mypy. Run through root scripts `pnpm <svc>:test|lint|format|typecheck`; aggregates `pnpm test:py`, `lint:py`, `format:py`, `typecheck:py`.

### 2.5 Gateway registration and authentication

Python services do not self-register; `apps/api` fronts them and resolves their URLs through `IConfigService` (ports in [`.claude/rules/00-project-context.md`](../../.claude/rules/00-project-context.md#ports)). Inbound auth is a shared-secret `X-Service-Token` header compared in constant time; the canonical credential is the single `INTERNAL_ACCESS_TOKEN` (owner decision D-D), with legacy per-service tokens accepted as fallbacks; both empty = dev bypass; health, docs and metrics paths are exempt. Exemplar: `ServiceAuthMiddleware` in [`text/api/middleware/auth.py`](../../apps/text/src/text/api/middleware/auth.py) — a pure ASGI middleware that also enforces the `X-Tenant-Id` precondition (`tenantless:<reason>` for genuinely tenant-less work). Every service exposes `GET /api/v1/health` (+ live/ready variants) and `/metrics`.

### 2.6 Streaming patterns

- WS: STT streaming endpoints in [`stt/streaming/api/routes.py`](../../apps/stt/src/stt/streaming/api/routes.py); the gateway bridges through `SttWsGateway` (`/ws/stt/stream`).
- SSE: Text streams LLM chunks over SSE backed by Redis Streams with resume support ([`text/api/endpoints/stream.py`](../../apps/text/src/text/api/endpoints/stream.py), `sse_starlette`); each event carries the Redis message id for resumption. Gateway-side SSE routes are re-checked by `TenantOwnedResourceSseGuard`.

### 2.7 Temporal (harness)

`apps/harness` runs the bounded "guides → generate → sensors → gate" loop as a Temporal durable workflow: `apps/harness/src/harness/temporal/` holds `workflows.py` (`@workflow.defn`), `activities.py` (`@activity.defn`), `client.py` (`get_temporal_client(settings)`), `worker.py` (separate process, `pnpm worker:dev`) and `models.py` (payloads). The FastAPI app connects best-effort in `lifespan` and must come up when Temporal is down ([`harness/main.py`](../../apps/harness/src/harness/main.py)); only the worker hard-requires Temporal. Changes to `workflows.py` need the replay-compat tests ([`.claude/rules/06-python-services.md`](../../.claude/rules/06-python-services.md)).

### 2.8 TTS — stateless service, gateway-resolved per-tenant config

`apps/tts` is multi-provider (Azure Speech + local Kokoro / Indic Parler, en + ml) and follows 2.1–2.5. It holds no per-tenant configuration: the gateway resolves the tenant's TEXT_TO_SPEECH agent into a `ResolvedTtsSpec` (`TtsAgentResolverService`) and the provider credentials (`AiProviderConnectionService`) and injects them per request in the speech body ([`tts/api/endpoints/speech.py`](../../apps/tts/src/tts/api/endpoints/speech.py): `provider_overrides`, `voice_bindings`). Gateway side: `SpeechProxyController` and `TtsWsGateway` in `apps/api/src/modules/speech/`. A resolution failure fails the request rather than substituting a vendor.

### 2.9 Model lifecycle and retention

The in-process services share one model-lifecycle contract, [`packages/py-runtime-models`](../../packages/py-runtime-models) (`hope_runtime_models`): `ModelCache` (asyncio) and `SyncModelCache` (threads) share one core, so eviction order (`ttl → lru → vram`), pin refcounts, the all-pinned soft ceiling, `CacheStats`, metric labels and the clamp `clamp_cache_ttl_seconds` cannot drift; each clause has a conformance test over both classes. Service-specific loaders are passed in as `factory` / `unload` callables.

Retention is admin-controlled through the control plane, not env: `<svc>.modelCache.{ttlSeconds,maxModels,vramBudgetMb}` are registry descriptors ([`service-runtime.descriptors.ts`](../../packages/applications/src/services/settings-registry/descriptors/service-runtime.descriptors.ts); `global-kv`, `globalOnly`, `system` scope) served by `GET /api/v1/internal/effective-config`. Each service's pull client (`<pkg>/core/effective_config.py`, duplicated per service by design) is a read-triggered TTL cache with a negative cache and single-flight refresh, falling back to the service's own default when the gateway is unreachable. Text holds no weights: `text.modelCache.ttlSeconds` is a retention hint forwarded to server-managed engines ([`text/core/retention.py`](../../apps/text/src/text/core/retention.py)). Data retention (not models) runs in the applications layer — `AuditRetentionService`, `AgentTrajectoryRetentionService` and the DNA profile retention service under `packages/applications/src/services/*-retention/` — as self-scheduling jobs that default OFF because they hard-delete.

---

## 3. Frontend patterns

Exemplars are `packages/ui`, `packages/agentic-sdk-v2` and `apps/admin-console`. Rules: [`.claude/rules/07-react-ui.md`](../../.claude/rules/07-react-ui.md), [`11-ux-ui-principles.md`](../../.claude/rules/11-ux-ui-principles.md), [`13-nextjs-apps.md`](../../.claude/rules/13-nextjs-apps.md).

### 3.1 `packages/ui` component conventions

- Layout: `src/components/shadcn/` (base primitives, kebab-case, one per file), `components/custom/`, `components/registries/`, feature folders (`data-grid`, `editor`, `live-transcript`, `metrics`, `timeline`, `shared`, …), plus `hooks/`, `lib/`, `styles/`, `contexts/`, `types/`.
- Component pattern ([`button.tsx`](../../packages/ui/src/components/shadcn/button.tsx)): plain function components (React 19, no `forwardRef`), props typed `React.ComponentProps<'button'> & VariantProps<typeof buttonVariants>`, `cva` variants with `defaultVariants`, `asChild` via `Slot.Root` from `radix-ui`, `data-slot` / `data-variant` attributes, and `cn()` from [`lib/utils.ts`](../../packages/ui/src/lib/utils.ts).
- Exports: subpath exports in [`packages/ui/package.json`](../../packages/ui/package.json), built with tsup + the Tailwind CLI.
- Do extend shadcn primitives with new cva variants. Don't fork primitives, hardcode colours, or add another UI kit.

### 3.2 Tailwind v4

CSS-first. The single token source is [`globals.css`](../../packages/ui/src/styles/globals.css): `@import "tailwindcss"`, `@custom-variant dark (&:is(.dark *))`, and the HOPE tokens (achromatic identity; hue reserved for state and data; semantic roles including `--ai`, `--hope`, `--success`, `--warning`, `--info`). `packages/config-tailwind/tailwind.config.ts` is an empty shell — add tokens to `globals.css`.

### 3.3 Zustand in `@arcaai/vox` (`packages/agentic-sdk-v2`)

One internal vanilla store ([`agenticStore.ts`](../../packages/agentic-sdk-v2/src/store/agenticStore.ts), `createStore` from `zustand/vanilla` + `useStore` with a React context). The store is not exported; consumers use the hooks in `packages/agentic-sdk-v2/src/hooks/`. Core managers live in `src/core/`. Add SDK state to the store and expose it through a hook; never export the store or write to it from app code.

### 3.4 React 19 idioms

- No `forwardRef`; refs are ordinary props via `React.ComponentProps<...>`.
- React and its types are pinned through `overrides` in [`pnpm-workspace.yaml`](../../pnpm-workspace.yaml).
- The root [`vitest.config.ts`](../../vitest.config.ts) runs the `node` environment; browser packages (`packages/ui`, `packages/agentic-sdk-v2`, `apps/admin-console`) own their vitest configs with jsdom.

### 3.5 Admin data grids

Every list surface in `apps/admin-console` uses `VirtualizedDataGrid` (`packages/ui/src/components/data-grid`; TanStack Table v8 + Virtual + dnd-kit). Only non-list displays (hierarchy trees, comparison matrices) use the raw shadcn `Table`.

- Full-page lists: `AdminDataGrid` + `useAdminGridParams` (`apps/admin-console/src/shared/data`) — URL state via nuqs (`grid-url-state.ts`; typed filters serialised to the backend bracket grammar), envelope normalisation (`envelopes.ts#normalizeList`), server-persisted layout.
- Embedded lists: `VirtualizedDataGrid` at a fixed `height` with `persistence={gridPersistence('<gridId>')}`.
- Personalisation persists per user in `UserSettings` under `ui.data-grid/<gridId>` through the shared adapter (`grid-persistence.ts`). Give every grid a stable `gridId` and column `meta` for typed filters; never read or write grid keys outside the adapter.

### 3.6 Admin screen template

Every screen composes `ScreenTemplate` ([`screen-template.tsx`](../../apps/admin-console/src/shared/page/screen-template.tsx)): a fixed-height flex column where only content scrolls. Regions, top to bottom: `header` → `stats` → `statusBanner` → `toolbar` → `tabs`; content; `footer` (`StatusFooter`). `contentMode="fill"` hands the height to a fill-height grid; `contentMode="scroll"` (default) scrolls the content. Grid pages keep their toolbar inside the grid. Tabs use `<TabsList variant="line">`. Never hand-roll a page frame. Details: [`11-ux-ui-principles.md`](../../.claude/rules/11-ux-ui-principles.md).

### 3.7 Admin shared surfaces

- `DetailDrawer` ([`detail-drawer.tsx`](../../apps/admin-console/src/shared/detail/detail-drawer.tsx)) is the one record detail/edit surface (right slide-over on desktop, full-screen sheet below `md`). Dialogs are for short confirmations only.
- `CodeEditor` + `formatJson` / `validateJson` / `tokenizeJson` (`@arcaai/ui`, `src/lib/json-editor.ts`) for every JSON value.
- `TenantScopeBanner` ([`tenant-scope-banner.tsx`](../../apps/admin-console/src/shared/tenant-scope/tenant-scope-banner.tsx)) fills the `statusBanner` slot on tenant-scoped pages.
- No accent themes: the `data-accent` axis was deleted and `token-contrast.vitest.ts` asserts it stays gone.
- `useViewportTier()` ([`use-viewport-tier.ts`](../../apps/admin-console/src/shared/layout/use-viewport-tier.ts)) → `'desktop' | 'tablet' | 'mobile'` at 1280 / 768.

---

## 4. Testing standards

Gate ladder and TDD rules: [`.claude/rules/01-development-workflow.md`](../../.claude/rules/01-development-workflow.md). This section records where tests live and how runners are configured.

### 4.1 Vitest unit tests

- Placement: colocated `__tests__/` folders or sibling `*.test.ts`.
- Root [`vitest.config.ts`](../../vitest.config.ts): `globals: true`, `node` environment, setup `tests/setup/vitest.setup.ts`, istanbul coverage, `@arcaai/applications` aliased to source. Run `pnpm test:unit` (loads `.env.test`).
- Excluded from unit runs: `**/pgbouncer-validation/**` (`pnpm pgbv:test`) and `**/*.postgres.test.ts`.

### 4.2 Integration tests

[`vitest.integration.config.ts`](../../vitest.integration.config.ts): only `**/integration/**/*.test.ts`, sequential (`pool: 'forks'`, `fileParallelism: false`), 60 s timeouts, setup `tests/setup/integration.setup.ts`. Real infra on the isolated test ports (Postgres 5433, Redis 6380, MinIO 9002) from `pnpm infra:test:up`.

### 4.3 Playwright E2E

Root [`playwright.config.ts`](../../playwright.config.ts): `testDir: './apps/api/tests/e2e'`, `**/*.spec.ts`, baseURL `API_URL` or `http://localhost:8968/api/v1` (the test gateway port from `.env.test`), global setup/teardown in `tests/setup/playwright.global-setup.ts` (destructive DB reset unless `RESET_DB=false`). Specs are API-level (auth, RBAC, cross-tenant, optimistic locking). E2E uses `.spec.ts`; unit tests use `.test.ts`. Filter with `npx dotenv -e .env.test -- npx playwright test <filter>`.

### 4.4 Contract and cross-tenant tests

- Contract tests: `tests/contracts/*.contract.test.ts` validate gateway ↔ Python shapes against zod schemas in [`tests/contracts/schemas.ts`](../../tests/contracts/schemas.ts).
- Cross-tenant: `tests/cross-tenant/` (fixtures in `fixtures.ts`), the coverage meta-test [`cross-tenant-coverage.test.ts`](../../packages/applications/src/__tests__/cross-tenant-coverage.test.ts), and per-feature e2e specs `apps/api/tests/e2e/*cross-tenant*.spec.ts`.
- Shared helpers: `tests/helpers/` and `tests/fixtures/`.

### 4.5 Python tests

See [2.4](#24-pytest-layout-and-markers). Per service `pnpm <svc>:test` (with `:unit`, `:integration`, `:e2e`, `:cov` variants where the service defines them); `pnpm test:py` runs every Python suite; `pnpm <svc>:test:managed` runs one suite through `scripts/test-run.sh` (infra up → suite → teardown of only what it started).

### 4.6 Service unit tests

Service tests mock repositories, `EventEmitter2` and `ClsService`, and assert outcomes plus factory use and `broadcastSysEvent` calls (exemplars: `packages/applications/src/services/department/__tests__/`, [`webhook.service.test.ts`](../../packages/applications/src/services/webhook/__tests__/webhook.service.test.ts)).

---

## 5. Tooling and process

### 5.1 Turborepo

[`turbo.json`](../../turbo.json): `build` depends on `^build`, `^db:generate` and `db:generate`, and is uncached (`cache: false`); `@arcaai/database#build` depends on its own `db:generate`. `dev` is persistent and uncached; `test` depends on `build`; `lint` on `^build`; `typecheck` on `^build` and `db:generate`. `globalEnv` lists every runtime env var — add new ones there.

### 5.2 pnpm workspace

`pnpm-workspace.yaml` holds the workspace globs, `onlyBuiltDependencies`, and `overrides` (class-validator, React and its types). Internal deps use `workspace:*`. Scope with filters: `pnpm --filter @arcaai/database db:generate`, `turbo run build --filter=@arcaai/api...`.

### 5.3 ESLint

ESLint 9 flat config everywhere (admin-console runs ESLint 10 locally against the same presets); presets in `packages/config-eslint/flat/`; custom rules in `packages/eslint-plugin-arcaai-internal/`. Do not reintroduce eslintrc-format configs. Architecture rules: [1.7](#17-dependency-direction-rules).

### 5.4 Prettier

Root `.prettierrc.js` extends [`packages/config-eslint/prettier-base.js`](../../packages/config-eslint/prettier-base.js) (`singleQuote: true`, `printWidth: 150`, `tabWidth: 2`); enforced through `eslint-plugin-prettier` in the flat core config and `pnpm format`.

### 5.5 GitLab CI

[`.gitlab-ci.yml`](../../.gitlab-ci.yml) + `.gitlab/ci/*.yml`. Stages: `install → validate → prepare → test → base → build → scan → publish → deploy → verify → notify`. Main gates:

| Job (file) | Enforces |
|---|---|
| `lint-ts`, `typecheck` (`validate.yml`) | `pnpm turbo lint` / typecheck after `db:generate` |
| `generate-data-model-check`, `generate-data-entity-check`, `generate-factory-check` (`validate.yml`) | domain layers do not drift from the generators |
| `lint-python` (`validate.yml`) | ruff over stt, text, nlp, guardrail, harness, tts |
| `env-drift-check` (`validate.yml`) | `.env.sample` files, `turbo.json#globalEnv` and the Python env surface agree (`pnpm env:sync --check`) |
| `validate-release-tag` (`validate.yml`) | release tags match `<SVC>-<M>.<m>.<p>` |
| `test-*` (`test.yml`) | Vitest, Playwright (`test-api-e2e`) and pytest suites, plus quality and parity gates (`harness-eval-gate`, `stt-quality-gate`, `test-admin-console-a11y`, observability and health-contract parity) |
| `scan-gitleaks`, `scan-*` (`scan.yml`) | gitleaks with `.gitleaks.toml`; Trivy image scans per service |

Images are tagged with semver and `sha-<sha8>`, never `latest`. Deployment itself lives in the separate repo: `hope-v2-deployment` → `docs/deployment-runbook.md`.

### 5.6 Secret scanning

There are no git hooks in this repo (no `simple-git-hooks`, no `pre-commit`); do not reintroduce them. [`scripts/gitleaks-precommit.sh`](../../scripts/gitleaks-precommit.sh) can be run by hand; CI `scan-gitleaks` is the enforcing gate. Config: `.gitleaks.toml` + `.gitleaksignore`.

### 5.7 Env file strategy

The contract (precedence host env > env file > schema default; one file per `NODE_ENV`; no file in CI or production) is owned by [`.claude/rules/00-project-context.md`](../../.claude/rules/00-project-context.md#environment-files-task-558) and declared once in code in [`env-file-resolution.ts`](../../packages/applications/src/common/env/env-file-resolution.ts). Variable-by-variable reference: [environment-configuration-reference.md](./environment-configuration-reference.md).

- Consumers: `loadEnv()`, `apps/api/src/main.ts`, both `prisma.config.ts` files, `@arcaai/tools`. Python reads the same file through [`packages/py-env`](../../packages/py-env) (`hope_env`).
- The one sanctioned duplicate is [`packages/database/src/env.ts`](../../packages/database/src/env.ts) (importing the canonical module would be a circular package edge), pinned by `packages/database/src/__tests__/env.test.ts`; change both together. It runs at module scope, so importing `@arcaai/database` populates `process.env` first in `apps/api`.
- Typed access: `IConfigService.getConfigValue(...)` (lint-enforced for downstream URLs) and `SecretsService` for secrets.
- What does not belong in env: anything that must change without a restart and any credential a running system should rotate — see [6.10](#610-settings-storage--vault-vs-database).

### 5.8 Vault

Local dev Vault runs in Docker; [`scripts/refresh-vault-creds.sh`](../../scripts/refresh-vault-creds.sh) mints a raw AppRole secret_id and rewrites `VAULT_ROLE_ID` / `VAULT_SECRET_ID` in `.env.dev` (raw for dev; response-wrapped single-use for production pods). `SecretsService` warms its cache in `SecretsModule.forRoot` before dependent providers construct; bootstrap refuses to start with a placeholder `JWT_SECRET_KEY`. `SECRETS_PROVIDER` selects env or Vault mode; the Vault-backed Prisma wiring is [`vault-prisma.module.ts`](../../apps/api/src/vault-prisma.module.ts). Operations: [docs/operations/vault/README.md](../operations/vault/README.md).

### 5.9 Root script taxonomy

Owned by [`.claude/rules/01-development-workflow.md`](../../.claude/rules/01-development-workflow.md#script-naming-task-557--no-legacy-aliases-exist) (`<target>:<action>`, `<domain>:<action>`, `<domain>:<env>:<action>`; `typecheck` and `test:cov` spellings; `lint` never carries `--fix`). `pnpm verify` runs `lint:all`, `typecheck:all`, `docs:check` and `test`. Full reference: [`scripts/README.md`](../../scripts/README.md). Hazardous commands: `pnpm gen:mapper`, `pnpm gen:repository` (both behind `gen-guard.sh`) and `pnpm db:all` (force-resets the dev database).

---

## 6. Cross-cutting integrity standards

### 6.1 Multi-tenancy enforcement points

Defence in depth, in order:

1. `UnifiedAuthGuard` resolves the caller and populates CLS (`tenantId`, `user`).
2. Controllers gate with `@CanXxx` / `@Authorize`; some list endpoints also require tenant context explicitly (`DepartmentController.fetchAll`).
3. Services verify ownership on every by-id mutation; a tenant mismatch throws `NotFoundException` (404, never 403) so existence does not leak. Helpers in [`tenant-guards.ts`](../../packages/applications/src/common/tenant-guards.ts); cross-tenant admin resolution (super-admin `?tenantId=`, tenant-bound pinned) in [`apps/api/src/shared/tenant-scope.ts`](../../apps/api/src/shared/tenant-scope.ts) (`resolveScopedTenantId`, `assertTenantInScope`).
4. The Prisma tenant-scope extension injects `tenantId` from the CLS provider ([1.3](#13-prisma-client-access-tiers-load-bearing)); SYSTEM-shared catalogues widen reads only.
5. `TenantOwnedResourceSseGuard` re-checks ownership before an SSE stream opens.
6. Cross-tenant e2e suites lock the 404 contracts (`apps/api/tests/e2e/*cross-tenant*.spec.ts`).

**Deliberate 403 privilege walls** are a different axis. The 404 rule hides whether a resource exists in another tenant; it does not apply to privilege. A caller who owns a resource but lacks standing for one action gets a real **403**, enforced imperatively in the service because CASL decorators express only `action + subject`. Every such handler carries an `// AUTH-NOTE:` marker (`rg -n "AUTH-NOTE:" apps/api/src`; the controllers are flagged in [api-controller-inventory.md](./api-controller-inventory.md#controllers)). Two shapes:

- **Super-admin-only action on a tenant-manageable resource** (via `isSuperAdmin`): prompt approval (`PromptManagementService`, route on `PromptManagementController`); every `AiRoutingPolicy` write (`assertSuperAdmin` in [`ai-routing-policy.service.ts`](../../packages/applications/src/services/ai-routing-policy/ai-routing-policy.service.ts)), with `SUPER_ADMIN_ONLY_TASK_PREFIXES` in [`constants.ts`](../../packages/applications/src/services/ai-routing-policy/constants.ts) pinning those runtime reads to SYSTEM; harness policy keys in `SUPER_ADMIN_ONLY_POLICY_KEYS` ([`harness-policy.service.ts`](../../packages/applications/src/services/harness-policy/harness-policy.service.ts)), which also drives the SYSTEM overlay so a tenant row carrying one is ignored at read time; `globalOnly` registry keys ([1.8](#18-config-plane-service-patterns)); the SYSTEM MCP server registry (tenant admins write their own tenant's connectors, [`mcp-server-admin.service.ts`](../../packages/applications/src/services/mcp-server/mcp-server-admin.service.ts)); SYSTEM `AiProviderConnection` rows.
- **Owner-scoped self-service write declared with `read`**: personal (`USER_PERSONAL`) prompt-template writes are `@Authorize(['read','PromptTemplate'])` on `PromptTemplateController`, with ownership enforced in the service (non-owned → 403, cross-tenant → 404).

Never widen one of these routes without reading the service: the decorator is intentionally weaker than the gate. A cross-tenant id on any of them is still 404.

### 6.2 Soft-delete policy

Soft delete is the default: `repository.softDelete(id)` sets `resourceStatus: DELETED` and bumps `_version`; the client extension filters `DELETED` out of every read unless the where clause sets `resourceStatus` explicitly. Exceptions are listed in `MODELS_WITHOUT_SOFT_DELETE` ([`client.ts`](../../packages/database/src/client.ts)): version-history tables, usage records, `TranscriptionJob`, WORM audit tables (`HarnessAuditEvent` — its migration revokes UPDATE/DELETE).

### 6.3 Audit and sys-events

Every service mutation broadcasts a `SysEventType` event ([1.5](#15-application-layer-packagesapplications)); `SysEventService` fans out to BullMQ jobs for `AuditLog` persistence ([`audit.prisma`](../../packages/database/src/prisma/db_main/audit.prisma)), user activity and webhooks. Append-only history uses dedicated `*Change` / `*AuditEvent` tables (`HarnessPolicyChange`, `AgentAssignmentChange`, `HarnessAuditEvent`). AuditLog payloads are envelope-encrypted ([`AuditLogRepository.encryption.ts`](../../packages/domains/src/repositories/generated/core/AuditLogRepository.encryption.ts)).

### 6.4 Validation at boundaries

- HTTP: the global pipe with `whitelist + forbidNonWhitelisted + forbidUnknownValues + transform` — declare every accepted field on a DTO.
- Config: env loaded and validated once at bootstrap (`IConfigService`); direct `process.env` reads of downstream URLs are lint-banned.
- Contract: zod schemas in `tests/contracts/schemas.ts`.
- Domain: `entity.validate()` + factory defaults.

### 6.5 ID conventions

UUIDs everywhere. New rows: UUIDv7 via `generateId()` ([`generateId.ts`](../../packages/domains/src/utils/generateId.ts)) — time-sortable, used as the keyset-pagination tiebreaker; Prisma `uuid(7)` covers rows created outside factories. Reserved seed prefixes ([`seed/00-constants.ts`](../../packages/database/src/prisma/db_main/seed/00-constants.ts)): `00000000-…` SYSTEM tenant (a config tier), `50000000-…` customer tenants (Global `SEED_TENANT_ID`, ArcaAI — never a fallback tier), `60000000-…` system user (also the `createdBy` default), `70000000-…` API keys.

### 6.6 Date and time

DB `DateTime` columns in UTC (`@default(now())`, `@updatedAt`); services use plain `Date`; response DTOs use ISO strings. Metrics bucketing is explicitly UTC (`startOfUtcDay` / `endOfUtcDay` in the consultation service). No moment/dayjs on the backend; `date-fns` in the UI.

### 6.7 Pagination

- Offset: `PaginatedQuery` ([`paginated.query.ts`](../../packages/applications/src/common/dto/paginated.query.ts)) — `page` (0-based), `limit`, `search`, `searchFields`, `filters` (bracket grammar `field[op]:value` joined by `;`, ops such as `eq`, `ne`, `gte`, `lte`, `contains`, `icontains`, `in`, `notIn`, `isNull`, `|` separating list members; a bare `field:value` is ignored), `sort` (`name:asc,...`); converted by `withFormattedPaginatedProps` / `withFormattedCountProps` ([`paginatedQueryParamConverters.ts`](../../packages/applications/src/common/paginatedQueryParamConverters.ts)); returned as `PaginatedResponse`.
- Cursor (opt-in, large tables): [`cursorPagination.ts`](../../packages/applications/src/common/cursorPagination.ts) — opaque base64url `(sortKey, uuidv7 id)` token, hard page cap, `hasMore`.

### 6.8 Optimistic concurrency

Every admin PATCH on a versioned resource: the client reads `_version` (strong `ETag` from `ETagInterceptor`) → sends `If-Match` (`@RequiresIfMatch()`, else 428) → `@ExpectedVersion()` extracts it (header overrides body `expectedVersion`) → `repository.updateWithVersion(id, entity, expectedVersion)` → drift throws `OptimisticConcurrencyException` → 412. Soft-delete and restore bump `_version` too. Exemplar chain: `DepartmentController.update` → `DepartmentService.update` → `Repository.updateWithVersion`. The boot audit [`occ-coverage-audit.ts`](../../apps/api/src/bootstrap/occ-coverage-audit.ts) checks coverage.

`If-Match: "0"` is create-intent: `STRONG_VALIDATOR_RE` in [`expectedVersion.decorator.ts`](../../apps/api/src/decorators/expectedVersion.decorator.ts) accepts `"0"`, a GET on a not-yet-materialised config row returns `version: 0` with no ETag, and each service's compare-and-set decides: `0` against no row creates it; `0` against an existing row is stale and must 412 (exemplar `AiProviderConnectionService`).

### 6.9 Idempotency

There is no generic idempotency middleware. Idempotency is per feature: duplicate-code checks before create (`DepartmentService`), `Idempotency-Key` on selected consultation and agent-run routes, Temporal durable execution for the harness loop, and bounded retries on sys-event jobs (`SYS_EVENT_JOB_OPTIONS` in `sysEvent.service.ts`). Do not claim more.

### 6.10 Settings storage — Vault vs Database

The database is the control plane; Vault is the crypto substrate, never the control plane. The data classes, storage tiers, `failMode`, anti-patterns and reusable primitives are defined in [configuration-storage-classification.md](./configuration-storage-classification.md); tier rules and their mechanics in [`.claude/rules/09-infrastructure-devops.md`](../../.claude/rules/09-infrastructure-devops.md). Code primitives:

- [`secret-field.util.ts`](../../packages/applications/src/services/baseServices/_meta/secrets/secret-field.util.ts) — `encryptSecretField` / `decryptSecretField` / `parseKeyVersionFromCiphertext` for every tenant-secret column (a behaviour-identical twin lives in the domains `GlobalSettingRepository.encryption.ts`; keep them in step).
- `packages/applications/src/services/settings-registry/` — the typed catalog, `assertWithinMaxScope` and the `walkCascade` cascade primitive.
- `AppSettingsService` ([`appSettings.service.ts`](../../packages/applications/src/services/baseServices/_meta/appSettings/appSettings.service.ts)) — `GlobalSetting` convergence in three layers: same-instance `@OnEvent(ResourceUpdated)` refresh; cross-instance Redis pub/sub on `app-settings:invalidate`; and the `updateCacheAppSettings` cron (`'45 * * * * *'`) as the fail-open backstop when Redis is absent.

---

## 7. Known internal inconsistencies

Each item is a real split in today's code. Resolved items are deleted, not struck through.

1. **Architecture lint is advisory inside `packages/*`.** `flat/library.js` loads `eslint-plugin-only-warn`; the same rules are errors in `apps/api`. Treat the warnings as errors.
2. **Excluded-service debt is codified.** The service rule still ignores `services/audit/**`, `services/tenant/**` and `services/user/userRoleAssignment/**`, and `tenant.service.ts` and `audit/authorization-audit.service.ts` still use `databaseService.client`.
3. **Test placement is split.** Unit tests use both `__tests__/` folders and sibling `*.test.ts`; Python tests are `src/<pkg>/tests/` for text, guardrail, harness, tts and vllm but top-level `tests/` for stt and nlp.
4. **Two `CoreUnitOfWorkService` implementations** — domains (used by repositories) and applications (a wrapper whose `startTransaction` / `endTransaction` has no production caller; the proven pattern is `baseClient.$transaction(callback)`).
5. **Tailwind config duality.** `packages/config-tailwind/tailwind.config.ts` is an empty shell; the theme is `globals.css`.
6. **Auth decorators have two import paths** — `packages/applications/src/authorization/decorators.ts` and the `apps/api/src/decorators` re-export. Prefer the re-export inside `apps/api`.
7. **`BaseProxyController` has no users** — it ships with a unit test but no controller extends it.
8. **The Python effective-config pull client is duplicated by design** in every service's `core/effective_config.py`; factoring it out is a deferred owner decision.

---

## 8. Quick reference

1. Follow the Prisma section order: meta → `tenantId` → core → resource status → audit → tags → relations → named indexes + `@@schema("core")`.
2. Edit schema in `packages/database/src/prisma/db_main/*.prisma`; create migrations with `pnpm db:migrate:create` / `db:migrate`; never edit committed migration SQL.
3. Use `getExtendedPrismaClient()` / `CoreDatabaseService.client`; never import `getPlatformAdminPrismaClient_Unscoped`.
4. Never touch `this.databaseService.client` in controllers or services — go through a repository.
5. Never read downstream URLs from `process.env` in `apps/api/src/modules/**` — use `IConfigService.getConfigValue(...)`.
6. Create entities with `XxxFactory.CreateXxx(props)`; never `new XxxEntity()` in services.
7. Mutate through setters; update with `this.updateEntity(entity, dto)` then `repository.updateWithVersion(id, entity, expectedVersion)`.
8. `repository.softDelete(id)`, never hard delete; a model without soft delete goes in `MODELS_WITHOUT_SOFT_DELETE` (and `TENANT_SCOPED_MODELS` if tenant-scoped).
9. Broadcast `this.broadcastSysEvent(...)` after every successful mutation.
10. Expose services through Symbol tokens; modules import `CommonServiceModule` + `CoreDatabaseModule`.
11. Return Response DTOs (`XxxDtoMapper.toResponse`), never domain entities.
12. Declare every request field on a class-validator DTO.
13. Gate controllers with `@CanManage` / `@Authorize` and an explicit credential-class posture (`@RequiredScopes` or `@ForbidApiKey`; `@RequiredSvcScopes` or `@ForbidServiceAccount`); `@Public()` is the only auth opt-out.
14. Cross-tenant access → `NotFoundException`; use `assertParentInScope` / `assertEqualTenants` for parent references.
15. Versioned PATCH routes use `@RequiresIfMatch()` + `@ExpectedVersion()`; drift 412, missing header 428; never write `_version` from a mapper.
16. Run Python tooling through `arcaenv` (`pnpm <svc>:test|lint|format|typecheck`); after a dependency change, `uv lock` at the root.
17. Every FastAPI service: pydantic-settings with an `env_prefix`, structlog, `/api/v1/health`, `X-Service-Token` + `X-Tenant-Id` middleware.
18. Unit tests in `__tests__/*.test.ts`, integration in `**/integration/**`, API e2e in `apps/api/tests/e2e/*.spec.ts`.
19. Env files per `NODE_ENV`, none in CI or production; new runtime env vars go in `turbo.json#globalEnv`; configuration that is not bootstrap belongs in the DB/Vault tiers; never commit secrets.
20. UI: React 19 function components extending shadcn primitives with `cva`, `data-slot`, `cn()` and tokens from `globals.css`; SDK state in the internal Zustand store behind hooks.

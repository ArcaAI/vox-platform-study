import {
  AI_TASK_KEYS,
  AiRoutingPolicyResponse,
  CreateAiRoutingPolicyRequest,
  EffectiveRoutingPolicyResponse,
  IActiveUserContext,
  IAiRoutingPolicyService,
  PlatformTaskDefaultsResponse,
  ProviderConfigurationExport,
  ReplaceTaskDefaultsRequest,
  TASK_DEFAULT_TIERS,
  TaskDefaultOverrideCountResponse,
  PlatformDefaultsOffResponse,
  TaskDefaultsResponse,
  TaskDefaultTier,
  UpdateAiRoutingPolicyRequest,
  isSuperAdmin,
  isTenantElectableTaskKey,
} from '@arcaai/applications';
import { SYSTEM_TENANT_ID } from '@arcaai/domains';
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Inject,
  NotFoundException,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiExtraModels, ApiHeader, ApiOperation, ApiParam, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import { ClsService } from 'nestjs-cls';
import { CanManage, CanRead, ExpectedVersion, ForbidApiKey, ForbidServiceAccount, RequiresIfMatch } from '../../decorators';
import { resolveScopedTenantId } from '../../shared/tenant-scope';

/**
 * AiRoutingPolicyAdminController — provider ROUTING and FAILOVER policy
 * (mounted at `/admin/routing-policies` (global prefix →
 * `/api/v1/admin/routing-policies`).
 *
 * A policy is the ORDERED N-way candidate chain that serves one AI task: which
 * providers, in what order, and what may happen when the first one fails. It
 * sits above `AiProviderConnection` (where a provider lives + how to
 * authenticate to it); one-default-model-per-task resolution now lives on this
 * service itself (`resolveDefault` — TASK-881 absorbed `AiTaskDefault`).
 *
 * ## GOVERNANCE — a super-admin-only surface over per-tenant data
 *
 * The owner requirement is that **default routing and failover policies are
 * managed by the platform super admin**; a tenant expresses itself through its
 * own `AiProviderConnection` rows (its own keys), and a tenant-scoped policy row
 * — which OVERRIDES the platform default on presence — is authored by a super
 * admin on that tenant's behalf.
 *
 * `@CanManage('AiRoutingPolicy')` at class level keeps the deny-by-default boot
 * audit green; the actual super-admin boundary cannot be expressed by any
 * permission decorator (there is no "super admin" subject), so it is enforced
 * IMPERATIVELY in `AiRoutingPolicyService` — see the per-route `AUTH-NOTE:`
 * markers below and the `SUPER_ADMIN_ONLY_TASK_PREFIXES` precedent in
 * `ai-routing-policy/constants.ts`.
 *
 * TASK-1150 AC-38 is the one exception: a tenant admin reads and writes its OWN rows for
 * `text.generation`, `stt.transcribe` and `tts.synthesize` (`TENANT_ELECTABLE_TASK_KEYS`). Those
 * routes declare `GlobalSetting`, tenant-scoped, the same permission the provider connection screen
 * declares, and the service decides the key and the tenant. Promote, export and import stay as above.
 *
 * The two failure modes stay distinct: a caller who is not a super admin gets
 * **403** (a privilege rule on a resource they are addressing legitimately); a
 * policy id belonging to a tenant outside the resolved scope gets **404**
 * (404-over-403 — a 403 would confirm the id exists somewhere).
 *
 * ## Scope
 *
 * `?tenantId=` selects which tenant's policies the request acts on; the SYSTEM
 * tenant id addresses the platform default every tenant inherits. Super admins
 * act cross-tenant via that parameter (the console's working-tenant gate
 * normally supplies it), exactly as the retired `/admin/ai-task-defaults` did (TASK-881).
 */
/**
 * ## Credential classes
 *
 * API keys are refused outright (`@ForbidApiKey()`, the admin-plane rule).
 *
 * Service accounts are refused too, and that refusal is DECLARED with
 * `@ForbidServiceAccount()` rather than left to deny-by-default. Since
 * the admin plane is the machine class's plane, so silence there is ambiguous
 * rather than safe — the boot audit refuses to start on an undeclared admin
 * route precisely so a missed sweep cannot be mistaken for a deliberate
 * closure. This one is deliberate: a routing-policy write redirects PHI to a
 * different vendor, and granting a machine identity that power needs an owner
 * decision rather than a scope invented in passing. Four admin controllers
 * already sit in this posture (impersonation, consent, monitoring, service
 * health), and the consequence is the same as theirs — the area does not appear
 * in the generated `@arcaai/vox-node` admin plane.
 *
 * To open it later: add `admin:ai-routing-policy:manage` to
 * `apikey-scopes.registry.ts` (the service-account registry renamespaces it to
 * `svc:admin:…` automatically), bump the two exact-count assertions in
 * `apikey-scopes.registry.test.ts`, declare `@RequiredSvcScopes` here, and
 * regenerate the five artifacts.
 */
@ApiBearerAuth()
@ApiTags('admin-ai-routing-policies')
@ApiExtraModels(EffectiveRoutingPolicyResponse)
@ForbidApiKey()
@ForbidServiceAccount()
@CanManage('AiRoutingPolicy')
@Controller('admin/routing-policies')
export class AiRoutingPolicyAdminController {
  constructor(
    @Inject(IAiRoutingPolicyService) private readonly routingPolicyService: IAiRoutingPolicyService,
    private readonly cls: ClsService<IActiveUserContext>,
  ) {}

  // AUTH-NOTE: TASK-1150 AC-38 — a tenant admin for the three electable keys on its own tenant; super admin otherwise. Enforced in the service.
  @CanRead('GlobalSetting')
  @Get()
  @ApiOperation({
    summary: 'List every routing-policy revision owned by one tenant',
    description:
      'Includes DRAFT, ACTIVE and ARCHIVED revisions so a super admin can see the supersede-only lineage and pick a rollback target. ' +
      'Pass `?tenantId=` to target a tenant, or the SYSTEM tenant id for the platform default. Super-admin only (403 otherwise).',
  })
  @ApiQuery({ name: 'tenantId', required: false, description: 'Target tenant. Defaults to the working tenant elevated into the request context.' })
  @ApiQuery({ name: 'taskKey', required: false, enum: [...AI_TASK_KEYS], description: 'Restrict to one AI task key.' })
  @ApiResponse({ status: 200, type: AiRoutingPolicyResponse, isArray: true })
  @ApiResponse({ status: 400, description: 'Unknown taskKey, or no tenant could be resolved for the request.' })
  @ApiResponse({ status: 403, description: 'Routing policies are managed by super administrators only.' })
  async list(@Query('tenantId') tenantId?: string, @Query('taskKey') taskKey?: string): Promise<AiRoutingPolicyResponse[]> {
    if (taskKey !== undefined) this.assertKnownTaskKey(taskKey);
    return this.routingPolicyService.list(this.resolveTenantId(tenantId), taskKey);
  }

  // AUTH-NOTE: the one route on this controller that is NOT unconditionally
  // super-admin-only, and deliberately so. `getEffective` is the RUNTIME
  // resolution — a tenant resolving what serves ITSELF is ordinary work — so
  // the service asserts super admin only when the target tenant differs from
  // the caller's own (a platform-governance read of someone else's config).
  // TASK-1150 AC-38 — a tenant admin reaches it for the three electable keys only (asserted below,
  // because the runtime callers of `getEffective` are not this route). The route sits BEFORE `:id`
  // so the literal path is not captured as an id.
  @CanRead('GlobalSetting')
  @Get('effective')
  @ApiOperation({
    summary: 'Resolve what actually serves a (tenant, task) right now',
    description:
      'Cascade: the request tenant ACTIVE policy → the SYSTEM platform default → none. Within the winning tier the most-specific `match` wins, ties broken ' +
      'by `priority` then by the authored `policyVersion`. Returns the primary candidate, the ALREADY-GATED fallback chain (same residency class, ' +
      'BAA-covered target, same funding tier — a hop crossing any of those is a rejection, not a fallback), every refused candidate with its reason, and a ' +
      'machine-readable `rejection` when nothing may serve. Naming `explicitProvider` engages the STRICT ruling: a named provider that cannot serve returns ' +
      '`provider_unavailable` rather than a silent substitution.',
  })
  @ApiQuery({ name: 'taskKey', required: true, enum: [...AI_TASK_KEYS] })
  @ApiQuery({ name: 'tenantId', required: false, description: 'Tenant to resolve for. The SYSTEM tenant id resolves the platform default itself.' })
  @ApiQuery({ name: 'model', required: false, description: 'Logical model the request asks for, evaluated against each policy `match.models`.' })
  @ApiQuery({ name: 'contextTokens', required: false, type: Number, description: 'Request context size, for the min/max context-window predicates.' })
  @ApiQuery({ name: 'explicitProvider', required: false, description: 'A provider the caller named explicitly (§3A.4).' })
  @ApiQuery({
    name: 'allowFallbacks',
    required: false,
    type: Boolean,
    description: 'Per-request opt-in, honoured only under STRICT_UNLESS_OPTED_IN. It can never widen the three hard gates.',
  })
  @ApiResponse({ status: 200, type: EffectiveRoutingPolicyResponse })
  @ApiResponse({ status: 400, description: 'Unknown or missing taskKey, or no tenant could be resolved.' })
  @ApiResponse({ status: 403, description: 'Routing policies are managed by super administrators only.' })
  async getEffective(
    @Query('taskKey') taskKey: string,
    @Query('tenantId') tenantId?: string,
    @Query('model') model?: string,
    @Query('contextTokens') contextTokens?: string,
    @Query('explicitProvider') explicitProvider?: string,
    @Query('allowFallbacks') allowFallbacks?: string,
  ): Promise<EffectiveRoutingPolicyResponse> {
    this.assertKnownTaskKey(taskKey);
    if (!isSuperAdmin(this.cls.get('user')) && !isTenantElectableTaskKey(taskKey as string)) {
      throw new ForbiddenException('Only the text.generation, stt.transcribe and tts.synthesize task defaults are open to a tenant administrator.');
    }
    const parsedTokens = contextTokens === undefined ? undefined : Number(contextTokens);
    if (parsedTokens !== undefined && !Number.isFinite(parsedTokens)) {
      throw new BadRequestException('`contextTokens` must be a number.');
    }
    return this.routingPolicyService.getEffective(this.resolveTenantId(tenantId), taskKey, {
      model: model ?? null,
      contextTokens: parsedTokens ?? null,
      explicitProvider: explicitProvider ?? null,
      allowFallbacks: allowFallbacks === 'true',
    });
  }

  // AUTH-NOTE: TASK-1166 — any admin reads the platform defaults as NAMES only (model, provider); no
  // connection id, URL or credential leaves the service, and no write on a SYSTEM row is granted.
  @CanRead('GlobalSetting')
  @Get('platform-defaults')
  @ApiOperation({
    summary: 'The platform task defaults, as a tenant may see them',
    description:
      'For text.generation, stt.transcribe and tts.synthesize: the SYSTEM tier models in serving order (elected default first, then priority, at most ' +
      'three), each with its model and provider NAME. Read-only and carries no connection id, endpoint or credential: this is what step 4 of a ' +
      "tenant's chain shows, not access to the platform rows.",
  })
  @ApiResponse({ status: 200, type: PlatformTaskDefaultsResponse, isArray: true })
  @ApiResponse({ status: 403, description: 'The caller is not an administrator.' })
  async getPlatformTaskDefaults(): Promise<PlatformTaskDefaultsResponse[]> {
    return this.routingPolicyService.getPlatformTaskDefaults();
  }

  // AUTH-NOTE: TASK-1166 — SUPER_ADMIN-only, imperatively in the service (403): it reads every tenant's rows.
  @Get('tenant-overrides')
  @ApiOperation({
    summary: 'Count tenants with their own task default, per task',
    description:
      'One grouped query across tenants: for each AI task key, how many customer tenants (and which) hold at least one live (ACTIVE, enabled) ' +
      'routing row of their own. Platform administrators only.',
  })
  @ApiResponse({ status: 200, type: TaskDefaultOverrideCountResponse, isArray: true })
  @ApiResponse({ status: 403, description: 'Platform administrators only.' })
  async countTenantOverrides(): Promise<TaskDefaultOverrideCountResponse[]> {
    return this.routingPolicyService.countTenantOverrides();
  }

  // AUTH-NOTE: TASK-1168 — SUPER_ADMIN-only, imperatively in the service (403), like `tenant-overrides`.
  @Get('platform-defaults-off')
  @ApiOperation({
    summary: 'Tenants with "use platform defaults" off, per task',
    description:
      'For text.generation, stt.transcribe and tts.synthesize: the customer tenants whose effective "follow platform defaults" value (per-task ' +
      'override, else tenant-wide, each tenant → SYSTEM) is off. Two reads across tenants. Platform administrators only.',
  })
  @ApiResponse({ status: 200, type: PlatformDefaultsOffResponse, isArray: true })
  @ApiResponse({ status: 403, description: 'Platform administrators only.' })
  async listPlatformDefaultsOff(): Promise<PlatformDefaultsOffResponse[]> {
    return this.routingPolicyService.listPlatformDefaultsOff();
  }

  // AUTH-NOTE: TASK-1166 — the `system` tier is SUPER_ADMIN-only (403); the `tenant` tier follows TASK-1150
  // AC-38 (a tenant admin, its own tenant, the three electable keys). Enforced in the service.
  @CanRead('GlobalSetting')
  @Get('tasks/:taskKey/defaults')
  @ApiOperation({
    summary: "Read one tier's ordered task defaults",
    description:
      'The live rows of the tier in serving order, plus the tier `version` (also sent as `ETag`) that `PUT tasks/:taskKey/defaults` takes as `If-Match`. ' +
      '`tier=system` reads the platform default (platform administrators only); `tier=tenant` reads `?tenantId=` or the working tenant.',
  })
  @ApiParam({ name: 'taskKey', enum: [...AI_TASK_KEYS] })
  @ApiQuery({ name: 'tier', required: true, enum: [...TASK_DEFAULT_TIERS] })
  @ApiQuery({ name: 'tenantId', required: false, description: 'Target tenant for `tier=tenant`. Ignored for `tier=system`.' })
  @ApiResponse({ status: 200, type: TaskDefaultsResponse })
  @ApiResponse({ status: 400, description: 'Unknown task key or tier.' })
  @ApiResponse({ status: 403, description: 'The tier or key is not open to the caller.' })
  @ApiResponse({ status: 404, description: 'The named tenant is not yours.' })
  async getTaskDefaults(
    @Param('taskKey') taskKey: string,
    @Query('tier') tier: TaskDefaultTier,
    @Query('tenantId') tenantId?: string,
  ): Promise<TaskDefaultsResponse> {
    this.assertKnownTaskKey(taskKey);
    this.assertKnownTier(tier);
    return this.routingPolicyService.getTaskDefaults(this.resolveTierTenantId(tier, tenantId), taskKey, tier);
  }

  // AUTH-NOTE: TASK-1166 — as the GET above: `system` is SUPER_ADMIN-only (403), `tenant` follows TASK-1150 AC-38.
  @CanManage('GlobalSetting')
  @Put('tasks/:taskKey/defaults')
  @RequiresIfMatch()
  @ApiOperation({
    summary: "Replace one tier's ordered task defaults atomically",
    description:
      'ONE transaction: every live ACTIVE row of the tier is archived (kept as an audit "before" and rollback target) and the candidates become ACTIVE ' +
      'rows, `priority` = position, the first elected as the default. A failure anywhere rolls the whole replace back, so a tier is never left without ' +
      'a default. One to three candidates. `If-Match` carries the tier `version` from the GET: drift → 412, missing → 428. Replacing with the same ' +
      'list writes nothing.',
  })
  @ApiParam({ name: 'taskKey', enum: [...AI_TASK_KEYS] })
  @ApiQuery({ name: 'tenantId', required: false, description: 'Target tenant for `tier: tenant`. Ignored for `tier: system`.' })
  @ApiHeader({ name: 'If-Match', description: 'RFC 7232 strong validator carrying the tier version.', required: true, example: '"7"' })
  @ApiResponse({ status: 200, type: TaskDefaultsResponse })
  @ApiResponse({ status: 400, description: 'Unknown task key, no or more than three candidates, or the same model twice.' })
  @ApiResponse({ status: 403, description: 'The tier or key is not open to the caller, or a tenant names a platform connection.' })
  @ApiResponse({ status: 404, description: 'The named tenant, model or connection is not yours.' })
  @ApiResponse({ status: 409, description: 'A model cannot serve the task or is not in the tenant plan.' })
  @ApiResponse({ status: 412, description: 'The tier changed since it was read — re-fetch and retry.' })
  @ApiResponse({ status: 428, description: 'If-Match header is required for this operation.' })
  async replaceTaskDefaults(
    @Param('taskKey') taskKey: string,
    @Body() request: ReplaceTaskDefaultsRequest,
    @ExpectedVersion() expectedFromHeader: number | undefined,
    @Query('tenantId') tenantId?: string,
  ): Promise<TaskDefaultsResponse> {
    this.assertKnownTaskKey(taskKey);
    const dto = { ...request, expectedVersion: expectedFromHeader ?? request.expectedVersion };
    return this.routingPolicyService.replaceTaskDefaults(this.resolveTierTenantId(dto.tier, tenantId), taskKey, dto);
  }

  // AUTH-NOTE: TASK-1150 AC-38 — a tenant admin for the three electable keys on its own tenant; super admin otherwise. Enforced in the service.
  @CanRead('GlobalSetting')
  @Get(':id')
  @ApiOperation({
    summary: 'Get one routing-policy revision',
    description: 'The `version` field is the OCC token the global ETagInterceptor stamps as `ETag` for the matching PATCH.',
  })
  @ApiParam({ name: 'id', description: 'Policy id (uuid7)' })
  @ApiQuery({ name: 'tenantId', required: false, description: 'Target tenant.' })
  @ApiResponse({ status: 200, type: AiRoutingPolicyResponse })
  @ApiResponse({ status: 403, description: 'Routing policies are managed by super administrators only.' })
  @ApiResponse({ status: 404, description: 'No such policy in the resolved tenant (a policy owned by another tenant answers 404, never 403).' })
  async getById(@Param('id') id: string, @Query('tenantId') tenantId?: string): Promise<AiRoutingPolicyResponse> {
    return this.routingPolicyService.getById(id, this.resolveTenantId(tenantId));
  }

  // AUTH-NOTE: TASK-1150 AC-38 — a tenant admin for the three electable keys on its own tenant; super admin otherwise. Enforced in the service.
  @CanManage('GlobalSetting')
  @Post()
  @ApiOperation({
    summary: 'Author a new routing-policy revision (DRAFT)',
    description:
      'Always created as a DRAFT: promotion is its own audited transition (`POST :id/activate`) because it is the moment PHI may start reaching a different ' +
      'vendor. Every candidate needs `connectionRef`, `model`, `residency` and a boolean `baaCovered` — the last two are read by the §3A.4 gates and are ' +
      'never defaulted on your behalf. Omitting `fallback` means NO fallback (maxDepth 0); absence is fail-closed.',
  })
  @ApiQuery({ name: 'tenantId', required: false, description: 'Tenant that will own the policy. The SYSTEM tenant id authors the platform default.' })
  @ApiResponse({ status: 201, type: AiRoutingPolicyResponse })
  @ApiResponse({
    status: 400,
    description: 'Unknown task key, no usable candidate, or a revision number that already exists for this (tenant, task).',
  })
  @ApiResponse({ status: 403, description: 'Routing policies are managed by super administrators only.' })
  async create(@Body() request: CreateAiRoutingPolicyRequest, @Query('tenantId') tenantId?: string): Promise<AiRoutingPolicyResponse> {
    return this.routingPolicyService.create(this.resolveTenantId(tenantId), request);
  }

  // AUTH-NOTE: TASK-1150 AC-38 — a tenant admin for the three electable keys on its own tenant; super admin otherwise. Enforced in the service.
  @CanManage('GlobalSetting')
  @Patch(':id')
  @RequiresIfMatch()
  @ApiOperation({
    summary: 'Update a routing-policy revision under optimistic concurrency',
    description:
      'A DRAFT is fully editable. On an ACTIVE or ARCHIVED revision only `killSwitch` may change — a served revision is a rollback target and an audit ' +
      '"before", so rewriting it in place would destroy both (§3A.8). To change live routing, author a new revision and activate it. `If-Match` (RFC 7232) ' +
      'carries the version read from the prior GET: drift → 412, missing → 428.',
  })
  @ApiParam({ name: 'id', description: 'Policy id (uuid7)' })
  @ApiQuery({ name: 'tenantId', required: false, description: 'Target tenant.' })
  @ApiHeader({ name: 'If-Match', description: 'RFC 7232 strong validator carrying the version the client read.', required: true, example: '"1"' })
  @ApiResponse({ status: 200, type: AiRoutingPolicyResponse })
  @ApiResponse({ status: 400, description: 'No changes to write, an unusable candidate list, or a routing-semantics edit on a non-DRAFT revision.' })
  @ApiResponse({ status: 403, description: 'Routing policies are managed by super administrators only.' })
  @ApiResponse({ status: 404, description: 'No such policy in the resolved tenant.' })
  @ApiResponse({ status: 412, description: 'Optimistic concurrency conflict — re-fetch and retry with the new version.' })
  @ApiResponse({ status: 428, description: 'If-Match header is required for this operation.' })
  async update(
    @Param('id') id: string,
    @Body() request: UpdateAiRoutingPolicyRequest,
    @ExpectedVersion() expectedFromHeader: number | undefined,
    @Query('tenantId') tenantId?: string,
  ): Promise<AiRoutingPolicyResponse> {
    const dto = { ...request, expectedVersion: expectedFromHeader ?? request.expectedVersion };
    return this.routingPolicyService.update(id, this.resolveTenantId(tenantId), dto);
  }

  // AUTH-NOTE: TASK-1150 AC-38 — a tenant admin for the three electable keys on its own tenant; super admin otherwise. Enforced in the service.
  @CanManage('GlobalSetting')
  @Post(':id/activate')
  @RequiresIfMatch()
  @ApiOperation({
    summary: 'Promote a DRAFT revision to ACTIVE',
    description:
      'Archives the revision it supersedes (never deletes it — §3A.8 keeps every revision addressable for a one-click rollback), stamps ' +
      '`supersedesVersion` and `activatedAt`, and emits an audit event carrying before/after for both rows. `If-Match` carries the DRAFT version.',
  })
  @ApiParam({ name: 'id', description: 'Policy id (uuid7) of the DRAFT to promote' })
  @ApiQuery({ name: 'tenantId', required: false, description: 'Target tenant.' })
  @ApiHeader({ name: 'If-Match', description: 'RFC 7232 strong validator carrying the DRAFT version.', required: true, example: '"1"' })
  @ApiResponse({ status: 201, type: AiRoutingPolicyResponse })
  @ApiResponse({ status: 400, description: 'The revision is not a DRAFT, or its candidate list is unusable.' })
  @ApiResponse({ status: 403, description: 'Routing policies are managed by super administrators only.' })
  @ApiResponse({ status: 404, description: 'No such policy in the resolved tenant.' })
  @ApiResponse({ status: 412, description: 'Optimistic concurrency conflict — re-fetch and retry with the new version.' })
  @ApiResponse({ status: 428, description: 'If-Match header is required for this operation.' })
  async activate(
    @Param('id') id: string,
    @ExpectedVersion() expectedFromHeader: number | undefined,
    @Query('tenantId') tenantId?: string,
  ): Promise<AiRoutingPolicyResponse> {
    return this.routingPolicyService.activate(id, this.resolveTenantId(tenantId), expectedFromHeader);
  }

  // AUTH-NOTE: TASK-1150 AC-38 — a tenant admin for the three electable keys on its own tenant; super admin otherwise. Enforced in the service.
  @CanManage('GlobalSetting')
  @Delete(':id')
  @ApiOperation({
    summary: 'Soft-delete a routing-policy revision',
    description: 'Sets `resourceStatus` to DELETED; the row is retained for the audit trail and is no longer resolved.',
  })
  @ApiParam({ name: 'id', description: 'Policy id (uuid7)' })
  @ApiQuery({ name: 'tenantId', required: false, description: 'Target tenant.' })
  @ApiResponse({ status: 200, type: AiRoutingPolicyResponse })
  @ApiResponse({ status: 403, description: 'Routing policies are managed by super administrators only.' })
  @ApiResponse({ status: 404, description: 'No such policy in the resolved tenant.' })
  async deleteById(@Param('id') id: string, @Query('tenantId') tenantId?: string): Promise<AiRoutingPolicyResponse> {
    return this.routingPolicyService.deleteById(id, this.resolveTenantId(tenantId));
  }

  // AUTH-NOTE: TASK-1150 AC-38 — a tenant admin for the three electable keys on its own tenant; super admin otherwise. Enforced in the service.
  @CanManage('GlobalSetting')
  @Post(':id/default')
  @RequiresIfMatch()
  @ApiOperation({
    summary: 'Elect this configuration as the default for its task',
    description:
      'ATOMIC: the incumbent default for the same (tenant, taskKey) is unset and this row set INSIDE ONE transaction, so the selection is never ' +
      'observable without a default — which matters because model selection is fail-closed, making that window an outage rather than a degraded ' +
      'state. A PostgreSQL partial unique index enforces "at most one default per selection" in the database, so two administrators electing ' +
      'different rows concurrently cannot both win. Idempotent: re-electing the current default returns 200 and writes nothing. `If-Match` (RFC 7232) ' +
      'carries the version read from the prior GET: drift → 412, missing → 428.',
  })
  @ApiParam({ name: 'id', description: 'Configuration id (uuid7) to elect' })
  @ApiQuery({ name: 'tenantId', required: false, description: 'Target tenant.' })
  @ApiHeader({ name: 'If-Match', description: 'RFC 7232 strong validator carrying the version the client read.', required: true, example: '"1"' })
  @ApiResponse({ status: 201, type: AiRoutingPolicyResponse })
  @ApiResponse({ status: 400, description: 'The configuration is disabled or deleted and cannot be elected.' })
  @ApiResponse({ status: 403, description: 'Routing configurations are managed by super administrators only.' })
  @ApiResponse({ status: 404, description: 'No such configuration in the resolved tenant.' })
  @ApiResponse({ status: 412, description: 'Optimistic concurrency conflict — re-fetch and retry with the new version.' })
  @ApiResponse({ status: 428, description: 'If-Match header is required for this operation.' })
  async setDefault(
    @Param('id') id: string,
    @ExpectedVersion() expectedFromHeader: number | undefined,
    @Query('tenantId') tenantId?: string,
  ): Promise<AiRoutingPolicyResponse> {
    return this.routingPolicyService.setDefault(id, this.resolveTenantId(tenantId), expectedFromHeader);
  }

  // AUTH-NOTE: SUPER_ADMIN-only, imperatively in the service (403); a foreign
  // configuration id is 404. The actor must administer BOTH tenants, which the
  // super-admin gate satisfies by construction.
  @Post(':id/promote')
  @ApiOperation({
    summary: 'Copy a configuration to another tenant',
    description:
      'NO CREDENTIAL IS COPIED. The copy re-points at the TARGET tenant own connection for the same (service, provider) through the standard ' +
      'tenant → SYSTEM cascade; a target with no such connection lands with none and must supply one (or inherit the platform default). The copy ' +
      'always lands as a DRAFT and is NEVER elected as the default, because promotion offers a configuration — it does not switch a tenant traffic. ' +
      'Elect it afterwards with POST :id/default.',
  })
  @ApiParam({ name: 'id', description: 'Configuration id (uuid7) to copy' })
  @ApiQuery({ name: 'tenantId', required: false, description: 'SOURCE tenant that owns the configuration.' })
  @ApiQuery({ name: 'targetTenantId', required: true, description: 'TARGET tenant to copy it into. Must differ from the source.' })
  @ApiResponse({ status: 201, type: AiRoutingPolicyResponse })
  @ApiResponse({ status: 400, description: 'Source and target tenant are the same.' })
  @ApiResponse({ status: 403, description: 'Routing configurations are managed by super administrators only.' })
  @ApiResponse({ status: 404, description: 'No such configuration in the resolved source tenant.' })
  async promote(
    @Param('id') id: string,
    @Query('targetTenantId') targetTenantId: string,
    @Query('tenantId') tenantId?: string,
  ): Promise<AiRoutingPolicyResponse> {
    if (!targetTenantId) {
      throw new BadRequestException('`targetTenantId` is required — promotion must name the tenant to copy the configuration into.');
    }
    return this.routingPolicyService.promote(id, this.resolveTenantId(tenantId), targetTenantId);
  }

  // AUTH-NOTE: SUPER_ADMIN-only, imperatively in the service (403).
  @Get('export')
  @ApiOperation({
    summary: 'Export provider configurations as portable JSON',
    description:
      'The artifact carries NO credential material and no characters of any key. Each configuration that needs a secret carries a `credentialRef` ' +
      'LOCATOR — built only from (service, provider, keyVersion) — naming WHICH credential an importing operator must supply out of band. ' +
      'Deliberately not a "last 4": four known characters of a live vendor key are a partial disclosure, not a mask, and producing one would ' +
      'require decrypting a key on a path whose entire purpose is to not handle key material. The finished artifact is re-checked structurally ' +
      'before it is returned.',
  })
  @ApiQuery({ name: 'tenantId', required: false, description: 'Tenant whose configurations to export.' })
  @ApiQuery({ name: 'taskKeys', required: false, description: 'Comma-separated task keys to limit the export to. Omit for every configuration.' })
  @ApiResponse({ status: 200, description: 'A secret-free provider-configuration artifact.' })
  @ApiResponse({ status: 400, description: 'An unknown task key was named.' })
  @ApiResponse({ status: 403, description: 'Routing configurations are managed by super administrators only.' })
  async exportConfigurations(@Query('tenantId') tenantId?: string, @Query('taskKeys') taskKeys?: string): Promise<ProviderConfigurationExport> {
    const keys = taskKeys
      ? taskKeys
          .split(',')
          .map((k) => k.trim())
          .filter(Boolean)
      : undefined;
    keys?.forEach((key) => this.assertKnownTaskKey(key));
    return this.routingPolicyService.exportConfigurations(this.resolveTenantId(tenantId), keys);
  }

  // AUTH-NOTE: SUPER_ADMIN-only, imperatively in the service (403).
  @Post('import')
  @ApiOperation({
    summary: 'Import provider configurations from an exported artifact',
    description:
      'An import can NEVER restore a credential — the artifact carries none. Configurations bind to the TARGET tenant own connection for the named ' +
      '(service, provider); where the source had a credential and the target has no connection, the row still lands and its `credentialRef` is ' +
      'returned in `requiresCredential` so the operator is told which secrets to supply rather than discovering it as a 503 later. Models are ' +
      'matched by SLUG on the tenant → SYSTEM cascade; a slug that resolves to nothing is SKIPPED, never guessed. Every imported row lands as a ' +
      'DRAFT and is NEVER elected, so an import cannot unseat a default the target tenant already chose.',
  })
  @ApiQuery({ name: 'tenantId', required: false, description: 'Tenant to import the configurations into.' })
  @ApiResponse({ status: 201, description: 'Counts of imported and skipped configurations, plus the credential locators still to be supplied.' })
  @ApiResponse({ status: 400, description: 'Unrecognised artifact format, or an unknown task key.' })
  @ApiResponse({ status: 403, description: 'Routing configurations are managed by super administrators only.' })
  async importConfigurations(
    @Body() artifact: ProviderConfigurationExport,
    @Query('tenantId') tenantId?: string,
  ): Promise<{ imported: number; skipped: number; requiresCredential: string[] }> {
    return this.routingPolicyService.importConfigurations(this.resolveTenantId(tenantId), artifact);
  }

  /** 400 for anything outside the fixed task-key registry (defense before the service re-checks). */
  private assertKnownTaskKey(taskKey: string | undefined): void {
    if (!taskKey || !(AI_TASK_KEYS as readonly string[]).includes(taskKey)) {
      throw new BadRequestException(`Unknown taskKey '${taskKey ?? ''}'. Valid task keys: ${AI_TASK_KEYS.join(', ')}`);
    }
  }

  /** 400 for a tier other than `tenant` / `system`. */
  private assertKnownTier(tier: string | undefined): asserts tier is TaskDefaultTier {
    if (!tier || !(TASK_DEFAULT_TIERS as readonly string[]).includes(tier)) {
      throw new BadRequestException(`Unknown tier '${tier ?? ''}'. Valid tiers: ${TASK_DEFAULT_TIERS.join(', ')}`);
    }
  }

  /**
   * TASK-1166 (F-2) — the tenant a task-defaults tier acts on. The `system` tier IS the SYSTEM tenant, so a
   * platform admin needs no working tenant (and no `?tenantId=`) to read or replace it, and a working tenant
   * never stands in for it. Everyone else goes through `resolveTenantId` unchanged: a tenant admin stays
   * pinned to its own tenant (another tenant is 404) and the service refuses it the `system` tier (403).
   */
  private resolveTierTenantId(tier: TaskDefaultTier | undefined, queryTenantId?: string): string {
    if (tier === 'system' && isSuperAdmin(this.cls.get('user'))) return SYSTEM_TENANT_ID;
    return this.resolveTenantId(queryTenantId);
  }

  /**
   * Super admins target `?tenantId=`; anyone else is pinned to their own tenant. A tenant admin now
   * reaches this route (TASK-1150 AC-38), so naming another tenant is the house 404, not a 403 that
   * would confirm the id means something.
   */
  private resolveTenantId(queryTenantId?: string): string {
    const user = this.cls.get('user');
    const own = this.cls.get('tenantId') ?? user?.tenantId;
    if (!isSuperAdmin(user) && queryTenantId && queryTenantId !== own) {
      throw new NotFoundException(`Tenant '${queryTenantId}' was not found.`);
    }
    return resolveScopedTenantId(user, this.cls.get('tenantId'), queryTenantId);
  }
}

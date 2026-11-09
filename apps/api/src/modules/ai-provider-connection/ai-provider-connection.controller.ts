import {
  AiProviderConnectionResponse,
  CONNECTION_ENABLED_SEMANTICS,
  DeclareConnectionModelsRequest,
  DiscoverProviderModelsResponse,
  IActiveUserContext,
  IProviderConnectionService,
  PROVIDER_SERVICES,
  PlatformDefaultConnectionsResponse,
  ProviderConnectionProbe,
  ProviderHealthService,
  ProviderService,
  TestProviderConnectionRequest,
  TestProviderConnectionResponse,
  UpsertAiProviderConnectionRequest,
} from '@arcaai/applications';
import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiParam, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import { ClsService } from 'nestjs-cls';
import { CanManage, CanRead, ExpectedVersion, RequiresIfMatch, ForbidApiKey, RequiredSvcScopes } from '../../decorators';
import { resolveScopedTenantId } from '../../shared/tenant-scope';

/** Validate the `:service` path segment against the frozen C5 vocabulary. */
function assertProviderService(value: string): ProviderService {
  if ((PROVIDER_SERVICES as readonly string[]).includes(value)) {
    return value as ProviderService;
  }
  throw new BadRequestException(`Unknown provider service '${value}'. Expected one of: ${PROVIDER_SERVICES.join(', ')}.`);
}

/**
 * ProviderConnectionController — the admin surface for provider connections
 * (WHERE a serving provider lives, HOW to authenticate) on the UNIFIED plane,
 * mounted at `/admin/providers` (global prefix → `/api/v1/admin/providers`).
 *
 * A connection row is keyed by (tenant, SERVICE, SLUG): `service` is the
 * capability discriminator (`PROVIDER_SERVICES` — the three inference
 * capabilities plus the `embeddings`/`rerank`/`vector` integrations) carried in the path, and
 * `slug` is the tenant's name for ONE connection. `provider` (`azure` is Azure
 * OpenAI under `llm`, Azure Speech under `stt`) is a property of the row.
 *
 * TASK-958 — a tenant may hold SEVERAL connections for one provider (two OpenAI
 * accounts, two Azure resources). Exactly one of each group is the DEFAULT: the
 * row the provider-name cascade resolves, the one the three-state `enabled` rule
 * is read on, and the one every pre-958 caller addressed — because a default's
 * slug IS its provider id, which is why every existing path still resolves the
 * same row. A named sibling is reached by binding a model declared on it.
 * The platform (SYSTEM) tier stays ONE row per CLOUD provider; since TASK-1166 (OD-1) it may hold
 * several slug-addressed self-hosted rows (`openai-compatible` + `providerType`, llm/stt/tts).
 *
 *  - `GET :service`             → every connection row for the scoped tenant (masked),
 *                                 grouped by provider, each group's default first. A
 *                                 tenant also gets the platform's built-in services for
 *                                 llm/stt/tts, masked to name and on/off (TASK-1150 AC-35).
 *  - `GET :service/platform-defaults` → the platform (SYSTEM) cloud rows the
 *                                 scoped TENANT inherits, masked and annotated
 *                                 with the cascade's verdict (TASK-954). Read-only.
 *  - `GET :service/:slug`       → ONE row (`version` drives the OCC token; a
 *                                 `version: 0` placeholder when none exists yet).
 *  - `PUT :service/:slug`       → create (`expectedVersion` 0) or CAS-update under
 *                                 `If-Match` (drift → 412, missing → 428). `provider`
 *                                 is required for a slug that is not a provider id;
 *                                 `isDefault: true` re-points the default atomically.
 *  - `PUT :service/:slug/models` → declare the models this connection serves
 *                                 (TASK-890 §3.7a): each becomes a tenant-owned
 *                                 registry row; the list is a full replacement.
 *  - `DELETE :service/:slug`    → soft-delete (its declared models go with it).
 *                                 Refused while it is the default of a provider
 *                                 whose siblings still live (409).
 *  - `POST :service/:slug/reset` → restore a PLATFORM-MANAGED row to its
 *                                 built-in default (TASK-932): super-admin only,
 *                                 SYSTEM tier only, no OCC.
 *  - `GET :service/:slug/discover` → the saved connection's `/v1/models` listing, each id
 *                                 flagged `registered` / `discovered` (TASK-1166 AC-B1).
 *  - `POST :service/:slug/test` → ephemeral "Test connection" probe (TASK-862):
 *                                 never persisted, no OCC; omitted fields fall
 *                                 back to the stored row (tenant → SYSTEM).
 *
 * SECRETS: `apiKey` is write-only. No response from any route on this controller
 * carries the ciphertext — presence is reported as `hasKey`. There is
 * deliberately NO reveal route: provider keys are Configured/None only.
 *
 * GOVERNANCE (enforced in `ProviderConnectionService`, not here, so the rule stays
 * descriptor/data-driven rather than duplicated per surface):
 *   - a TENANT row is permitted only for a provider listed under its service in
 *     `CLOUD_BYO_PROVIDERS` (C5); a self-host engine → `ForbiddenException` (403,
 *     a privilege rule on the caller's own tenant — NOT the 404-over-403
 *     cross-tenant posture);
 *   - a SYSTEM row may be written only by a super admin → 403;
 *   - a CUSTOMER tenant SEES only the cloud providers it may bring an account
 *     for (TASK-932 R-12): the built-in engines and the whole model-registry
 *     plane are platform infrastructure, so a direct read of one under a tenant
 *     scope is a 404 (the LIST alone names the built-ins, masked: TASK-1150) — the read half of the same boundary, in the house
 *     existence posture rather than the privilege one.
 *
 * Tenant admins are pinned to their CLS tenant by `resolveScopedTenantId`;
 * super admins act cross-tenant — incl. the SYSTEM platform default — via
 * `?tenantId=`. A cross-tenant by-id read returns 404, never 403.
 */
@ApiTags('admin-provider-connections')
@ApiBearerAuth()
@ForbidApiKey()
@RequiredSvcScopes('svc:admin:ai-provider:manage')
@Controller('admin/providers')
export class ProviderConnectionController {
  constructor(
    @Inject(IProviderConnectionService)
    private readonly connectionService: IProviderConnectionService,
    private readonly probe: ProviderConnectionProbe,
    private readonly cls: ClsService<IActiveUserContext>,
    private readonly health: ProviderHealthService,
  ) {}

  @Get(':service')
  @CanRead('GlobalSetting')
  @ApiOperation({
    summary: 'List provider connections for one service and the scoped tenant (keys never returned).',
    description:
      'A tenant sees its own rows. For `llm`, `stt` and `tts` it also sees the platform’s built-in self-hosted ' +
      'services, appended and marked `managedBy: "platform"` (TASK-1150 AC-35): only the service, provider, label and ' +
      '`enabled` are returned — no endpoint, no key state, no extras and no ceilings. They cannot be read singly, ' +
      'written or deleted by a tenant. The platform tier lists everything it owns, unmasked.',
  })
  @ApiParam({ name: 'service', description: 'Capability the connection serves.', enum: PROVIDER_SERVICES })
  @ApiQuery({ name: 'tenantId', required: false, description: 'Platform admins scope with this; tenant admins are pinned.' })
  @ApiResponse({ status: 200, type: [AiProviderConnectionResponse] })
  async list(@Param('service') service: string, @Query('tenantId') tenantId?: string): Promise<AiProviderConnectionResponse[]> {
    return this.connectionService.list(assertProviderService(service), this.resolveTenantId(tenantId));
  }

  /**
   * TASK-954 — declared BEFORE `:service/:provider`: Nest matches routes in
   * declaration order, so a later declaration would be captured as a read of a
   * provider literally named `platform-defaults` (and 404 as "no such row").
   */
  @Get(':service/platform-defaults')
  @CanRead('GlobalSetting')
  @ApiOperation({
    summary: 'The platform defaults this tenant inherits for one service — read-only, masked.',
    description:
      'The platform (SYSTEM) tier’s cloud BYO rows for the service, one entry per cloud provider (a `version: 0` ' +
      'placeholder where the platform has no row), each annotated with the cascade’s verdict for the scoped tenant: ' +
      '`overridden` (the tenant’s own enabled key wins) · `vetoed` (the tenant disabled its own row) · `not-entitled` ' +
      '(no platform-default grant) · `not-configured` · `off` · `inherited`. Keys are never returned (`hasKey` only) and ' +
      'nothing here is writable under a tenant scope — a tenant configures its OWN rows on `PUT :service/:slug`. ' +
      'Platform-managed engines and the model registry are never listed. The SYSTEM tier itself is refused (400): it ' +
      'is the top of the cascade.',
  })
  @ApiParam({ name: 'service', description: 'Capability the connections serve.', enum: PROVIDER_SERVICES })
  @ApiQuery({ name: 'tenantId', required: false, description: 'Platform admins scope with this; tenant admins are pinned.' })
  @ApiResponse({ status: 200, type: PlatformDefaultConnectionsResponse })
  @ApiResponse({ status: 400, description: 'Unknown service segment, or the platform (SYSTEM) tier itself.' })
  @ApiResponse({ status: 403, description: 'A tenant admin scoping another tenant.' })
  async listPlatformDefaults(@Param('service') service: string, @Query('tenantId') tenantId?: string): Promise<PlatformDefaultConnectionsResponse> {
    return this.connectionService.listPlatformDefaults(assertProviderService(service), this.resolveTenantId(tenantId));
  }

  @Get(':service/:slug')
  @CanRead('GlobalSetting')
  @ApiOperation({ summary: 'Read one provider connection (key never returned; placeholder when absent).' })
  @ApiParam({ name: 'service', description: 'Capability the connection serves.', enum: PROVIDER_SERVICES })
  @ApiParam({
    name: 'slug',
    description:
      'Connection name within (tenant, service) — immutable after create. Equal to the provider id on the default ' +
      'connection of each provider and on every platform row (`azure`), so pre-TASK-958 paths are unchanged; a named ' +
      'sibling carries its own (`openai-research`).',
    example: 'azure',
  })
  @ApiQuery({ name: 'tenantId', required: false })
  @ApiResponse({ status: 200, type: AiProviderConnectionResponse })
  @ApiResponse({ status: 404, description: 'Not found — including a row owned by another tenant.' })
  async getOne(
    @Param('service') service: string,
    @Param('slug') slug: string,
    @Query('tenantId') tenantId?: string,
  ): Promise<AiProviderConnectionResponse> {
    return this.connectionService.getRow(assertProviderService(service), slug, this.resolveTenantId(tenantId));
  }

  @Put(':service/:slug')
  @CanManage('GlobalSetting')
  @RequiresIfMatch()
  @ApiOperation({
    summary: 'Create or update one provider connection.',
    description:
      'Optimistic concurrency is enforced: the `If-Match` header (RFC 7232) is REQUIRED and the server runs a ' +
      "Compare-And-Set against the row's `_version`. When present the header overrides the body-field " +
      '`expectedVersion`. Version drift → `412`; missing header → `428`. Use `expectedVersion: 0` to create. ' +
      'A supplied `apiKey` is Vault-Transit encrypted and never returned; omitting it leaves the stored key intact. ' +
      `**\`enabled\` is three-state.** ${CONNECTION_ENABLED_SEMANTICS}`,
  })
  @ApiParam({ name: 'service', description: 'Capability the connection serves.', enum: PROVIDER_SERVICES })
  @ApiParam({
    name: 'slug',
    description:
      'Connection name within (tenant, service) — immutable after create. Equal to the provider id on the default ' +
      'connection of each provider and on every platform row (`azure`), so pre-TASK-958 paths are unchanged; a named ' +
      'sibling carries its own (`openai-research`).',
    example: 'azure',
  })
  @ApiHeader({
    name: 'If-Match',
    description: 'RFC 7232 strong validator carrying the version the client read (e.g. `"7"`).',
    required: true,
    example: '"7"',
  })
  @ApiQuery({ name: 'tenantId', required: false })
  @ApiResponse({ status: 200, type: AiProviderConnectionResponse })
  @ApiResponse({
    status: 400,
    description:
      'Unknown service segment, an incomplete body for the provider’s requirements, or one of the TASK-958 naming ' +
      'rules: `CONNECTION_SLUG_INVALID` (the slug fails `^[a-z0-9][a-z0-9-]{1,62}$`) · `CONNECTION_PROVIDER_REQUIRED` ' +
      '(a new slug that is not a provider id, with no `provider` in the body) · `CONNECTION_MULTIPLICITY_UNSUPPORTED` ' +
      '(a second connection on a capability that resolves its provider by name only) · ' +
      '`PLATFORM_CONNECTION_PER_PROVIDER` (the platform tier is one row per provider, named after it) · ' +
      '`CONNECTION_DEFAULT_REQUIRED` (`isDefault: false` on the row that is, or would be, the default — elect ' +
      'another row instead) · `GOVERNANCE_REASON_REQUIRED` (TASK-1166: a platform administrator writing another ' +
      'tenant’s endpoint must send `reason`, 10 to 500 characters).',
  })
  @ApiResponse({ status: 403, description: 'Non-listed provider on a tenant row, or a SYSTEM row without super admin.' })
  @ApiResponse({
    status: 409,
    description:
      '`CONNECTION_PROVIDER_IMMUTABLE` — the slug exists and serves a different vendor. A connection cannot change ' +
      'vendor under the models declared on it; create a new one. Also `QUOTA_EXCEEDED` when the plan’s ' +
      '`maxAiProviderConnections` ceiling is reached (CREATE only), and `CONNECTION_SUSPENDED` (TASK-1166) when a ' +
      'tenant turns on an endpoint the platform suspended — it may still edit it; only the platform restores it.',
  })
  @ApiResponse({ status: 412, description: 'Optimistic concurrency conflict — re-fetch and retry with the new version.' })
  @ApiResponse({ status: 428, description: 'If-Match header is required for this operation.' })
  async upsert(
    @Param('service') service: string,
    @Param('slug') slug: string,
    @Body() request: UpsertAiProviderConnectionRequest,
    @ExpectedVersion() expectedFromHeader: number | undefined,
    @Query('tenantId') tenantId?: string,
  ): Promise<AiProviderConnectionResponse> {
    // Header takes precedence over body when both are present. On a
    // `@RequiresIfMatch()` route the param decorator already 428'd if the header
    // was missing, so the `??` fallback only fires for unit tests and off-route
    // service-to-service traffic. The create case travels through the header too:
    // `If-Match: "0"` parses to 0 (create-intent) and the service CAS decides
    // create-vs-412.
    const dto = { ...request, expectedVersion: expectedFromHeader ?? request.expectedVersion };
    return this.connectionService.upsertRow(assertProviderService(service), slug, dto, this.resolveTenantId(tenantId));
  }

  @Put(':service/:slug/models')
  @CanManage('GlobalSetting')
  @ApiOperation({
    summary: "Declare the models this tenant's connection serves.",
    description:
      'Bring provider AND model together (TASK-890): the connection says WHERE the vendor account is, this says WHICH ' +
      'models it serves. Each entry becomes a TENANT-OWNED registry row visible only in this tenant\u2019s catalogue, ' +
      'bindable by an agent. The body is the WHOLE list — an entry that leaves it is soft-deleted (an agent still bound ' +
      'to it keeps its reference and fails its next publish, observably). Slugs are SERVER-generated and stable, and ' +
      'named after the CONNECTION (`<slug>-<wire model id>`), so two accounts of one vendor may declare the same ' +
      'model and get two separately bindable rows; a ' +
      'generated slug that would shadow a platform model is refused with `409 BYO_SLUG_SHADOWS_PLATFORM`, which names ' +
      'the platform row and a `byo-` prefixed `suggestedSlug` to re-send. No `If-Match`: this writes registry rows, not ' +
      'the connection row, so it carries no version of its own. Platform models are declared in `/admin/ai-models`.',
  })
  @ApiParam({ name: 'service', description: 'Capability the connection serves.', enum: PROVIDER_SERVICES })
  @ApiParam({
    name: 'slug',
    description:
      'Connection name within (tenant, service) — immutable after create. Equal to the provider id on the default ' +
      'connection of each provider and on every platform row (`azure`), so pre-TASK-958 paths are unchanged; a named ' +
      'sibling carries its own (`openai-research`).',
    example: 'azure',
  })
  @ApiQuery({ name: 'tenantId', required: false })
  @ApiResponse({ status: 200, type: AiProviderConnectionResponse, description: 'The connection, with its declared `models[]`.' })
  @ApiResponse({ status: 400, description: 'Unknown service, a task type the capability does not serve, or a duplicated model id.' })
  @ApiResponse({ status: 403, description: 'A SYSTEM connection, or a provider this tenant may not hold a row for.' })
  @ApiResponse({ status: 404, description: 'No connection row yet — save the credential before declaring its models.' })
  @ApiResponse({
    status: 409,
    description:
      'A generated slug would shadow a platform model (`BYO_SLUG_SHADOWS_PLATFORM`), or another connection of this ' +
      'tenant already minted it (`BYO_SLUG_TAKEN`, naming `otherConnectionSlug`). Both carry a `byo-` prefixed ' +
      '`suggestedSlug` to re-send.',
  })
  async declareModels(
    @Param('service') service: string,
    @Param('slug') slug: string,
    @Body() request: DeclareConnectionModelsRequest,
    @Query('tenantId') tenantId?: string,
  ): Promise<AiProviderConnectionResponse> {
    return this.connectionService.declareModels(assertProviderService(service), slug, request, this.resolveTenantId(tenantId));
  }

  @Delete(':service/:slug')
  @CanManage('GlobalSetting')
  @ApiOperation({
    summary: 'Soft-delete one provider connection.',
    description:
      'Deleting returns this (service, provider) to "no opinion", so the platform-provided credential may serve it ' +
      'again (subject to the platform-default entitlement). To BLOCK the provider instead — including the ' +
      'platform-provided key — keep the row and set `enabled: false`, which is a veto.',
  })
  @ApiParam({ name: 'service', description: 'Capability the connection serves.', enum: PROVIDER_SERVICES })
  @ApiParam({
    name: 'slug',
    description:
      'Connection name within (tenant, service) — immutable after create. Equal to the provider id on the default ' +
      'connection of each provider and on every platform row (`azure`), so pre-TASK-958 paths are unchanged; a named ' +
      'sibling carries its own (`openai-research`).',
    example: 'azure',
  })
  @ApiQuery({ name: 'tenantId', required: false })
  @ApiQuery({
    name: 'reason',
    required: false,
    description:
      'TASK-1166 AC-E2 — REQUIRED when a platform administrator deletes another tenant’s endpoint (10 to 500 characters); ' +
      'shown to that tenant’s admins and kept in the audit trail. Ignored on the tenant’s own deletes and on platform rows.',
  })
  @ApiResponse({ status: 200, description: 'Deleted.' })
  @ApiResponse({
    status: 400,
    description: '`GOVERNANCE_REASON_REQUIRED` — a platform delete of a tenant endpoint without a 10–500 character reason.',
  })
  @ApiResponse({ status: 403, description: 'Non-listed provider on a tenant row, or a SYSTEM row without super admin.' })
  @ApiResponse({ status: 404, description: 'No such connection — including one owned by another tenant.' })
  @ApiResponse({
    status: 409,
    description:
      '`CONNECTION_IS_DEFAULT` — this is its provider’s default connection and other connections of that provider ' +
      'still exist. Make one of them the default first (`PUT :service/:slug` with `isDefault: true`); the default is ' +
      'never promoted automatically, because that would silently change which vendor account existing agents spend.',
  })
  async remove(
    @Param('service') service: string,
    @Param('slug') slug: string,
    @Query('tenantId') tenantId?: string,
    @Query('reason') reason?: string,
  ): Promise<void> {
    return this.connectionService.deleteRow(assertProviderService(service), slug, this.resolveTenantId(tenantId), undefined, reason);
  }

  @Post(':service/:slug/reset')
  @HttpCode(200)
  @CanManage('GlobalSetting')
  @ApiOperation({
    summary: 'Reset one built-in provider connection to its platform default (super admin only).',
    description:
      'Restores the endpoint, `enabled` state, extras and key material of a PLATFORM-MANAGED row — the built-in ' +
      'inference engines (LM Studio, Ollama, vLLM, llama.cpp) and the model registry (Hugging Face, the S3/MinIO ' +
      'weight store) — from `BUILT_IN_CONNECTION_DEFAULTS`. **This is not `DELETE`.** Deleting a SYSTEM engine row does ' +
      'not return it to the default: `apps/text` resolves a self-hosted engine’s base URL only from the injected ' +
      'provider overrides, with no environment fallback, so a missing row is a 503 on every generation. Connection ' +
      'CEILINGS (`maxConcurrent`, `rpmLimit`, `tpmLimit`, `timeoutS`) are PRESERVED — they are an operator’s tuning ' +
      'of their own hardware, not part of the row’s identity. No `If-Match`: the operation means “whatever it ' +
      'says now, put it back”, so a stale token would refuse the caller who most needs it.',
  })
  @ApiParam({ name: 'service', description: 'Capability the connection serves.', enum: PROVIDER_SERVICES })
  @ApiParam({
    name: 'slug',
    description: 'Platform connection name. The platform tier holds one row per provider and its name IS the provider id, ' + 'e.g. `lm-studio`.',
    example: 'lm-studio',
  })
  @ApiQuery({ name: 'tenantId', required: false, description: 'Platform tier only — the SYSTEM tenant.' })
  @ApiResponse({ status: 200, type: AiProviderConnectionResponse, description: 'The restored row, masked.' })
  @ApiResponse({ status: 400, description: 'Unknown service segment.' })
  @ApiResponse({
    status: 403,
    description: 'Not a platform super administrator, or a tenant tier — built-in defaults live on the platform tier only.',
  })
  @ApiResponse({ status: 404, description: 'This (service, provider) ships no built-in default.' })
  async reset(
    @Param('service') service: string,
    @Param('slug') slug: string,
    @Query('tenantId') tenantId?: string,
  ): Promise<AiProviderConnectionResponse> {
    // AUTH-NOTE: SUPER_ADMIN-only, enforced imperatively in
    // `AiProviderConnectionService.resetRow` (`isSuperAdmin` → 403). The
    // decorator above understates the gate on purpose: there is no "super admin"
    // CASL subject, and tenant admins legitimately hold `manage:GlobalSetting`
    // for every OTHER operation on this controller. The 403 is a PRIVILEGE
    // boundary on the caller's own tenant, not the 404-over-403 cross-tenant
    // posture; the privilege check is row-INDEPENDENT and therefore runs first,
    // so it leaks no existence oracle over the provider id space.
    return this.connectionService.resetRow(assertProviderService(service), slug, this.resolveTenantId(tenantId));
  }

  @Post(':service/:slug/test')
  @HttpCode(200)
  @CanManage('GlobalSetting')
  @ApiOperation({
    summary: 'Test a provider connection against the live vendor.',
    description:
      'Probes the credential/endpoint BEFORE (or independent of) saving it. Every body field is optional: an omitted field ' +
      'falls back to the STORED row (the tenant row, else the SYSTEM platform default), so a saved write-only key can be ' +
      're-tested without re-entering it. A real auth-only call where the vendor exposes one (`probe: "auth"`), a ' +
      'reachability smoke test otherwise (`probe: "reachability"`). No Vault write, no OCC, the key is never logged. ' +
      'Tenant-supplied URLs must be https and public. When the probe tested the caller\'s own SAVED row (no typed key, no ' +
      'endpoint field that differs from the row), its verdict is stored as the row health (`healthStatus`, `healthCheckedAt`) ' +
      'exactly as the scheduled health check stores it, without changing `_version` or `updatedAt`. Anything else is ephemeral.',
  })
  @ApiParam({ name: 'service', description: 'Capability the connection serves.', enum: PROVIDER_SERVICES })
  @ApiParam({
    name: 'slug',
    description:
      'Connection name within (tenant, service) — immutable after create. Equal to the provider id on the default ' +
      'connection of each provider and on every platform row (`azure`), so pre-TASK-958 paths are unchanged; a named ' +
      'sibling carries its own (`openai-research`).',
    example: 'azure',
  })
  @ApiQuery({ name: 'tenantId', required: false })
  @ApiResponse({ status: 200, type: TestProviderConnectionResponse })
  @ApiResponse({ status: 400, description: 'Unknown service, missing endpoint/region for the probe, or a URL that failed validation.' })
  async testConnection(
    @Param('service') service: string,
    @Param('slug') slug: string,
    @Body() body: TestProviderConnectionRequest,
    @Query('tenantId') tenantId?: string,
  ): Promise<TestProviderConnectionResponse> {
    return this.health.testConnection(assertProviderService(service), slug, this.resolveTenantId(tenantId), body);
  }

  @Get(':service/:slug/discover')
  @CanManage('GlobalSetting')
  @ApiOperation({
    summary: 'List the models a saved provider connection serves, flagged registered or discovered.',
    description:
      'TASK-1166 AC-B1. Runs the Test-connection probe against the STORED connection (no body, nothing persisted) ' +
      'and returns its `/v1/models` ids, each flagged `registered` (a model row already names it on this connection, ' +
      'with its `modelId`) or `discovered`; registered ids the provider no longer lists follow with `listed: false`. ' +
      'A provider without a listing answers `ok: true` with no models — type the ids on ' +
      '`POST admin/ai-models/register-from-provider` instead. A platform admin discovers SYSTEM providers ' +
      '(`?tenantId=` the SYSTEM tenant); a tenant admin its own connections. `manage`, not `read`: the probe presents ' +
      'the stored key to the provider. Never returns the URL or the key.',
  })
  @ApiParam({ name: 'service', description: 'Capability the connection serves.', enum: PROVIDER_SERVICES })
  @ApiParam({ name: 'slug', description: 'Connection name within (tenant, service).', example: 'llama-pool' })
  @ApiQuery({ name: 'tenantId', required: false, description: 'Platform admins scope with this; tenant admins are pinned.' })
  @ApiResponse({ status: 200, type: DiscoverProviderModelsResponse })
  @ApiResponse({ status: 400, description: 'Unknown service segment.' })
  @ApiResponse({ status: 403, description: 'A tenant admin scoping another tenant.' })
  @ApiResponse({ status: 404, description: 'No saved connection by that name — including one owned by another tenant.' })
  async discover(
    @Param('service') service: string,
    @Param('slug') slug: string,
    @Query('tenantId') tenantId?: string,
  ): Promise<DiscoverProviderModelsResponse> {
    return this.probe.discover(assertProviderService(service), slug, this.resolveTenantId(tenantId));
  }

  private resolveTenantId(queryTenantId?: string): string {
    return resolveScopedTenantId(this.cls.get('user'), this.cls.get('tenantId'), queryTenantId);
  }
}

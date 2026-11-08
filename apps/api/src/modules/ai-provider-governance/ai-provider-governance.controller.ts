import {
  AiProviderConnectionActionResponse,
  AiProviderConnectionGovernanceResponse,
  GovernanceReasonRequest,
  IActiveUserContext,
  IAiProviderConnectionGovernanceService,
  PROVIDER_SERVICES,
  ProviderService,
  isSuperAdmin,
} from '@arcaai/applications';
import { BadRequestException, Body, Controller, Get, HttpCode, Inject, NotFoundException, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import { ClsService } from 'nestjs-cls';
import { CanManage, CanRead, ForbidApiKey, RequiredSvcScopes } from '../../decorators';
import { resolveScopedTenantId } from '../../shared/tenant-scope';

/** Validate the `:service` path segment against the frozen C5 vocabulary. */
function assertProviderService(value: string): ProviderService {
  if ((PROVIDER_SERVICES as readonly string[]).includes(value)) return value as ProviderService;
  throw new BadRequestException(`Unknown provider service '${value}'. Expected one of: ${PROVIDER_SERVICES.join(', ')}.`);
}

const SLUG_PARAM = {
  name: 'slug',
  description: 'The tenant’s connection name within (tenant, service), e.g. `hospital-gpu`.',
  example: 'hospital-gpu',
} as const;

/**
 * TASK-1166 (D-2) — the platform's control of a TENANT's own endpoint, on the `admin/providers` prefix
 * beside `ProviderConnectionController` (which keeps list / read / PUT / DELETE / reset / test).
 *
 *  - `POST :service/:slug/suspend` → SUSPENDED; the resolver stops serving it on the next request.
 *  - `POST :service/:slug/restore` → back to ENABLED.
 *  - `GET  :service/:slug/actions` → the governance history, newest first. It outlives the endpoint.
 *
 * Every action needs a reason (10–500 characters), is recorded, audited, and notifies the tenant's
 * admins in-app (OD-9). The rules live in `AiProviderConnectionGovernanceService`; this controller owns
 * the `:service` guard and the tenant scoping.
 */
@ApiTags('admin-provider-connections')
@ApiBearerAuth()
@ForbidApiKey()
@RequiredSvcScopes('svc:admin:ai-provider:manage')
@Controller('admin/providers')
export class ProviderGovernanceController {
  constructor(
    @Inject(IAiProviderConnectionGovernanceService)
    private readonly governance: IAiProviderConnectionGovernanceService,
    private readonly cls: ClsService<IActiveUserContext>,
  ) {}

  @Post(':service/:slug/suspend')
  @HttpCode(200)
  @CanManage('GlobalSetting')
  @ApiOperation({
    summary: 'Suspend a tenant’s endpoint (platform admins only; a reason is required).',
    description:
      'Sets the tenant’s connection to `SUSPENDED`. It stops serving inference on the next request, and the tenant cannot ' +
      're-enable it (409 `CONNECTION_SUSPENDED`); the tenant may still edit it. The action is recorded with its reason, ' +
      'audited, and the tenant’s admins are notified in-app. Suspending an already suspended endpoint changes nothing ' +
      '(`changed: false`).',
  })
  @ApiParam({ name: 'service', description: 'Capability the connection serves.', enum: PROVIDER_SERVICES })
  @ApiParam(SLUG_PARAM)
  @ApiQuery({ name: 'tenantId', required: true, description: 'The tenant that owns the endpoint.' })
  @ApiResponse({ status: 200, type: AiProviderConnectionGovernanceResponse })
  @ApiResponse({
    status: 400,
    description: '`GOVERNANCE_REASON_REQUIRED` (missing, or not 10–500 characters), an unknown service, or a SYSTEM target.',
  })
  @ApiResponse({ status: 403, description: 'Not a platform administrator — for every endpoint and tenant.' })
  @ApiResponse({ status: 404, description: 'The tenant holds no such endpoint.' })
  async suspend(
    @Param('service') service: string,
    @Param('slug') slug: string,
    @Body() body: GovernanceReasonRequest,
    @Query('tenantId') tenantId?: string,
  ): Promise<AiProviderConnectionGovernanceResponse> {
    // AUTH-NOTE: SUPER_ADMIN-only, enforced imperatively in `AiProviderConnectionGovernanceService.suspend`
    // (`isSuperAdmin` → 403). The decorator understates the gate on purpose: there is no "super admin"
    // CASL subject, and tenant admins hold `manage:GlobalSetting` for every other operation on this
    // prefix. The check is row-INDEPENDENT and runs first, so it leaks no existence oracle.
    const svc = assertProviderService(service);
    return this.governance.suspend(svc, slug, this.privilegedTarget(tenantId), body?.reason);
  }

  @Post(':service/:slug/restore')
  @HttpCode(200)
  @CanManage('GlobalSetting')
  @ApiOperation({
    summary: 'Restore a suspended tenant endpoint (platform admins only; a reason is required).',
    description:
      'Returns the tenant’s connection to `ENABLED`, exactly as the tenant left it. Recorded, audited and notified like a ' +
      'suspend. Restoring an endpoint that is not suspended changes nothing (`changed: false`).',
  })
  @ApiParam({ name: 'service', description: 'Capability the connection serves.', enum: PROVIDER_SERVICES })
  @ApiParam(SLUG_PARAM)
  @ApiQuery({ name: 'tenantId', required: true, description: 'The tenant that owns the endpoint.' })
  @ApiResponse({ status: 200, type: AiProviderConnectionGovernanceResponse })
  @ApiResponse({ status: 400, description: '`GOVERNANCE_REASON_REQUIRED`, an unknown service, or a SYSTEM target.' })
  @ApiResponse({ status: 403, description: 'Not a platform administrator — for every endpoint and tenant.' })
  @ApiResponse({ status: 404, description: 'The tenant holds no such endpoint.' })
  async restore(
    @Param('service') service: string,
    @Param('slug') slug: string,
    @Body() body: GovernanceReasonRequest,
    @Query('tenantId') tenantId?: string,
  ): Promise<AiProviderConnectionGovernanceResponse> {
    // AUTH-NOTE: SUPER_ADMIN-only, enforced imperatively in `AiProviderConnectionGovernanceService.restore`;
    // same reasoning as `suspend`.
    const svc = assertProviderService(service);
    return this.governance.restore(svc, slug, this.privilegedTarget(tenantId), body?.reason);
  }

  @Get(':service/:slug/actions')
  @CanRead('GlobalSetting')
  @ApiOperation({
    summary: 'List the platform’s actions on one tenant endpoint, newest first.',
    description:
      'Suspend, restore, edit and delete, each with its reason, who acted and when. Platform admins read any tenant ' +
      'via `?tenantId=`; a tenant reads its own. The history outlives the endpoint: it is still listed after a delete.',
  })
  @ApiParam({ name: 'service', description: 'Capability the connection serves.', enum: PROVIDER_SERVICES })
  @ApiParam(SLUG_PARAM)
  @ApiQuery({ name: 'tenantId', required: false, description: 'Platform admins scope with this; tenant admins are pinned.' })
  @ApiResponse({ status: 200, type: [AiProviderConnectionActionResponse] })
  @ApiResponse({ status: 400, description: 'Unknown service segment, or a platform admin with no tenant to read.' })
  @ApiResponse({ status: 404, description: 'Another tenant’s endpoint (404-over-403).' })
  async listActions(
    @Param('service') service: string,
    @Param('slug') slug: string,
    @Query('tenantId') tenantId?: string,
  ): Promise<AiProviderConnectionActionResponse[]> {
    const svc = assertProviderService(service);
    return this.governance.listActions(svc, slug, this.readTarget(tenantId));
  }

  /**
   * Suspend / restore: a platform admin's target. A tenant admin's call is passed through UNCHANGED so the
   * service answers it with its one row-independent 403 — turning a foreign `?tenantId` into 404 here
   * would give a tenant two different answers for the same missing privilege.
   */
  private privilegedTarget(queryTenantId?: string): string {
    const user = this.cls.get('user');
    const clsTenantId = this.cls.get('tenantId');
    if (isSuperAdmin(user)) return resolveScopedTenantId(user, clsTenantId, queryTenantId);
    return queryTenantId ?? clsTenantId ?? user?.tenantId ?? '';
  }

  /** History: a tenant admin is pinned to its own tenant; another tenant is a 404 (404-over-403). */
  private readTarget(queryTenantId?: string): string {
    const user = this.cls.get('user');
    const clsTenantId = this.cls.get('tenantId');
    if (isSuperAdmin(user)) return resolveScopedTenantId(user, clsTenantId, queryTenantId);
    const own = clsTenantId ?? user?.tenantId ?? undefined;
    if (!own) throw new BadRequestException('Tenant context is required.');
    if (queryTenantId && queryTenantId !== own) throw new NotFoundException('Resource not found');
    return own;
  }
}

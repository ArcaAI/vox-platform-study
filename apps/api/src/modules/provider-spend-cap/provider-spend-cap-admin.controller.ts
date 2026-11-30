import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Inject, Param, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiParam, ApiResponse, ApiTags } from '@nestjs/swagger';
import {
  CreateProviderSpendCapRequest,
  IProviderSpendCapService,
  ProviderSpendCapResponse,
  UpdateProviderSpendCapRequest,
} from '@arcaai/applications';
import { CanManage, CanRead, ExpectedVersion, ForbidApiKey, RequiredSvcScopes, RequiresIfMatch } from '../../decorators';

const TENANT_PARAM = { name: 'tenantId', description: 'The capped (customer) tenant.' } as const;
const CAP_PARAM = { name: 'capId', description: 'The spend cap id.' } as const;

/**
 * TASK-1188 C-4 (P3-OD-3) — monthly caps on a tenant's PLATFORM-FUNDED spend at one provider of one
 * service, or at one platform (SYSTEM) connection of it. Platform-governed, like the entitlements: a
 * platform administrator writes them; the capped tenant reads its own on `tenants/me/spend-caps`.
 *
 * A reached cap makes the model eligibility gate refuse that provider's platform-funded candidates
 * with `SPEND_CAP_REACHED`, at every tier: with autoSwitch on, the chain falls through; with it off, a
 * selected model answers 409. The tenant's own (BYO) spend never counts and is never capped. The
 * tenant's admins are notified at 80 % and 100 % (configurable), once per cap per month.
 */
@ApiTags('admin-entitlements')
@ApiBearerAuth()
@ForbidApiKey()
@RequiredSvcScopes('svc:admin:entitlement:manage')
@Controller('admin/tenants/:tenantId/spend-caps')
export class ProviderSpendCapAdminController {
  constructor(@Inject(IProviderSpendCapService) private readonly caps: IProviderSpendCapService) {}

  @Get()
  @CanRead('ProviderSpendCap')
  @ApiOperation({
    summary: "List a tenant's provider spend caps with this month's platform-funded spend.",
    description: 'Each cap carries `spentMicros`, `spentPct` and `reached` for the current UTC month. Platform administrators read any tenant.',
  })
  @ApiParam(TENANT_PARAM)
  @ApiResponse({ status: 200, type: [ProviderSpendCapResponse] })
  @ApiResponse({ status: 404, description: 'Another tenant (404-over-403).' })
  list(@Param('tenantId') tenantId: string): Promise<ProviderSpendCapResponse[]> {
    return this.caps.listForTenant(tenantId);
  }

  @Get(':capId')
  @CanRead('ProviderSpendCap')
  @ApiOperation({ summary: 'Read one provider spend cap (its `version` is the ETag for PATCH).' })
  @ApiParam(TENANT_PARAM)
  @ApiParam(CAP_PARAM)
  @ApiResponse({ status: 200, type: ProviderSpendCapResponse })
  @ApiResponse({ status: 404, description: 'No such cap in that tenant.' })
  get(@Param('tenantId') tenantId: string, @Param('capId') capId: string): Promise<ProviderSpendCapResponse> {
    return this.caps.getForTenant(tenantId, capId);
  }

  @Post()
  @CanManage('ProviderSpendCap')
  @ApiOperation({
    summary: 'Create a provider spend cap for a tenant (platform administrators only).',
    description:
      'Caps the tenant’s platform-funded spend (SELL side, integer micros) at `(service, provider)`, or at one platform ' +
      'connection of it (`connectionId`, which must be a SYSTEM connection of that service and provider). At most one ' +
      'provider-wide cap exists per (tenant, service, provider): a second is 409 `SPEND_CAP_DUPLICATE`. Spend = this ' +
      'month’s daily usage rollups + today’s ledger; BYO spend and the BYO overhead line never count.',
  })
  @ApiParam(TENANT_PARAM)
  @ApiResponse({ status: 201, type: ProviderSpendCapResponse })
  @ApiResponse({ status: 400, description: '`SPEND_CAP_INVALID_CONNECTION`, `SPEND_CAP_UNKNOWN_PROVIDER`, or an invalid body.' })
  @ApiResponse({ status: 403, description: '`SPEND_CAP_PLATFORM_ADMIN_ONLY`, or `SPEND_CAP_SYSTEM_TENANT` (the platform is never capped).' })
  @ApiResponse({ status: 404, description: 'Unknown tenant.' })
  @ApiResponse({ status: 409, description: '`SPEND_CAP_DUPLICATE` — a cap on that target already exists.' })
  create(@Param('tenantId') tenantId: string, @Body() body: CreateProviderSpendCapRequest): Promise<ProviderSpendCapResponse> {
    // AUTH-NOTE: platform administrators only, enforced imperatively in `ProviderSpendCapService`
    // (`isSuperAdmin` → 403 `SPEND_CAP_PLATFORM_ADMIN_ONLY`) on top of `manage:ProviderSpendCap`. The
    // cap is platform-governed (P3-OD-3): a tenant must never lift its own cap, even if a tenant policy
    // were ever granted the subject. The check is row-INDEPENDENT and runs first (no existence oracle).
    return this.caps.create(tenantId, body);
  }

  @Patch(':capId')
  @CanManage('ProviderSpendCap')
  @RequiresIfMatch()
  @ApiOperation({
    summary: 'Edit a provider spend cap: amount, thresholds, or switch it off/on (platform administrators only).',
    description:
      'Optimistic concurrency is ENFORCED: the `If-Match` header (RFC 7232) is REQUIRED and carries the version read from ' +
      'the cap GET; it overrides the body `expectedVersion`. Drift is 412; a missing header is 428. The target ' +
      '(service, provider, connection) is the cap’s identity and is not editable.',
  })
  @ApiHeader({ name: 'If-Match', description: 'RFC 7232 strong validator carrying the version the client read (e.g. `"3"`).', required: true })
  @ApiParam(TENANT_PARAM)
  @ApiParam(CAP_PARAM)
  @ApiResponse({ status: 200, type: ProviderSpendCapResponse })
  @ApiResponse({ status: 400, description: 'No changes, or an invalid body.' })
  @ApiResponse({ status: 403, description: '`SPEND_CAP_PLATFORM_ADMIN_ONLY`.' })
  @ApiResponse({ status: 404, description: 'No such cap in that tenant.' })
  @ApiResponse({ status: 412, description: 'Optimistic concurrency conflict — re-fetch and try again with the new version.' })
  @ApiResponse({ status: 428, description: 'If-Match header is required for this operation.' })
  update(
    @Param('tenantId') tenantId: string,
    @Param('capId') capId: string,
    @Body() body: UpdateProviderSpendCapRequest,
    @ExpectedVersion() expectedFromHeader: number | undefined,
  ): Promise<ProviderSpendCapResponse> {
    // AUTH-NOTE: platform administrators only (see `create`).
    const effective: UpdateProviderSpendCapRequest = expectedFromHeader !== undefined ? { ...body, expectedVersion: expectedFromHeader } : body;
    return this.caps.update(tenantId, capId, effective);
  }

  @Delete(':capId')
  @CanManage('ProviderSpendCap')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete a provider spend cap (soft delete; platform administrators only).' })
  @ApiParam(TENANT_PARAM)
  @ApiParam(CAP_PARAM)
  @ApiResponse({ status: 204, description: 'Deleted.' })
  @ApiResponse({ status: 403, description: '`SPEND_CAP_PLATFORM_ADMIN_ONLY`.' })
  @ApiResponse({ status: 404, description: 'No such cap in that tenant.' })
  async remove(@Param('tenantId') tenantId: string, @Param('capId') capId: string): Promise<void> {
    // AUTH-NOTE: platform administrators only (see `create`).
    await this.caps.remove(tenantId, capId);
  }
}

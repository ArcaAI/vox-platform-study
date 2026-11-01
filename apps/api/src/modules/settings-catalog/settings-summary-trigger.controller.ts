import {
  CONSULTATION_SUMMARY_TRIGGER_KEY,
  EffectiveSettingsService,
  IActiveUserContext,
  IDepartmentAdminGuard,
  SettingsRegistryWriteService,
} from '@arcaai/applications';
import { Body, Controller, Delete, Get, Inject, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { ClsService } from 'nestjs-cls';
import { AuthorizeAny, ExpectedVersion, ForbidApiKey, NoOptimisticConcurrency, RequiredSvcScopes } from '../../decorators';
import {
  PutSummaryTriggerSettingRequest,
  ResetSummaryTriggerSettingResponse,
  SummaryTriggerSettingMode,
  SummaryTriggerSettingResponse,
} from './dto/summary-trigger-setting.dto';
import { resolveSettingsReadTenantId } from './settings-scope';

/**
 * TASK-1101 AC-12 — the TENANT tier of the note-generation trigger (`consultation.summaryTrigger`).
 *
 * A dedicated route, not a widening of `PUT registry/:key`: that route takes any key, so an agent
 * author would gain every tenant setting. Here the key is a constant, the scope is pinned to
 * `tenant`, and the body has no `key`/`scope`. The write goes through `SettingsRegistryWriteService`
 * (descriptor validation, OCC, audit, `ResourceUpdated`, cache refresh).
 *
 * Mounted at `admin/settings` inside `SettingsCatalogModule`, registered before `GlobalSettingModule`,
 * so the static segment wins over `admin/settings/:id`.
 */
@ApiTags('admin-settings-registry')
@ApiBearerAuth()
@ForbidApiKey()
@RequiredSvcScopes('svc:admin:settings:manage')
@Controller('admin/settings')
export class SettingsSummaryTriggerController {
  constructor(
    private readonly cls: ClsService<IActiveUserContext>,
    private readonly effective: EffectiveSettingsService,
    private readonly writeService: SettingsRegistryWriteService,
    @Inject(IDepartmentAdminGuard)
    private readonly departmentAdminGuard: IDepartmentAdminGuard,
  ) {}

  @Get('summary-trigger')
  @AuthorizeAny(['read', 'GlobalSetting'], ['manage', 'Agent'], ['manage', 'WorkflowDefinition'])
  @ApiOperation({
    summary: "The tenant's effective note-generation trigger",
    description: 'Effective tenant value (tenant row, else platform default) with its source and the TENANT row version (the `ETag`).',
  })
  @ApiResponse({ status: 200, type: SummaryTriggerSettingResponse })
  async getSetting(): Promise<SummaryTriggerSettingResponse> {
    const tenantId = this.tenantId();
    const [effective, version] = await Promise.all([
      this.effective.resolveEffective(CONSULTATION_SUMMARY_TRIGGER_KEY, { tenantId, departmentId: null, doctorId: null }),
      this.writeService.getBackingRowVersion(CONSULTATION_SUMMARY_TRIGGER_KEY, 'tenant'),
    ]);
    return { mode: effective.value as SummaryTriggerSettingMode, source: effective.sourceScope, version };
  }

  @Put('summary-trigger')
  @AuthorizeAny(['manage', 'GlobalSetting'], ['manage', 'Agent'], ['manage', 'WorkflowDefinition'])
  @NoOptimisticConcurrency(
    'create-or-update: `@RequiresIfMatch()` would 428 the FIRST write (no tenant row => no ETag); the registry write service applies the precondition once a row exists',
  )
  @ApiOperation({
    summary: "Set the tenant's note-generation trigger",
    description:
      '`manual` (the platform default): stopping a consultation only finalises the transcript; the note is requested with `POST consultations/:id/summary/async`. ' +
      '`auto_on_stop`: the note is written when recording stops. A department can override. A department-limited administrator is refused (403 `DEPARTMENT_ADMIN_SCOPE`).',
  })
  @ApiResponse({ status: 200, type: SummaryTriggerSettingResponse })
  @ApiResponse({ status: 400, description: 'Unknown mode, or a body field other than `mode` / `expectedVersion`.' })
  @ApiResponse({ status: 403, description: 'DEPARTMENT_ADMIN_SCOPE - a department-limited administrator may not write the tenant tier.' })
  @ApiResponse({ status: 412, description: 'The stored value changed since the caller read it.' })
  @ApiResponse({ status: 428, description: 'A tenant row exists and no `If-Match` was supplied.' })
  async putSetting(
    @Body() request: PutSummaryTriggerSettingRequest,
    @ExpectedVersion() expectedFromHeader: number | undefined,
  ): Promise<SummaryTriggerSettingResponse> {
    const tenantId = this.tenantId();
    // Row-independent gate first: a department-limited caller must not reach the tenant row.
    await this.departmentAdminGuard.assertMayManageTenantTier(tenantId);
    const expectedVersion = expectedFromHeader ?? request.expectedVersion;
    const written = await this.writeService.write(CONSULTATION_SUMMARY_TRIGGER_KEY, request.mode, {
      scope: 'tenant',
      ...(expectedVersion !== undefined ? { expectedVersion } : {}),
    });
    return { mode: written.value as SummaryTriggerSettingMode, source: 'tenant', version: written.version };
  }

  @Delete('summary-trigger')
  @AuthorizeAny(['manage', 'GlobalSetting'], ['manage', 'Agent'], ['manage', 'WorkflowDefinition'])
  @NoOptimisticConcurrency('reset-to-inherited: the outcome (no tenant row) does not depend on what the row contained')
  @ApiOperation({
    summary: "Reset the tenant's note-generation trigger to the platform default",
    description: 'Idempotent: `removed: false` when the tenant had no override.',
  })
  @ApiResponse({ status: 200, type: ResetSummaryTriggerSettingResponse })
  @ApiResponse({ status: 403, description: 'DEPARTMENT_ADMIN_SCOPE - a department-limited administrator may not write the tenant tier.' })
  async resetSetting(): Promise<ResetSummaryTriggerSettingResponse> {
    await this.departmentAdminGuard.assertMayManageTenantTier(this.tenantId());
    const result = await this.writeService.reset(CONSULTATION_SUMMARY_TRIGGER_KEY, { scope: 'tenant' });
    return { removed: result.removed };
  }

  /** The caller's tenant: pinned for a tenant admin; a platform admin needs a working tenant (400 otherwise). */
  private tenantId(): string {
    return resolveSettingsReadTenantId(this.cls.get('user'), this.cls.get('tenantId'), { scope: 'tenant' });
  }
}

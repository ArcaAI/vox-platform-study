import { IModelResidencyHistoryService, ModelResidencyHistoryQuery, ModelResidencyHistoryResponse } from '@arcaai/applications';
import { Controller, Get, Inject, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { CanManage, ForbidApiKey, RequiredSvcScopes } from '../../decorators';

/**
 * TASK-1084 — the read side of the model-residency audit trail. A sibling of `ModelResidencyController` on the same
 * `admin/model-residency` prefix, with the same class-level gate: `@ForbidApiKey()` keeps the business plane out and a
 * service account needs `svc:admin:model-residency:manage` (one scope, because every residency route demands
 * `manage:ModelResidencyPolicy`).
 */
@ApiBearerAuth()
@ApiTags('admin-model-residency')
@ForbidApiKey()
@Controller('admin/model-residency')
@CanManage('ModelResidencyPolicy')
export class ModelResidencyHistoryController {
  constructor(
    @Inject(IModelResidencyHistoryService)
    private readonly service: IModelResidencyHistoryService,
  ) {}

  // AUTH-NOTE: the class-level `@CanManage('ModelResidencyPolicy')` UNDERSTATES the real gate, exactly as on
  // `ModelResidencyController`: SUPER_ADMIN in a tenant-LESS context, enforced imperatively in
  // `ModelResidencyHistoryService.assertPlatformAdmin` (row-independent, so it runs first; a 403 privilege boundary,
  // never the 404-over-403 cross-tenant posture). Never widen or "fix" this decorator without reading the service first.
  @Get('history')
  @RequiredSvcScopes('svc:admin:model-residency:manage')
  @ApiOperation({
    summary: 'Read the history of load, unload, pin and policy changes',
    description:
      'Read-only, newest first, keyset-paginated: what was done to model residency, by whom, when, why and how it ended — read back from the audit ' +
      'log. Covers an operator`s load / replace / unload / pin / unpin / link / default-device, the outcome of each asynchronous load ' +
      '(`…succeeded` with its duration, `…failed` with the engine`s own words), the controller`s own enforcement (`policy.unload|pin|unpin`, ' +
      'actor `system`) and residency policy create / update / delete. `reason` is the operator`s text, verbatim. `modelKey` is the key the service ' +
      'holds the model under (`modelRef` in the catalogue); `from` / `to` bound the time of the action. Because `modelKey` and `service` are applied ' +
      'to the decrypted record, a page may come back with fewer than `limit` entries while `hasMore` is true — keep following `nextCursor`. ' +
      'Platform administrators only.',
  })
  @ApiResponse({ status: 200, type: ModelResidencyHistoryResponse })
  @ApiResponse({ status: 400, description: 'A malformed `cursor`, `from` / `to`, or an out-of-range `limit`.' })
  @ApiResponse({
    status: 403,
    description: 'Not a platform administrator, or a working tenant is selected (this surface is platform-wide and tenant-less).',
  })
  async history(@Query() query: ModelResidencyHistoryQuery): Promise<ModelResidencyHistoryResponse> {
    return this.service.history(query);
  }
}

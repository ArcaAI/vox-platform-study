import { Controller, Get, Inject, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiNotFoundResponse, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { ClsService } from 'nestjs-cls';
import { AiInferenceAttemptPageResponse, IActiveUserContext, IAiInferenceAttemptService, ListInferenceAttemptsQuery } from '@arcaai/applications';
import { CanRead, ForbidApiKey, RequiredSvcScopes } from '../../decorators';
import { assertTenantInScope, resolveScopedTenantId } from '../../shared/tenant-scope';

/**
 * The read plane of the per-attempt inference record (TASK-1150 C-6), mounted at
 * `/admin/inference-attempts`. Read-only: the rows arrive on `POST internal/inference-attempts`.
 *
 * Gated by `read:AgentTrajectory`, the ability that already covers per-call AI telemetry: tenant
 * admins hold it for their own tenant and platform admins for every tenant, so this surface adds no
 * new CASL subject or seeded policy.
 *
 * A foreign `?tenantId=` is a 404, not the helper's 403, so a caller cannot probe for tenants.
 */
@ApiBearerAuth()
@ApiTags('admin-inference-attempts')
@ForbidApiKey()
@RequiredSvcScopes('svc:admin:agent-trajectory:read')
@Controller('admin/inference-attempts')
@CanRead('AgentTrajectory')
export class AiInferenceAttemptController {
  constructor(
    @Inject(IAiInferenceAttemptService) private readonly attempts: IAiInferenceAttemptService,
    private readonly cls: ClsService<IActiveUserContext>,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'List inference attempts for one tenant, newest first.',
    description:
      'One row per attempt against an inference service, failed ones included: tier, connection, provider, model, durations, sizes, tokens, status and trace ids. Ids and numbers only, never a prompt, completion, transcript or audio. Not a cost source: the usage ledger is. Keyset paginated.',
  })
  @ApiResponse({ status: 200, type: AiInferenceAttemptPageResponse })
  @ApiNotFoundResponse({ description: 'The named tenant is not in the caller`s scope.' })
  async list(@Query() query: ListInferenceAttemptsQuery): Promise<AiInferenceAttemptPageResponse> {
    const { tenantId: queryTenantId, ...filters } = query;
    const user = this.cls.get('user');
    if (queryTenantId) assertTenantInScope(user, queryTenantId, 'notfound');
    return this.attempts.list(resolveScopedTenantId(user, this.cls.get('tenantId'), queryTenantId), filters);
  }
}

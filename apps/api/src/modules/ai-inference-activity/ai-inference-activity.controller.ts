import { Controller, Get, Inject, Param, Query } from '@nestjs/common';
import { ApiBadRequestResponse, ApiBearerAuth, ApiNotFoundResponse, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { ClsService } from 'nestjs-cls';
import {
  GetInferenceRequestQuery,
  IActiveUserContext,
  IAiInferenceActivityService,
  InferenceActivityBreakdownQuery,
  InferenceActivityBreakdownResponse,
  InferenceActivityProvidersQuery,
  InferenceActivityProvidersResponse,
  InferenceActivitySummaryQuery,
  InferenceActivitySummaryResponse,
  InferenceAttemptActivityPageResponse,
  InferenceRequestDetailResponse,
  InferenceRequestPageResponse,
  isSuperAdmin,
  ListInferenceAttemptsActivityQuery,
  ListInferenceRequestsQuery,
} from '@arcaai/applications';
import { CanRead, ForbidApiKey, RequiredSvcScopes } from '../../decorators';
import { assertTenantInScope, resolveScopedTenantIdOptional } from '../../shared/tenant-scope';

/**
 * The scope an activity read acts on (TASK-1166 AC-D1/D3). `undefined` reads EVERY tenant, which only
 * a platform admin with no working tenant gets; a platform admin's `?tenantId=` wins over its working
 * tenant. A tenant admin is pinned to its own tenant, and a foreign `?tenantId=` is a 404, not the
 * helper's 403, so a caller cannot probe for tenants. A named tenant that does not exist is the
 * service's 404.
 */
function scopeOf(cls: ClsService<IActiveUserContext>, queryTenantId: string | undefined): string | undefined {
  const user = cls.get('user');
  if (queryTenantId) assertTenantInScope(user, queryTenantId, 'notfound');
  const callerTenantId = cls.get('tenantId') || undefined;
  return resolveScopedTenantIdOptional(user, callerTenantId, queryTenantId ?? (isSuperAdmin(user) ? callerTenantId : undefined));
}

const WINDOW_NOTE = 'The window (`from`, `to`) is required and at most 7 days.';
const SCOPE_NOTE =
  'A platform admin with no working tenant reads every tenant; a tenant admin reads its own. An unknown or foreign `tenantId` is a 404. Ids, names and numbers only, never a prompt, completion, transcript or audio.';

/**
 * Inference requests across the attempt plane (TASK-1166 AC-D1…D4), mounted at
 * `/admin/inference-requests`. A request is grouped from its `AiInferenceAttempt` rows at query time
 * (OD-8). Gated like `admin/inference-attempts`: `read:AgentTrajectory`, which tenant admins hold for
 * their own tenant and platform admins for every tenant.
 */
@ApiBearerAuth()
@ApiTags('admin-inference-attempts')
@ForbidApiKey()
@RequiredSvcScopes('svc:admin:agent-trajectory:read')
@Controller('admin/inference-requests')
@CanRead('AgentTrajectory')
export class InferenceRequestController {
  constructor(
    @Inject(IAiInferenceActivityService) private readonly activity: IAiInferenceActivityService,
    private readonly cls: ClsService<IActiveUserContext>,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'List inference requests, newest first, one row per tenant and request.',
    description: `Each row: tenant, task (service and operation), final status, serving tier (the candidate kind of the last successful attempt), attempt count, total latency, and the provider, connection and model that served it. Filters: tenant, provider, connection, model, service, operation, agent (slug, or \`-\` for no agent), serving tier, final status; provider, connection, model and agent match any attempt. Each row carries the agent slug the request ran for. Keyset paginated. ${WINDOW_NOTE} ${SCOPE_NOTE}`,
  })
  @ApiResponse({ status: 200, type: InferenceRequestPageResponse })
  @ApiBadRequestResponse({ description: 'No window, a window over 7 days, or an invalid cursor.' })
  @ApiNotFoundResponse({ description: 'The named tenant does not exist or is not in the caller`s scope.' })
  async list(@Query() query: ListInferenceRequestsQuery): Promise<InferenceRequestPageResponse> {
    const { tenantId, ...filters } = query;
    return this.activity.listRequests(scopeOf(this.cls, tenantId), filters);
  }

  @Get(':requestId')
  @ApiOperation({
    summary: 'One inference request, its attempts tier by tier.',
    description: `Every attempt with its retry number, status, error class, latency, locality, whether the text was pseudonymized (derived from locality = cloud) and compute figures with their source labels. ${SCOPE_NOTE}`,
  })
  @ApiResponse({ status: 200, type: InferenceRequestDetailResponse })
  @ApiBadRequestResponse({ description: 'The request id spans several tenants and no `tenantId` was named.' })
  @ApiNotFoundResponse({ description: 'No such request in the caller`s scope, or the named tenant does not exist.' })
  async get(@Param('requestId') requestId: string, @Query() query: GetInferenceRequestQuery): Promise<InferenceRequestDetailResponse> {
    return this.activity.getRequest(scopeOf(this.cls, query.tenantId), requestId);
  }
}

/**
 * Inference activity aggregates (TASK-1166 AC-D5/D6), mounted at `/admin/inference-activity`. Same
 * gate and scope as `admin/inference-requests`. The providers read carries each connection's persisted
 * health (AC-D7, TASK-1166 L4); `attempts` is the flat attempts list behind the Attempts tab (L3).
 */
@ApiBearerAuth()
@ApiTags('admin-inference-attempts')
@ForbidApiKey()
@RequiredSvcScopes('svc:admin:agent-trajectory:read')
@Controller('admin/inference-activity')
@CanRead('AgentTrajectory')
export class InferenceActivityController {
  constructor(
    @Inject(IAiInferenceActivityService) private readonly activity: IAiInferenceActivityService,
    private readonly cls: ClsService<IActiveUserContext>,
  ) {}

  @Get('summary')
  @ApiOperation({
    summary: 'Inference activity totals and time series for a window.',
    description: `Requests, attempts, failure % (final status error or timeout), fallback-served % (of served requests), p95 request latency, and every time bucket of the window. Takes the same filters as the request list. ${WINDOW_NOTE} ${SCOPE_NOTE}`,
  })
  @ApiResponse({ status: 200, type: InferenceActivitySummaryResponse })
  @ApiBadRequestResponse({ description: 'No window, or a window over 7 days.' })
  @ApiNotFoundResponse({ description: 'The named tenant does not exist or is not in the caller`s scope.' })
  async summary(@Query() query: InferenceActivitySummaryQuery): Promise<InferenceActivitySummaryResponse> {
    const { tenantId, ...filters } = query;
    return this.activity.summary(scopeOf(this.cls, tenantId), filters);
  }

  @Get('breakdown')
  @ApiOperation({
    summary: 'Inference workload broken down by service, model, operation or tenant, with an estimated GPU time.',
    description: `Per group (top 8 by \`measure\`, default requests; the rest folded into \`other\`): requests, failed requests, p95 request latency, ESTIMATED GPU seconds and share, and hourly (6-hourly past 48 h) buckets. GPU time is attempt processing time on HOPE-hosted local engines, an upper bound under batching; groups served only by remote providers have none (\`gpuSeconds\` null, \`remote\` true). Totals cover the whole window. ${WINDOW_NOTE} ${SCOPE_NOTE}`,
  })
  @ApiResponse({ status: 200, type: InferenceActivityBreakdownResponse })
  @ApiBadRequestResponse({ description: 'No window, or a window over 7 days (`code: WINDOW_TOO_LARGE`).' })
  @ApiNotFoundResponse({ description: 'The named tenant does not exist or is not in the caller`s scope.' })
  async breakdown(@Query() query: InferenceActivityBreakdownQuery): Promise<InferenceActivityBreakdownResponse> {
    const { tenantId, ...filters } = query;
    return this.activity.breakdown(scopeOf(this.cls, tenantId), filters);
  }

  @Get('providers')
  @ApiOperation({
    summary: 'Inference attempts, error rate, p95 and health per provider connection for a window.',
    description: `One row per connection, built-in and tenant endpoints, with the owning tenant id and name, the last scheduled health probe (status and time), the enabled flag and whether the platform suspended it; busiest first, then connections in scope with no attempts in the window; at most 500 rows. ${WINDOW_NOTE} ${SCOPE_NOTE}`,
  })
  @ApiResponse({ status: 200, type: InferenceActivityProvidersResponse })
  @ApiBadRequestResponse({ description: 'No window, or a window over 7 days.' })
  @ApiNotFoundResponse({ description: 'The named tenant does not exist or is not in the caller`s scope.' })
  async providers(@Query() query: InferenceActivityProvidersQuery): Promise<InferenceActivityProvidersResponse> {
    const { tenantId, ...window } = query;
    return this.activity.providers(scopeOf(this.cls, tenantId), window);
  }

  @Get('attempts')
  @ApiOperation({
    summary: 'List inference attempts, newest first, across the attempt plane.',
    description: `One row per attempt, failed ones included: tenant, request id, chain position (tier, candidate kind, retry), task, provider, connection, model, agent slug, status, error class, HTTP status and latency. Every filter matches the attempt itself: provider, connection, model, service, operation, agent (slug, or \`-\` for no agent), candidate kind (\`tier\`) and status. Keyset paginated on start time and id. ${WINDOW_NOTE} ${SCOPE_NOTE}`,
  })
  @ApiResponse({ status: 200, type: InferenceAttemptActivityPageResponse })
  @ApiBadRequestResponse({ description: 'No window, a window over 7 days, or an invalid cursor.' })
  @ApiNotFoundResponse({ description: 'The named tenant does not exist or is not in the caller`s scope.' })
  async attempts(@Query() query: ListInferenceAttemptsActivityQuery): Promise<InferenceAttemptActivityPageResponse> {
    const { tenantId, ...filters } = query;
    return this.activity.listAttempts(scopeOf(this.cls, tenantId), filters);
  }
}

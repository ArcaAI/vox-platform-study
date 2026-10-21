import {
  AgentRunDetailResponse,
  AgentRunHistoryPageResponse,
  AgentRunHistoryService,
  GetAgentRunQuery,
  ListAgentRunsQuery,
} from '@arcaai/applications';
import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiResponse, ApiTags } from '@nestjs/swagger';
import { CanManage, ForbidApiKey, RequiredSvcScopes } from '../../decorators';

/**
 * AgentRunHistoryController — TASK-1086, the per-agent run history for a TENANT admin, mounted
 * beside `AgentAdminController` at `/admin/agents` with the SAME class gates (manage:Agent, off the
 * API-key surface, `svc:admin:agent:manage`).
 *
 * Both routes address the lineage by SLUG (a run resolves whichever version was live, and the
 * history spans every version). Tenancy, the PHI mask and the reveal audit are the service's:
 * an unknown slug, another tenant's run and another agent's run answer one 404.
 */
@ApiBearerAuth()
@ApiTags('admin-agents')
@ForbidApiKey()
@RequiredSvcScopes('svc:admin:agent:manage')
@Controller('admin/agents')
@CanManage('Agent')
export class AgentRunHistoryController {
  constructor(private readonly history: AgentRunHistoryService) {}

  @Get(':slug/runs')
  @ApiOperation({
    summary: 'List an agent’s runs (newest first, keyset-paginated)',
    description:
      'Every run of the lineage in the caller tenant — `POST /agents/{slug}/runs` and every synchronous invocation — with its version, ' +
      'status, server-measured latency and tokens, the price-book cost estimate, the guardrail outcome and the caller. `kind=test` narrows ' +
      'to the console’s test runs, `kind=real` to every other caller. A row carries NO input or output; read one run for those.',
  })
  @ApiParam({ name: 'slug', type: String })
  @ApiResponse({ status: 200, type: AgentRunHistoryPageResponse })
  @ApiResponse({ status: 400, description: 'A malformed cursor or filter, or no tenant context.' })
  @ApiResponse({ status: 404, description: 'Not one of the caller tenant’s agents — one answer for unknown and foreign.' })
  async list(@Param('slug') slug: string, @Query() query: ListAgentRunsQuery): Promise<AgentRunHistoryPageResponse> {
    return this.history.list(slug, query);
  }

  @Get(':slug/runs/:runId')
  @ApiOperation({
    summary: 'One agent run, with its input and output (masked unless revealed)',
    description:
      'The input and output are PHI: by default every value is replaced by a placeholder that keeps only the structure and string lengths. ' +
      '`reveal=true` returns them unmasked and writes the read to the audit log. `payload` says whether they are present, expired by the ' +
      'result-retention window, or were never recorded.',
  })
  @ApiParam({ name: 'slug', type: String })
  @ApiParam({ name: 'runId', type: String })
  @ApiResponse({ status: 200, type: AgentRunDetailResponse })
  @ApiResponse({ status: 400, description: 'No tenant context.' })
  @ApiResponse({ status: 404, description: 'Another tenant’s run, a run of another agent, or an unknown run — one answer.' })
  async get(@Param('slug') slug: string, @Param('runId') runId: string, @Query() query: GetAgentRunQuery): Promise<AgentRunDetailResponse> {
    return this.history.get(slug, runId, query.reveal === true);
  }
}

import { BadRequestException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ClsService } from 'nestjs-cls';
import {
  AgentRepository,
  ApiKeyRepository,
  ResourceType,
  ServiceAccountRepository,
  SysEventType,
  UserProfileRepository,
  UserRepository,
  WorkflowRunEntity,
  WorkflowRunKind,
  WorkflowRunRepository,
} from '@arcaai/domains';
import { BaseService } from '../../common';
import { buildCursorFindAllProps, clampCursorLimit, decodeCursor, toCursorPage } from '../../common/cursorPagination';
import { IActiveUserContext } from '../../interfaces';
import { readPersistedRunMetrics } from '../run-metrics/persisted-run-metrics';
import { readPersistedRunResult } from '../workflow-run/run-result';
import { readRunStartedBy, type RunPrincipal } from '../workflow-run/run-principal-access';
import { maskRunPayload, readAgentRunGuardrail, readAgentRunInput, readAgentRunSource } from './agent-run-ledger';
import {
  AgentRunCallerResponse,
  AgentRunDetailResponse,
  AgentRunHistoryItemResponse,
  AgentRunHistoryPageResponse,
  AgentRunHistoryStatus,
  ListAgentRunsQuery,
} from './dto';

/** The history page size when the caller names none (the list is a table, not a feed). */
export const AGENT_RUN_HISTORY_DEFAULT_LIMIT = 20;

/**
 * `AgentRunHistoryService` — TASK-1086, the per-agent run history a TENANT admin reads
 * (`GET admin/agents/:slug/runs[/:runId]`). Until now the only run views were the super-admin
 * `/ai-operations/*` trajectory screens.
 *
 * Source: the agent run LEDGER — `WorkflowRun` rows with `kind = AGENT` (`agent-run-ledger.ts`):
 * every `POST /agents/:slug/runs` and, since this ticket, every synchronous invocation. Tenancy is
 * the house 404-over-403: the slug must be one of the CALLER TENANT's agent lineages, and a run
 * must be this tenant's AND this slug's — an unknown slug, another tenant's run and another
 * agent's run all answer the same 404.
 *
 * PHI: a list row carries no input or output. The detail carries both MASKED
 * ({@link maskRunPayload}); `reveal` unmasks them and is written to the audit log
 * (`ResourceViewed`, `forceAuditLog`) — the composed-prompt inspector's posture (TASK-1035).
 */
@Injectable()
export class AgentRunHistoryService extends BaseService {
  constructor(
    private readonly runs: WorkflowRunRepository,
    private readonly agents: AgentRepository,
    protected override readonly eventEmitter: EventEmitter2,
    protected override readonly clsService: ClsService<IActiveUserContext>,
    // Caller names only — a missing repository degrades to an id with no display name.
    @Optional() private readonly users?: UserRepository,
    @Optional() private readonly profiles?: UserProfileRepository,
    @Optional() private readonly apiKeys?: ApiKeyRepository,
    @Optional() private readonly serviceAccounts?: ServiceAccountRepository,
  ) {
    super(eventEmitter, clsService, ResourceType.WorkflowRun);
  }

  async list(slug: string, query: ListAgentRunsQuery): Promise<AgentRunHistoryPageResponse> {
    const tenantId = await this.requireOwnedLineage(slug);
    const cursor = query.cursor ? decodeCursor(query.cursor) : null;
    if (query.cursor && !cursor) throw new BadRequestException('Invalid agent-run cursor');
    const limit = clampCursorLimit(query.limit ?? AGENT_RUN_HISTORY_DEFAULT_LIMIT);

    const where: Record<string, unknown> = { tenantId, kind: WorkflowRunKind.AGENT, agentSlug: slug };
    if (query.status) where.status = query.status;
    if (query.kind) where.isSandbox = query.kind === 'test';

    const rows = await this.runs.findAll(buildCursorFindAllProps(cursor, limit, { where: where as never, sortKey: 'startedAt', direction: 'desc' }));
    const page = toCursorPage(rows, limit, (row) => row.startedAt.toISOString());
    const callers = await this.callerNames(page.data.map((row) => readRunStartedBy(row.metaData)));
    return {
      data: page.data.map((row) => this.itemOf(row, callers)),
      nextCursor: page.nextCursor,
      hasMore: page.hasMore,
      limit: page.limit,
    };
  }

  async get(slug: string, runId: string, reveal: boolean): Promise<AgentRunDetailResponse> {
    const tenantId = await this.requireOwnedLineage(slug);
    const row = await this.runs.findAgentRun(tenantId, runId);
    if (!row || row.tenantId !== tenantId || row.kind !== WorkflowRunKind.AGENT || row.agentSlug !== slug) {
      throw new NotFoundException('Agent run not found');
    }
    const callers = await this.callerNames([readRunStartedBy(row.metaData)]);
    const item = this.itemOf(row, callers);
    const input = readAgentRunInput(row.resultRef);
    const result = readPersistedRunResult(row.resultRef);
    const output = result?.kind === 'inline' ? (result.value ?? null) : null;
    const payload =
      input.kind === 'expired' || result?.kind === 'expired' ? 'expired' : input.kind === 'present' || output !== null ? 'present' : 'absent';
    const rawInput = input.kind === 'present' ? input.value : null;

    if (reveal && payload === 'present') {
      // Audited BEFORE the answer leaves: every unmasked read of a run's PHI is on record.
      this.broadcastSysEvent(SysEventType.ResourceViewed, {
        resourceId: row.id,
        forceAuditLog: true,
        data: { action: 'reveal', agentSlug: slug, runId: row.runId },
      });
    }
    const masked = !reveal;
    return {
      ...item,
      agentVersionId: row.agentVersionId ?? '',
      masked,
      payload,
      input: payload === 'expired' ? null : masked ? maskRunPayload(rawInput) : rawInput,
      output: payload === 'expired' ? null : masked ? maskRunPayload(output) : output,
      guardrail: readAgentRunGuardrail(row.metaData),
    };
  }

  // ---------------------------------------------------------------------------------------------

  /** The caller tenant, after proving `slug` is one of its agent lineages — else the one 404. */
  private async requireOwnedLineage(slug: string): Promise<string> {
    const tenantId = this.tenantId;
    if (!tenantId) throw new BadRequestException('Tenant context required');
    const versions = await this.agents.findAllVersionsBySlug(tenantId, slug);
    if (versions.length === 0) throw new NotFoundException('Agent not found');
    return tenantId;
  }

  private itemOf(row: WorkflowRunEntity, callers: Map<string, string | null>): AgentRunHistoryItemResponse {
    const meta = row.metaData ?? {};
    const { runMetrics } = readPersistedRunMetrics(meta);
    const principal = readRunStartedBy(meta);
    const task = (meta as Record<string, unknown>).agentTask;
    const tokens =
      runMetrics && (runMetrics.inputTokens !== null || runMetrics.outputTokens !== null)
        ? { input: runMetrics.inputTokens, output: runMetrics.outputTokens }
        : null;
    return {
      runId: row.runId,
      at: row.startedAt.toISOString(),
      endedAt: row.endedAt ? row.endedAt.toISOString() : null,
      kind: row.isSandbox ? 'test' : 'real',
      source: readAgentRunSource(meta),
      task: typeof task === 'string' ? task : null,
      versionNumber: row.agentVersionNumber ?? 0,
      status: String(row.status) as AgentRunHistoryStatus,
      errorCode: row.firstErrorCode ?? null,
      latencyMs: runMetrics?.latencyMs ?? row.durationMs ?? null,
      ttftMs: runMetrics?.ttftMs ?? null,
      tokens,
      costEstimate: runMetrics?.costEstimate ?? null,
      provider: runMetrics?.provider ?? null,
      model: runMetrics?.model ?? null,
      guardrailOutcome: readAgentRunGuardrail(meta)?.outcome ?? null,
      caller: principal ? this.callerOf(principal, callers) : null,
    };
  }

  private callerOf(principal: RunPrincipal, names: Map<string, string | null>): AgentRunCallerResponse {
    return { type: principal.type, id: principal.id, displayName: names.get(`${principal.type}:${principal.id}`) ?? null };
  }

  /** Display names for the principals of one page, in at most four batched reads. Never throws. */
  private async callerNames(principals: (RunPrincipal | null)[]): Promise<Map<string, string | null>> {
    const names = new Map<string, string | null>();
    const ids = (type: RunPrincipal['type']) => [...new Set(principals.filter((p): p is RunPrincipal => p?.type === type).map((p) => p.id))];
    const userIds = ids('user');
    const keyIds = ids('apiKey');
    const accountIds = ids('serviceAccount');
    const read = async <T>(
      ids: string[],
      repo: { findAll(props: unknown): Promise<T[]> } | undefined,
      where: (ids: string[]) => unknown,
    ): Promise<T[]> => {
      if (ids.length === 0 || !repo) return [];
      try {
        return ((await repo.findAll({ where: where(ids) })) ?? []) as T[];
      } catch {
        // swallow-ok: a name is decoration; the row still renders with the principal's id.
        return [];
      }
    };
    const [users, profiles, keys, accounts] = await Promise.all([
      read<{ id: string; username?: string | null }>(userIds, this.users as never, (list) => ({ id: { in: list } })),
      read<{ userId: string; firstName?: string | null; lastName?: string | null }>(userIds, this.profiles as never, (list) => ({
        userId: { in: list },
      })),
      read<{ id: string; keyName?: string | null }>(keyIds, this.apiKeys as never, (list) => ({ id: { in: list } })),
      read<{ id: string; displayName?: string | null }>(accountIds, this.serviceAccounts as never, (list) => ({ id: { in: list } })),
    ]);
    for (const user of users) names.set(`user:${user.id}`, user.username ?? null);
    for (const profile of profiles) {
      const full = [profile.firstName, profile.lastName].filter(Boolean).join(' ').trim();
      if (full) names.set(`user:${profile.userId}`, full);
    }
    for (const key of keys) names.set(`apiKey:${key.id}`, key.keyName ?? null);
    for (const account of accounts) names.set(`serviceAccount:${account.id}`, account.displayName ?? null);
    return names;
  }
}

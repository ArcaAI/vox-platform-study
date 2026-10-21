/**
 * TASK-1086 — `AgentRunHistoryService`: the tenant admin's history of ONE agent lineage.
 *
 *  - list: tenant-scoped, `kind = AGENT` rows of this slug only, keyset (startedAt desc, id), filters
 *    `status` and `kind` (test / real = `isSandbox`), NO input or output on a row, caller names;
 *  - get: masked input/output by default; `reveal` unmasks and broadcasts an audited ResourceViewed;
 *  - 404-over-403: an unknown slug, another tenant's run, a run of another slug — one answer.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { SysEventType, WorkflowRunKind } from '@arcaai/domains';
import { AgentRunHistoryService } from '../agent-run-history.service';

const TENANT = '50000000-0000-0000-0000-000000000000';
const OTHER = '51000000-0000-0000-0000-000000000000';

type Row = Record<string, any>;

function row(over: Partial<Row> = {}): Row {
  const runId = over.runId ?? `run-${Math.random().toString(16).slice(2)}`;
  return {
    id: over.id ?? `row-${runId}`,
    tenantId: TENANT,
    kind: WorkflowRunKind.AGENT,
    agentSlug: 'scribe',
    agentVersionId: 'agent-v3',
    agentVersionNumber: 3,
    runId,
    sessionId: `agent-run-${runId}`,
    status: 'COMPLETED',
    isSandbox: false,
    startedAt: new Date('2026-10-21T10:00:00.000Z'),
    endedAt: new Date('2026-10-21T10:00:01.000Z'),
    durationMs: 1000,
    firstErrorCode: null,
    resultRef: { kind: 'inline', value: { text: 'Jane Roe has chest pain.' }, input: { message: 'Summarise Jane Roe.' } },
    metaData: {
      agentTask: 'TEXT_GENERATION',
      runSource: 'invocation',
      startedBy: { type: 'user', id: 'user-1' },
      runMetrics: {
        latencyMs: 812,
        ttftMs: 140,
        inputTokens: 12,
        outputTokens: 4,
        costEstimate: { amount: 0.002, currency: 'USD' },
        provider: 'lm-studio',
        model: 'gemma',
      },
      guardrail: { outcome: 'warned', code: null, notices: [{ noticeId: 'n1' }] },
    },
    ...over,
  };
}

let rows: Row[];
let cls: { get: ReturnType<typeof vi.fn> };
let emitter: { emit: ReturnType<typeof vi.fn> };
const agents = { findAllVersionsBySlug: vi.fn() };
const users = { findAll: vi.fn(async () => [{ id: 'user-1', username: 'drsmith' }]) };
const profiles = { findAll: vi.fn(async () => [{ userId: 'user-1', firstName: 'Ada', lastName: 'Smith' }]) };
const apiKeys = { findAll: vi.fn(async () => [{ id: 'key-1', keyName: 'EMR bridge' }]) };
const serviceAccounts = { findAll: vi.fn(async () => [{ id: 'svc-1', displayName: 'ALaaS' }]) };

/** A repository fake that honours the where/sort/limit the keyset engine builds. */
const runs = {
  findAll: vi.fn(async (props: { where?: Record<string, any>; limit?: number }) => {
    const matches = (candidate: Row, where: Record<string, any> | undefined): boolean => {
      if (!where) return true;
      return Object.entries(where).every(([key, value]) => {
        if (key === 'AND') return (value as Record<string, any>[]).every((clause) => matches(candidate, clause));
        if (key === 'OR') return (value as Record<string, any>[]).some((clause) => matches(candidate, clause));
        if (value && typeof value === 'object' && !(value instanceof Date)) {
          const cell = candidate[key];
          if ('lt' in value) return cell instanceof Date ? cell.getTime() < (value.lt as Date).getTime() : String(cell) < String(value.lt);
          throw new Error(`unsupported condition on ${key}`);
        }
        if (value instanceof Date) return (candidate[key] as Date).getTime() === value.getTime();
        return candidate[key] === value;
      });
    };
    return rows
      .filter((candidate) => matches(candidate, props.where))
      .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime() || String(b.id).localeCompare(String(a.id)))
      .slice(0, props.limit ?? 1000);
  }),
  findAgentRun: vi.fn(
    async (tenantId: string, runId: string) =>
      rows.find((r) => r.tenantId === tenantId && r.runId === runId && r.kind === WorkflowRunKind.AGENT) ?? null,
  ),
};

function service(): AgentRunHistoryService {
  return new AgentRunHistoryService(
    runs as never,
    agents as never,
    emitter as never,
    cls as never,
    users as never,
    profiles as never,
    apiKeys as never,
    serviceAccounts as never,
  );
}

beforeEach(() => {
  rows = [];
  vi.clearAllMocks();
  cls = { get: vi.fn((key: string) => (key === 'tenantId' ? TENANT : key === 'user' ? { id: 'admin-1' } : undefined)) };
  emitter = { emit: vi.fn() };
  agents.findAllVersionsBySlug.mockResolvedValue([{ id: 'agent-v3', slug: 'scribe', tenantId: TENANT }]);
});

describe('list', () => {
  it('answers this slug’s agent runs newest first, with no input or output on a row', async () => {
    rows = [
      row({ runId: 'old', startedAt: new Date('2026-10-20T10:00:00Z') }),
      row({ runId: 'new', startedAt: new Date('2026-10-21T10:00:00Z') }),
      row({ runId: 'other-slug', agentSlug: 'coder' }),
    ];
    const page = await service().list('scribe', {});
    expect(page.data.map((item) => item.runId)).toEqual(['new', 'old']);
    expect(page.data[0]).toMatchObject({
      kind: 'real',
      source: 'invocation',
      task: 'TEXT_GENERATION',
      versionNumber: 3,
      status: 'COMPLETED',
      latencyMs: 812,
      ttftMs: 140,
      tokens: { input: 12, output: 4 },
      costEstimate: { amount: 0.002, currency: 'USD' },
      guardrailOutcome: 'warned',
      caller: { type: 'user', id: 'user-1', displayName: 'Ada Smith' },
    });
    expect(JSON.stringify(page)).not.toContain('Jane Roe');
    const where = runs.findAll.mock.calls[0][0].where as Record<string, unknown>;
    expect(JSON.stringify(where)).toContain(TENANT);
    expect(JSON.stringify(where)).toContain('"kind":"AGENT"');
  });

  it('filters by status and kind (test = sandbox)', async () => {
    rows = [row({ runId: 'a', isSandbox: true }), row({ runId: 'b', status: 'FAILED', firstErrorCode: 'GUARDRAIL_BLOCKED' }), row({ runId: 'c' })];
    expect((await service().list('scribe', { kind: 'test' })).data.map((item) => item.runId)).toEqual(['a']);
    const failed = await service().list('scribe', { status: 'FAILED' });
    expect(failed.data.map((item) => item.runId)).toEqual(['b']);
    expect(failed.data[0].errorCode).toBe('GUARDRAIL_BLOCKED');
    expect((await service().list('scribe', { kind: 'real', status: 'COMPLETED' })).data.map((item) => item.runId)).toEqual(['c']);
  });

  it('pages with an opaque cursor (load more)', async () => {
    rows = [0, 1, 2, 3, 4].map((i) => row({ runId: `r${i}`, id: `id-${i}`, startedAt: new Date(Date.UTC(2026, 9, 21, 10, i)) }));
    const first = await service().list('scribe', { limit: 2 });
    expect(first.data.map((item) => item.runId)).toEqual(['r4', 'r3']);
    expect(first.hasMore).toBe(true);
    const second = await service().list('scribe', { limit: 2, cursor: first.nextCursor as string });
    expect(second.data.map((item) => item.runId)).toEqual(['r2', 'r1']);
  });

  it('rejects a malformed cursor', async () => {
    await expect(service().list('scribe', { cursor: '%%%' })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('names API keys and service accounts; a pre-ledger row reads as a real run with no metrics', async () => {
    rows = [
      row({ runId: 'k', metaData: { startedBy: { type: 'apiKey', id: 'key-1' } }, startedAt: new Date('2026-10-21T10:02:00Z') }),
      row({ runId: 's', metaData: { startedBy: { type: 'serviceAccount', id: 'svc-1' } }, startedAt: new Date('2026-10-21T10:01:00Z') }),
      row({ runId: 'legacy', metaData: {}, resultRef: { kind: 'inline', value: { text: 'x' } }, durationMs: 333 }),
    ];
    const page = await service().list('scribe', {});
    expect(page.data[0].caller).toEqual({ type: 'apiKey', id: 'key-1', displayName: 'EMR bridge' });
    expect(page.data[1].caller).toEqual({ type: 'serviceAccount', id: 'svc-1', displayName: 'ALaaS' });
    expect(page.data[2]).toMatchObject({ source: 'run', caller: null, latencyMs: 333, tokens: null, costEstimate: null, guardrailOutcome: null });
  });

  it('404 for a slug the tenant does not own (one answer for unknown and foreign)', async () => {
    agents.findAllVersionsBySlug.mockResolvedValue([]);
    await expect(service().list('ghost', {})).rejects.toBeInstanceOf(NotFoundException);
  });

  it('requires a tenant context', async () => {
    cls.get.mockImplementation(() => undefined);
    await expect(service().list('scribe', {})).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('get', () => {
  it('masks input and output by default and audits nothing', async () => {
    rows = [row({ runId: 'r1' })];
    const detail = await service().get('scribe', 'r1', false);
    expect(detail).toMatchObject({
      runId: 'r1',
      agentVersionId: 'agent-v3',
      masked: true,
      payload: 'present',
      input: { message: '[redacted · 19 chars]' },
      output: { text: '[redacted · 24 chars]' },
      guardrail: { outcome: 'warned', code: null, notices: [{ noticeId: 'n1' }] },
    });
    expect(JSON.stringify(detail)).not.toContain('Jane Roe');
    expect(emitter.emit).not.toHaveBeenCalled();
  });

  it('reveal=true unmasks and writes an audited ResourceViewed for the run row', async () => {
    rows = [row({ runId: 'r1', id: 'row-1' })];
    const detail = await service().get('scribe', 'r1', true);
    expect(detail).toMatchObject({ masked: false, input: { message: 'Summarise Jane Roe.' }, output: { text: 'Jane Roe has chest pain.' } });
    expect(emitter.emit).toHaveBeenCalledWith(
      SysEventType.ResourceViewed,
      expect.objectContaining({
        resourceType: 'WorkflowRun',
        resourceId: 'row-1',
        forceAuditLog: true,
        data: expect.objectContaining({ action: 'reveal', agentSlug: 'scribe', runId: 'r1' }),
      }),
    );
  });

  it('an expired payload says so and reveals nothing', async () => {
    rows = [row({ runId: 'r1', resultRef: { kind: 'expired', expiredAt: '2026-11-21T00:00:00.000Z' } })];
    expect(await service().get('scribe', 'r1', true)).toMatchObject({ payload: 'expired', input: null, output: null });
  });

  it('404 for another tenant’s run, another slug’s run, and an unknown run — before any audit', async () => {
    rows = [row({ runId: 'foreign', tenantId: OTHER }), row({ runId: 'coder-run', agentSlug: 'coder' })];
    for (const runId of ['foreign', 'coder-run', 'nope']) {
      await expect(service().get('scribe', runId, true)).rejects.toBeInstanceOf(NotFoundException);
    }
    expect(emitter.emit).not.toHaveBeenCalled();
  });
});

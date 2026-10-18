/**
 * TASK-1078 C1 — the activity feed's run summary carries the producing node, the run's outcome and
 * its end time; an item carries its guardrail notices with their acknowledgement; and the feed
 * filters server-side by agent / node / outcome / stop reason (the AI runs that produced the item)
 * and by guardrail outcome (warned / blocked from the item marker, open from the OPEN notices).
 */
import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it, vi } from 'vitest';
import { ConsultationHistoryService } from '../consultation-history.service';
import {
  AdminConsultationActivityQuery as ConsultationActivityQuery,
  ConsultationActivityQuery as BusinessQuery,
} from '../dto/consultation-activity.query';

const TENANT = 'tenant-a';
const CID = 'cons-1';
const at = (minute: number) => new Date(Date.UTC(2026, 9, 5, 9, minute));

const row = (id: string, minute: number, extra: Record<string, unknown> = {}) => ({
  id,
  type: 'RAW_SUMMARY',
  source: 'AI',
  encounterSeq: 1,
  segmentSeq: null,
  speaker: null,
  t0Ms: null,
  t1Ms: null,
  occurredAt: at(minute),
  currentVersionNumber: 1,
  mediaId: null,
  createdBy: null,
  createdAt: at(minute),
  guardrailStatus: 'CLEAN',
  ...extra,
});

const run = (id: string, contextItemId: string, extra: Record<string, unknown> = {}) => ({
  activityRunId: id,
  activityKind: 'NOTE',
  encounterSeq: 1,
  workflowSlug: 'consult-note',
  workflowVersion: 3,
  workflowRunId: `wf-${id}`,
  nodeId: 'finalize',
  agentSlug: 'soap-writer',
  agentVersion: 2,
  modelName: 'gemma-4-e2b',
  provider: 'lm-studio',
  deployment: null,
  promptTemplateId: null,
  promptVersion: null,
  startedAt: at(1),
  endedAt: at(2),
  contextUsed: 100,
  contextWindow: 1000,
  outputCap: null,
  stopReason: 'stop',
  tokensIn: 10,
  tokensOut: 5,
  costMicros: null,
  costBasis: null,
  durationMs: 1200,
  status: 'OK',
  contextItemId,
  outputVersionNumber: 1,
  ...extra,
});

function makeService(
  options: {
    rows?: ReturnType<typeof row>[];
    runs?: ReturnType<typeof run>[];
    notices?: Record<string, unknown>[];
    openNotices?: Record<string, unknown>[];
  } = {},
) {
  const cls = {
    get: vi.fn((key: string) => (key === 'tenantId' ? TENANT : key === 'user' ? { id: 'sadmin', roles: ['SUPER_ADMIN'] } : undefined)),
    set: vi.fn(),
  };
  const rows = options.rows ?? [];
  const reads = {
    pageItems: vi.fn(async () => rows),
    countEditedItems: vi.fn(async () => 0),
    listLifecycleEvents: vi.fn(async () => [
      { id: 'audit-1', createdAt: at(0), data: { action: 'lifecycle', type: 'opened' }, responsibleUserId: null, responsibleServiceAccountId: null },
    ]),
    listVersionMeta: vi.fn(async () => []),
    readContents: vi.fn(async () => new Map()),
  };
  const runs = options.runs ?? [];
  const runReader = {
    findProducerOf: vi.fn(
      async ({ contextItemId }: { contextItemId: string }) => runs.find((candidate) => candidate.contextItemId === contextItemId) ?? null,
    ),
    listForConsultation: vi.fn(async () => runs),
  };
  const notices = {
    count: vi.fn(async () => 0),
    findAll: vi.fn(async () => options.notices ?? []),
    findOpenByConsultation: vi.fn(async () => options.openNotices ?? []),
  };
  const service = new ConsultationHistoryService(
    { findByIdOrNull: vi.fn(async () => ({ id: CID, tenantId: TENANT, status: 'STOPPED', processing: 'IDLE', closedAt: null })) } as never,
    { findByConsultation: vi.fn(async () => []) } as never,
    { findByConsultation: vi.fn(async () => []) } as never,
    {} as never,
    {} as never,
    reads as never,
    { emit: vi.fn() } as never,
    cls as never,
    undefined,
    undefined,
    runReader as never,
    { count: vi.fn(async () => 0) } as never,
    notices as never,
  );
  return { service, reads, runReader, notices };
}

describe('ConsultationHistoryService — TASK-1078 run detail and filters', () => {
  it('the run summary carries the node, the outcome, the raw status and the end time', async () => {
    const { service } = makeService({ rows: [row('note-1', 3)], runs: [run('r-1', 'note-1', { status: 'ERROR' })] });
    const page = await service.getActivity(CID, {}, { admin: true });
    const note = page.items.find((entry) => entry.entryType === 'item');
    expect(note).toMatchObject({ run: { nodeId: 'finalize', outcome: 'failed', status: 'ERROR', endedAt: at(2).toISOString() } });
  });

  it('maps every run status onto an outcome', async () => {
    const statuses = { OK: 'succeeded', DEGRADED: 'degraded', ERROR: 'failed', TIMEOUT: 'failed', SKIPPED: 'skipped' } as const;
    for (const [status, outcome] of Object.entries(statuses)) {
      const { service } = makeService({ rows: [row('note-1', 3)], runs: [run('r-1', 'note-1', { status })] });
      const page = await service.getActivity(CID, {}, { admin: true });
      expect(page.items.find((entry) => entry.entryType === 'item')).toMatchObject({ run: { outcome } });
    }
  });

  it('an item carries its guardrail notices with their acknowledgement', async () => {
    const notice = {
      id: 'n-1',
      type: 'guardrail.warned',
      itemIds: ['note-1'],
      status: 'ACKNOWLEDGED',
      requiresAcknowledgement: true,
      acknowledgedAt: at(4),
      acknowledgedBy: 'dr-1',
      resolution: null,
      resolvedAt: null,
    };
    const { service, notices } = makeService({ rows: [row('note-1', 3), row('note-2', 4)], notices: [notice] });
    const page = await service.getActivity(CID, {}, { admin: true });
    const [first, second] = page.items.filter((entry) => entry.entryType === 'item');
    expect(first).toMatchObject({
      guardrailNotices: [
        {
          noticeId: 'n-1',
          type: 'guardrail.warned',
          status: 'ACKNOWLEDGED',
          requiresAcknowledgement: true,
          acknowledgedAt: at(4).toISOString(),
          acknowledgedBy: 'dr-1',
        },
      ],
    });
    expect(second).not.toHaveProperty('guardrailNotices');
    expect(notices.findAll).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ tenantId: TENANT, consultationId: CID }) }),
    );
  });

  it('agent / node / outcome / stopReason narrow the read to the items those runs produced, with no synthetic entries', async () => {
    const { service, reads } = makeService({
      runs: [
        run('r-1', 'note-1'),
        run('r-2', 'pre-1', { agentSlug: 'pre-writer' }),
        run('r-3', 'note-2', { status: 'ERROR' }),
        run('r-4', 'note-3', { stopReason: 'length' }),
        run('r-5', 'note-4', { nodeId: 'draft' }),
      ],
    });
    const page = await service.getActivity(
      CID,
      { agent: 'soap-writer', node: 'finalize', outcome: 'succeeded', stopReason: 'stop' },
      { admin: true },
    );
    expect(reads.pageItems).toHaveBeenCalledWith(expect.objectContaining({ ids: ['note-1'] }));
    expect(reads.listLifecycleEvents).not.toHaveBeenCalled();
    expect(page.items.some((entry) => entry.entryType === 'lifecycle')).toBe(false);
  });

  it('a run filter that matches nothing reads nothing', async () => {
    const { service, reads } = makeService({ runs: [run('r-1', 'note-1')] });
    const page = await service.getActivity(CID, { agent: 'nobody' }, { admin: true });
    expect(reads.pageItems).not.toHaveBeenCalled();
    expect(page.items).toEqual([]);
  });

  it('guardrail=warned / blocked filter on the item marker; open on the OPEN notices', async () => {
    const warned = makeService();
    await warned.service.getActivity(CID, { guardrail: 'warned' }, { admin: true });
    expect(warned.reads.pageItems).toHaveBeenCalledWith(expect.objectContaining({ guardrailStatuses: ['WARNED'] }));

    const blocked = makeService();
    await blocked.service.getActivity(CID, { guardrail: 'blocked' }, { admin: true });
    expect(blocked.reads.pageItems).toHaveBeenCalledWith(expect.objectContaining({ guardrailStatuses: ['BLOCKED', 'WITHHELD'] }));

    const open = makeService({ openNotices: [{ id: 'n-1', itemIds: ['note-2', 'pre-1'] }] });
    await open.service.getActivity(CID, { guardrail: 'open' }, { admin: true });
    expect(open.notices.findOpenByConsultation).toHaveBeenCalledWith(TENANT, CID);
    expect(open.reads.pageItems).toHaveBeenCalledWith(expect.objectContaining({ ids: ['note-2', 'pre-1'] }));
  });

  it('run and open-guardrail filters intersect', async () => {
    const { service, reads } = makeService({
      runs: [run('r-1', 'note-1'), run('r-2', 'note-2')],
      openNotices: [{ id: 'n-1', itemIds: ['note-2', 'pre-1'] }],
    });
    await service.getActivity(CID, { agent: 'soap-writer', guardrail: 'open' }, { admin: true });
    expect(reads.pageItems).toHaveBeenCalledWith(expect.objectContaining({ ids: ['note-2'] }));
  });
});

describe('ConsultationActivityQuery — TASK-1078 filters', () => {
  const errorsOf = async (plain: Record<string, unknown>) =>
    (await validate(plainToInstance(ConsultationActivityQuery, plain), { whitelist: true, forbidNonWhitelisted: true })).map(
      (error) => error.property,
    );

  it('accepts the run and guardrail filters', async () => {
    expect(await errorsOf({ agent: 'soap-writer', node: 'finalize', outcome: 'failed', stopReason: 'length', guardrail: 'open' })).toEqual([]);
  });

  it('the business-plane query does not admit them', async () => {
    const plain = { agent: 'soap-writer', guardrail: 'open' };
    const errors = await validate(plainToInstance(BusinessQuery, plain), { whitelist: true, forbidNonWhitelisted: true });
    expect(errors.map((error) => error.property)).toEqual(['agent', 'guardrail']);
  });

  it('rejects an unknown outcome or guardrail outcome and an over-long agent', async () => {
    expect(await errorsOf({ outcome: 'cancelledish', guardrail: 'red', agent: 'a'.repeat(201) })).toEqual(
      expect.arrayContaining(['outcome', 'guardrail', 'agent']),
    );
  });
});

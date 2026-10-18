/**
 * TASK-1072 — the gateway's defence for a run's block whose notice id is already stored for
 * something that cannot hold it. The live e2e: a live-summary tick's BLOCKED notice X (no run) was
 * resolved; the final-note run then blocked the same items and its notice hashed to X — `created`
 * was false, no hold was entered, processing stayed SUMMARIZING and the run parked 24 h. Now a
 * run-scoped notice (the run's id, `pausedOnNoticeId` = X) is stored, the hold is entered on it, and
 * the evaluation points at it.
 */
import { describe, expect, it, vi } from 'vitest';
import type { GuardrailEvaluationRecord, GuardrailNotice } from '@arcaai/types';

vi.mock('@arcaai/domains', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...(await import('../../guardrail-notice/__tests__/support/w0-domains')),
}));

import { ConsultationProcessing, ConsultationStatus } from '@arcaai/domains';
import { GuardrailEvaluationIngestService } from '../guardrail-evaluation-ingest.service';
import { GuardrailHoldService, pausedOnNoticeIdOf } from '../../guardrail-notice/guardrail-hold.service';

const TENANT = '50000000-0000-0000-0000-000000000000';
const CONSULTATION = '01927f6e-0000-7000-8000-000000000001';

function blockNotice(overrides: Partial<GuardrailNotice> = {}): GuardrailNotice {
  return {
    schemaVersion: 1,
    noticeId: '01927f6e-9999-7000-8000-0000000000bb',
    type: 'guardrail.blocked',
    direction: 'outbound',
    action: 'block',
    checks: [{ checkId: 'pii_leak', category: 'encounter_id', severity: 'high' }],
    consultationId: CONSULTATION,
    runId: 'run-1',
    nodeId: 'n_note',
    itemIds: [],
    messageKey: 'guardrail.blocked.outbound',
    defaultMessage: 'A safety check withheld this output.',
    requiresAcknowledgement: true,
    resumable: true,
    policyVersion: 'pv-1',
    occurredAt: '2026-10-07T09:15:00.000Z',
    ...overrides,
  };
}

function blockRecord(overrides: Partial<GuardrailEvaluationRecord> = {}): GuardrailEvaluationRecord {
  const notice = blockNotice({ runId: overrides.runId ?? 'run-1' });
  return {
    evaluationId: '01927f6e-8b1a-7c3e-9d2f-1a2b3c4d5e61',
    tenantId: TENANT,
    requestId: 'req-1',
    consultationId: CONSULTATION,
    runId: 'run-1',
    nodeId: 'n_note',
    caller: 'text.generate',
    direction: 'outbound',
    decision: 'block',
    checks: [
      {
        checkId: 'pii_leak',
        verdict: 'flag',
        category: 'encounter_id',
        actionTaken: 'block',
        model: 'gliner2',
        latencyMs: 12,
        regionKeys: ['response'],
        items: [],
      },
    ],
    policyVersion: 'pv-1',
    noticeIds: [notice.noticeId],
    notices: [notice],
    occurredAt: '2026-10-07T09:15:00.000Z',
    ...overrides,
  } as GuardrailEvaluationRecord;
}

function marker(workflowRunId: string, runStatus?: string) {
  return {
    governingEngine: {
      engine: 'tenant-workflow',
      workflowRunId,
      workflowDefinitionSlug: 'scribe',
      decidedAt: '2026-10-07T09:00:00.000Z',
      ...(runStatus ? { runStatus } : {}),
    },
  };
}

function makeHarness(metadata: unknown, seed: Array<Record<string, unknown>> = []) {
  const evaluations = {
    findAll: vi.fn(async () => []),
    createManyIdempotent: vi.fn(async (entities: unknown[]) => ({ inserted: entities.length, duplicates: 0 })),
  };
  const rows = new Map<string, Record<string, unknown>>(seed.map((row) => [String(row.id), row]));
  const notices = {
    upsertByDedupeKey: vi.fn(async (entity: { id: string }) => {
      const existing = rows.get(entity.id);
      if (existing) return { notice: existing, created: false };
      rows.set(entity.id, entity as never);
      return { notice: entity, created: true };
    }),
  };
  const contextItems = { findAll: vi.fn(async () => []), setGuardrailStatusMany: vi.fn(async () => 0) };
  const consultations = {
    findByIdOrNull: vi.fn(async () => ({
      id: CONSULTATION,
      tenantId: TENANT,
      status: ConsultationStatus.STOPPED,
      processing: ConsultationProcessing.IDLE,
      processingReason: null,
      closedReason: null,
      currentEncounterSeq: 1,
      version: 4,
      metadata,
    })),
    setProcessing: vi.fn(async () => true),
  };
  const unitOfWork = { runInTransaction: vi.fn(async (work: (tx: unknown) => Promise<unknown>) => work('tx')) };
  const events = { publish: vi.fn(async () => ({})) };
  const eventEmitter = { emit: vi.fn() };
  const cls = { get: vi.fn((key: string) => (key === 'tenantId' ? TENANT : undefined)), set: vi.fn(), run: vi.fn((fn: () => unknown) => fn()) };
  const holds = new GuardrailHoldService(consultations as never, notices as never, eventEmitter as never, cls as never, undefined, events as never, undefined);
  const service = new GuardrailEvaluationIngestService(
    evaluations as never,
    notices as never,
    contextItems as never,
    eventEmitter as never,
    cls as never,
    unitOfWork as never,
    holds,
    undefined,
  );
  return { service, consultations, evaluations, notices, events, rows };
}

describe('GuardrailEvaluationIngestService.ingest — a run block over a notice that cannot hold it (TASK-1072)', () => {
  const X = '01927f6e-9999-7000-8000-0000000000bb';
  const resolvedLive = { id: X, tenantId: TENANT, status: 'RESOLVED', runId: null, resolvedAt: new Date('2026-10-07T09:10:00.000Z') };

  it('stores a run-scoped notice, holds on it, and points the evaluation at it', async () => {
    const h = makeHarness(marker('run-1'), [resolvedLive]);
    await h.service.ingest(TENANT, { evaluations: [blockRecord()] });

    const created = [...h.rows.values()].find((row) => row.id !== X)!;
    expect(created).toBeDefined();
    expect(created.runId).toBe('run-1');
    expect(pausedOnNoticeIdOf(created as never)).toBe(X);
    expect(h.consultations.setProcessing).toHaveBeenCalledWith(CONSULTATION, ConsultationProcessing.AWAITING_REVIEW, { reason: 'GUARDRAIL_HOLD' }, 'tx');
    const [[entities]] = h.evaluations.createManyIdempotent.mock.calls as unknown as [[Array<{ noticeIds: string[] }>]];
    expect(entities[0].noticeIds).toEqual([created.id]);
  });

  it('a live-summary block (no run) over the same resolved notice still holds nothing (unchanged)', async () => {
    const h = makeHarness(null, [resolvedLive]);
    const record = blockRecord();
    const notice = { ...record.notices![0], runId: undefined, nodeId: undefined };
    await h.service.ingest(TENANT, { evaluations: [{ ...record, runId: undefined, nodeId: undefined, notices: [notice] }] });
    expect(h.rows.size).toBe(1);
    expect(h.consultations.setProcessing).not.toHaveBeenCalled();
  });
});

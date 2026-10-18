/**
 * TASK-1075 — a draft delivery the idempotency cache replays still settles the consultation.
 *
 * Round 4 (consultation 01a14e1a-…): a regenerate superseded the governing run; the new run wrote a
 * note byte-identical to v1, and its persist carried the same content-derived key
 * (`draft:{consultationId}:{sha256(content)}`). `withHarnessIdempotency` replayed v1's cached 201
 * without running the write, so nothing moved processing off SUMMARIZING (set by the regenerate),
 * no lifecycle change fired, and the watched regenerate job stayed RUNNING at 10 % forever.
 *
 * Contract: a replayed (or unchanged) final delivery leaves the note row alone but still settles —
 * a consultation waiting on SUMMARIZING moves to IDLE + NOTE_READY (AWAITING_REVIEW on coverage gaps)
 * and the delivery's job completes. A replay on an already-settled consultation (a plain activity
 * retry) changes nothing.
 */
import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@arcaai/domains', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...(await import('../../../guardrail-notice/__tests__/support/w0-domains')),
}));

import { ConsultationEntity, ConsultationProcessing, ConsultationStatus, ContextItemType, ResourceStatusType } from '@arcaai/domains';
import { HarnessInternalService } from '../harness-internal.service';
import { HARNESS_DRAFT_PHASE } from '../dto';
import { NOTE_READY_REASON } from '../../lifecycle/legacy-status-projection';
import fixture from '../../../../../../../tests/contracts/note-plan.fixture.json';

const TENANT = '50000000-0000-0000-0000-000000001075';
const CID = '0199a000-0000-7000-8000-000000001075';

const createMockCls = () => {
  const store = new Map<string, unknown>();
  return {
    run: vi.fn((...args: unknown[]) => ((args.length === 1 ? args[0] : args[1]) as () => unknown)()),
    set: vi.fn((key: string, value: unknown) => store.set(key, value)),
    get: vi.fn((key?: string) => (key === undefined ? Object.fromEntries(store) : store.get(key))),
  };
};

function consultation(processing: ConsultationProcessing, processingReason: string | null = null): ConsultationEntity {
  return new ConsultationEntity({
    id: CID,
    tenantId: TENANT,
    patientId: 'patient-1',
    doctorId: 'doctor-1',
    appointmentDate: new Date('2026-10-18'),
    metadata: {},
    degradedReasons: [],
    status: ConsultationStatus.STOPPED,
    processing,
    processingReason,
    resourceStatus: ResourceStatusType.ENABLED,
    createdAt: new Date('2026-10-18'),
    updatedAt: new Date('2026-10-18'),
    createdBy: 'user-1',
    version: 3,
  } as never);
}

function build(row: ConsultationEntity) {
  const cached = new Map<string, string>();
  const redisCache = {
    get: vi.fn(async (key: string) => cached.get(key) ?? null),
    setex: vi.fn(async (key: string, _ttl: number, value: string) => {
      cached.set(key, value);
    }),
  };
  const contextItemRepository = {
    findTranscripts: vi.fn().mockResolvedValue([]),
    findByType: vi.fn(async (_cid: string, _type: ContextItemType) => []),
    findLatestPreSummaryWithDecryptedContent: vi.fn(async () => ({ entity: null, plaintext: null })),
    findById: vi.fn(async (id: string) => ({ id, content: 'note' })),
    create: vi.fn(async (entity: Record<string, unknown>) => ({ ...entity, id: 'ctx-v1' })),
    update: vi.fn(),
    updateWithVersion: vi.fn(async (id: string, entity: Record<string, unknown>) => ({ ...entity, id })),
    encryptContentIntoEntity: vi.fn(),
    setGuardrailStatus: vi.fn(),
  };
  const consultationRepository = {
    findById: vi.fn(async () => row),
    updateWithVersion: vi.fn(async (_id: string, entity: unknown) => entity),
  };
  const summaryMetaRepository = {
    findByContextItem: vi.fn(async () => null),
    updateWithVersion: vi.fn(async () => ({ id: 'sm-1' })),
    encryptFieldsIntoEntity: vi.fn(),
    create: vi.fn(async () => ({ id: 'sm-new' })),
  };
  const harnessAudit = { append: vi.fn().mockResolvedValue({ id: 'audit-1' }) };
  const jobService = {
    getJobStatus: vi.fn(async () => ({ status: 'RUNNING' })),
    notifyProgress: vi.fn().mockResolvedValue(undefined),
    notifyComplete: vi.fn().mockResolvedValue(undefined),
    notifyFailed: vi.fn().mockResolvedValue(undefined),
  };
  const lifecycleGate = { assertContentWritable: vi.fn(), setProcessing: vi.fn().mockResolvedValue(undefined) };
  const positional: unknown[] = new Array(31).fill(undefined);
  positional[0] = contextItemRepository;
  positional[1] = consultationRepository;
  positional[2] = { findByConsultation: vi.fn().mockResolvedValue([]), findByContextItem: vi.fn().mockResolvedValue([]) };
  positional[3] = summaryMetaRepository;
  positional[4] = { assemble: vi.fn() };
  positional[5] = { findById: vi.fn() };
  positional[6] = harnessAudit;
  positional[7] = createMockCls();
  positional[8] = jobService;
  positional[14] = redisCache;
  positional[24] = { emit: vi.fn() };
  positional[28] = lifecycleGate;
  positional[30] = { findAll: vi.fn(async () => []) };
  const service = new (HarnessInternalService as unknown as new (...args: unknown[]) => HarnessInternalService)(...positional);
  return { service, lifecycleGate, jobService, contextItemRepository, harnessAudit };
}

const KEY = `draft:${CID}:same-content-digest`;
const draft = (extra: Record<string, unknown> = {}) =>
  ({ tenantId: TENANT, userId: 'harness', content: '## Subjective\nCough.', modelName: 'm', modelVersion: 'v', ...extra }) as never;

describe('persistDraft — a replayed delivery still settles the consultation (TASK-1075)', () => {
  it('a regenerate whose note is unchanged: replayed, no second note write, but SUMMARIZING → IDLE + NOTE_READY and its job completes', async () => {
    const row = consultation(ConsultationProcessing.IDLE);
    const { service, lifecycleGate, jobService, contextItemRepository, harnessAudit } = build(row);

    // v1 — the first run's delivery.
    const first = await service.persistDraft(CID, draft({ jobId: 'job-v1' }), KEY);
    expect(contextItemRepository.create).toHaveBeenCalledTimes(1);
    const auditsAfterFirst = harnessAudit.append.mock.calls.length;

    // The regenerate marked the consultation SUMMARIZING and superseded the run; the new run wrote
    // the SAME note, so its delivery carries the SAME key and is answered from the cache.
    row.processing = ConsultationProcessing.SUMMARIZING;
    lifecycleGate.setProcessing.mockClear();
    jobService.notifyComplete.mockClear();

    const replay = await service.persistDraft(CID, draft({ jobId: 'job-regenerate' }), KEY);

    expect(replay).toEqual(first);
    expect(contextItemRepository.create).toHaveBeenCalledTimes(1);
    expect(contextItemRepository.updateWithVersion).not.toHaveBeenCalled();
    expect(harnessAudit.append.mock.calls.length).toBe(auditsAfterFirst);
    expect(lifecycleGate.setProcessing).toHaveBeenCalledWith(CID, ConsultationProcessing.IDLE, NOTE_READY_REASON);
    expect(jobService.notifyComplete).toHaveBeenCalledWith('job-regenerate', expect.objectContaining({ contextItemId: 'ctx-v1' }));
  });

  it('a replay with coverage gaps settles to AWAITING_REVIEW with the gap count', async () => {
    const row = consultation(ConsultationProcessing.IDLE);
    const { service, lifecycleGate } = build(row);
    const coverage = structuredClone(fixture.coverageResults.find((entry) => entry.name === 'gaps_after_repair')!.result);
    await service.persistDraft(CID, draft({ coverage }), KEY);
    row.processing = ConsultationProcessing.SUMMARIZING;
    lifecycleGate.setProcessing.mockClear();

    await service.persistDraft(CID, draft({ coverage }), KEY);

    const calls = lifecycleGate.setProcessing.mock.calls;
    expect(calls).toHaveLength(1);
    expect(calls[0]?.[1]).toBe(ConsultationProcessing.AWAITING_REVIEW);
    expect(String(calls[0]?.[2])).toMatch(/^NOTE_COVERAGE_GAPS:/);
  });

  it('a plain retry on an already-settled consultation changes nothing', async () => {
    const row = consultation(ConsultationProcessing.IDLE);
    const { service, lifecycleGate } = build(row);
    await service.persistDraft(CID, draft(), KEY);
    row.processingReason = NOTE_READY_REASON;
    lifecycleGate.setProcessing.mockClear();

    await service.persistDraft(CID, draft(), KEY);

    expect(lifecycleGate.setProcessing).not.toHaveBeenCalled();
  });

  it('an EARLY delivery replayed never settles (its assurance is still pending)', async () => {
    const row = consultation(ConsultationProcessing.SUMMARIZING);
    const { service, lifecycleGate } = build(row);
    await service.persistDraft(CID, draft({ phase: HARNESS_DRAFT_PHASE.EARLY }), KEY);
    lifecycleGate.setProcessing.mockClear();

    await service.persistDraft(CID, draft({ phase: HARNESS_DRAFT_PHASE.EARLY }), KEY);

    expect(lifecycleGate.setProcessing).not.toHaveBeenCalled();
  });
});

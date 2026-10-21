/**
 * TASK-1092 N3 (round 17) — a note written while its encounter's STT session has not delivered its
 * final transcript must not claim coverage "complete". Round 17: encounter 1's stop returned
 * `pending` (ASR starved), the governing run finalised the note a minute later with coverage
 * `complete`, and the session final landed afterwards.
 *
 * The note's coverage drops to `unchecked`, and the encounter is marked "note written before its
 * final" (Redis `noteBeforeFinalKey`) so the late final re-finalises it; a note written once the
 * final is in clears the mark.
 */
import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import { ConsultationEntity, ConsultationProcessing, ConsultationStatus, ContextItemType, ResourceStatusType } from '@arcaai/domains';

import { HarnessInternalService } from '../harness-internal.service';
import fixture from '../../../../../../../tests/contracts/note-plan.fixture.json';
import { sttFinalRedisKey } from '../../transcript-record/transcript-record.keys';
import { noteBeforeFinalKey } from '../../workflow-dispatch/encounter-refinalize';

const TENANT = '50000000-0000-0000-0000-000000000045';
const CID = '0199a000-0000-7000-8000-0000000000c1';

const coverage = (name: string) => structuredClone(fixture.coverageResults.find((entry) => entry.name === name)!.result) as Record<string, unknown>;

const createMockCls = () => {
  const store = new Map<string, unknown>();
  return {
    run: vi.fn((...args: unknown[]) => ((args.length === 1 ? args[0] : args[1]) as () => unknown)()),
    set: vi.fn((key: string, value: unknown) => store.set(key, value)),
    get: vi.fn((key?: string) => (key === undefined ? Object.fromEntries(store) : store.get(key))),
  };
};

function consultation(overrides: Record<string, unknown> = {}): ConsultationEntity {
  return new ConsultationEntity({
    id: CID,
    tenantId: TENANT,
    patientId: 'patient-1',
    doctorId: 'doctor-1',
    appointmentDate: new Date('2026-10-05'),
    metadata: null,
    degradedReasons: [],
    status: ConsultationStatus.STOPPED,
    processing: ConsultationProcessing.SUMMARIZING,
    resourceStatus: ResourceStatusType.ENABLED,
    createdAt: new Date('2026-10-05'),
    updatedAt: new Date('2026-10-05'),
    createdBy: 'user-1',
    resourceStatusUpdatedAt: null,
    resourceStatusUpdatedBy: null,
    version: 7,
    ...overrides,
  } as never);
}

function build(
  options: {
    consultation?: ConsultationEntity;
    ownDrafts?: Array<Record<string, unknown>>;
    existingMeta?: Record<string, unknown> | null;
    jobs?: Array<Record<string, unknown>>;
    finals?: string[];
  } = {},
) {
  const row = options.consultation ?? consultation();
  const contextItemRepository = {
    findTranscripts: vi.fn().mockResolvedValue([]),
    findByType: vi.fn(async (_cid: string, type: ContextItemType) => (type === ContextItemType.RAW_SUMMARY ? (options.ownDrafts ?? []) : [])),
    findLatestPreSummaryWithDecryptedContent: vi.fn(async () => ({ entity: null, plaintext: null })),
    findById: vi.fn(async (id: string) => ({ id, content: 'note' })),
    create: vi.fn(async (entity: Record<string, unknown>) => ({ ...entity, id: 'ctx-new' })),
    update: vi.fn(),
    updateWithVersion: vi.fn(async (id: string, entity: Record<string, unknown>) => ({ ...entity, id })),
    encryptContentIntoEntity: vi.fn(),
  };
  const summaryMetaRepository = {
    findByContextItem: vi.fn(async () => options.existingMeta ?? null),
    updateWithVersion: vi.fn(async () => ({ id: 'sm-1' })),
    encryptFieldsIntoEntity: vi.fn(),
    create: vi.fn(async () => ({ id: 'sm-new' })),
  };
  const lifecycleGate = {
    assertContentWritable: vi.fn(),
    setProcessing: vi.fn().mockResolvedValue(undefined),
  };
  const redis = new Map<string, string>((options.finals ?? []).map((sid) => [sttFinalRedisKey(CID, sid), '1']));
  const redisCache = {
    get: vi.fn(async (k: string) => redis.get(k) ?? null),
    exists: vi.fn(async (k: string) => (redis.has(k) ? 1 : 0)),
    setex: vi.fn(async (k: string, _ttl: number, v: string) => void redis.set(k, v)),
    del: vi.fn(async (k: string) => void redis.delete(k)),
    eval: vi.fn(async () => 'OK'),
  };
  const transcriptionJobRepository = { findAll: vi.fn(async () => options.jobs ?? []) };
  const progressService = { reportProgress: vi.fn().mockResolvedValue({ ok: true }) };
  const secretsService = { encrypt: vi.fn(), decrypt: vi.fn() };
  const positional: unknown[] = [
    contextItemRepository,
    { findById: vi.fn(async () => row) },
    { findByConsultation: vi.fn().mockResolvedValue([]), findByContextItem: vi.fn().mockResolvedValue([]) },
    summaryMetaRepository,
    { assemble: vi.fn() },
    { findById: vi.fn() },
    { append: vi.fn().mockResolvedValue({ id: 'audit-1' }) },
    createMockCls(),
    undefined, // jobService
    undefined, // highlightRepository
    undefined, // assuranceService
    undefined, // configResolver
    undefined, // contextItemVersionRepository
    secretsService, // 14
    redisCache, // redisCache
    undefined, // transcriptSegmentRepository
    undefined, // harnessPolicyService
    undefined, // mcpServerRepository
    undefined, // usageLedgerService
    undefined, // notificationService
    undefined, // providerConnectionService
    undefined, // visitTypes
    undefined, // aiModelRepository
    progressService, // 24
    { emit: vi.fn() }, // 25 eventEmitter
    undefined, // routingPolicies
    undefined, // effectiveSettings
    undefined, // dnaReportRepository
    lifecycleGate, // 29
    undefined, // noteComposer
    undefined, // guardrailNotices
    transcriptionJobRepository, // TASK-1092 N3
  ];
  const service = new (HarnessInternalService as unknown as new (...args: unknown[]) => HarnessInternalService)(...positional);
  return { service, row, contextItemRepository, summaryMetaRepository, lifecycleGate, progressService, redis, transcriptionJobRepository };
}

const draft = (extra: Record<string, unknown> = {}) =>
  ({ tenantId: TENANT, userId: 'harness', content: '## Subjective\nChest pain.', modelName: 'm', modelVersion: 'v', ...extra }) as never;
const createdMeta = (repo: ReturnType<typeof build>['summaryMetaRepository']) => repo.create.mock.calls[0]![0] as Record<string, unknown>;
const openSession = (sid: string, encounterSeq?: number) => ({
  id: `job-${sid}`,
  streamSessionId: sid,
  completedAt: null,
  metaData: encounterSeq === undefined ? {} : { encounterSeq },
});

describe('TASK-1092 N3 — a note written before its session final never claims coverage complete', () => {
  it('the stop is still finalizing the transcript: complete → unchecked, and the encounter is marked', async () => {
    const { service, summaryMetaRepository, redis } = build({
      consultation: consultation({ processing: ConsultationProcessing.FINALIZING_TRANSCRIPT, currentEncounterSeq: 1 }),
    });

    await service.persistDraft(CID, draft({ coverage: coverage('complete') }));

    expect(createdMeta(summaryMetaRepository).coverageStatus).toBe('unchecked');
    expect(redis.has(noteBeforeFinalKey(CID, 1))).toBe(true);
  });

  it("the encounter's bound session has not delivered its final: complete → unchecked", async () => {
    const { service, summaryMetaRepository, redis } = build({
      consultation: consultation({ processing: ConsultationProcessing.SUMMARIZING, currentEncounterSeq: 1 }),
      jobs: [openSession('stt-e1', 1)],
    });

    await service.persistDraft(CID, draft({ coverage: coverage('complete') }));

    expect(createdMeta(summaryMetaRepository).coverageStatus).toBe('unchecked');
    expect(redis.has(noteBeforeFinalKey(CID, 1))).toBe(true);
  });

  it('the final is in: coverage stays complete and an earlier mark is cleared', async () => {
    const { service, summaryMetaRepository, redis } = build({
      consultation: consultation({ processing: ConsultationProcessing.SUMMARIZING, currentEncounterSeq: 1 }),
      jobs: [openSession('stt-e1', 1)],
      finals: ['stt-e1'],
    });
    redis.set(noteBeforeFinalKey(CID, 1), '1');

    await service.persistDraft(CID, draft({ coverage: coverage('complete') }));

    expect(createdMeta(summaryMetaRepository).coverageStatus).toBe('complete');
    expect(redis.has(noteBeforeFinalKey(CID, 1))).toBe(false);
  });

  it("another encounter's open session does not hold this encounter's note", async () => {
    const { service, summaryMetaRepository } = build({
      consultation: consultation({ processing: ConsultationProcessing.SUMMARIZING, currentEncounterSeq: 2 }),
      jobs: [openSession('stt-e1', 1)],
    });

    await service.persistDraft(CID, draft({ coverage: coverage('complete') }));

    expect(createdMeta(summaryMetaRepository).coverageStatus).toBe('complete');
  });

  it('gaps stay gaps (the review hold is unchanged)', async () => {
    const { service, summaryMetaRepository, lifecycleGate } = build({
      consultation: consultation({ processing: ConsultationProcessing.SUMMARIZING, currentEncounterSeq: 1 }),
      jobs: [openSession('stt-e1', 1)],
    });

    await service.persistDraft(CID, draft({ coverage: coverage('gaps_after_repair') }));

    expect(createdMeta(summaryMetaRepository).coverageStatus).toBe('gaps');
    expect(lifecycleGate.setProcessing).toHaveBeenCalledWith(CID, ConsultationProcessing.AWAITING_REVIEW, 'NOTE_COVERAGE_GAPS:1');
  });
});

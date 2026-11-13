/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * TASK-1181 AC-6 — the clinician SAVE of a RAW_SUMMARY / MODIFIED_SUMMARY (`updateSummary`, the edit
 * path) rewrites the note's body, so it restamps `contentCharCount` / `contentWordCount` with the body
 * it stores. Before, the edit left the counters of the AI draft behind (or none), so the
 * ciphertext-size audit read a confident number for text that was no longer there.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { SummaryService } from '../summary.service';
import { ConsultationEntity } from '@arcaai/domains';

vi.mock('@arcaai/domains', async () => {
  const actual = await vi.importActual('@arcaai/domains');
  return {
    ...actual,
    ContextItemVersionFactory: {
      CreateFromContextItem: vi.fn((contextItem, versionNumber, changeReason, changedBy, changeSource, changeSummary) => ({
        id: 'ver-1',
        contextItemId: contextItem.id,
        versionNumber,
        content: contextItem.content,
        changeReason,
        changedBy,
        changeSource: changeSource ?? 'manual',
        changeSummary: changeSummary ?? null,
        contentDiff: null,
        fieldChanges: null,
        tenantId: contextItem.tenantId,
        createdAt: new Date('2026-06-15T00:00:00.000Z'),
      })),
    },
  };
});

const cls = () => ({
  get: vi.fn((key: string) => {
    if (key === 'tenantId') return 'tenant-1';
    if (key === 'user') return { id: 'doctor-1' };
    return null;
  }),
  set: vi.fn(),
});

const makeMocks = () => ({
  contextItemRepository: {
    findById: vi.fn(),
    findTranscripts: vi.fn().mockResolvedValue([{ content: 'transcript' }]),
    findLatestPreSummary: vi.fn().mockResolvedValue(null),
    findLatestPreSummaryWithDecryptedContent: vi.fn().mockResolvedValue({ entity: null, plaintext: null }),
    create: vi.fn(async (e: unknown) => e),
    update: vi.fn(async (_id: string, e: unknown) => e),
    // `updateSummary`/`approveSummary` now write through the
    // OCC-aware Compare-And-Set variant.
    updateWithVersion: vi.fn(async (_id: string, e: unknown, _expectedVersion?: number, _tx?: unknown) => e),
  },
  consultationRepository: {
    // approveSummary calls the real ConsultationEntity.transitionTo.
    findById: vi.fn().mockResolvedValue(
      new ConsultationEntity({
        id: 'c-1',
        tenantId: 'tenant-1',
        patientId: 'patient-1',
        departmentId: null,
        doctorId: 'doctor-1',
        parentConsultationId: null,
        appointmentDate: new Date('2026-01-01'),
        metadata: null,
        degradedReasons: [],
        createdAt: new Date('2026-01-01'),
        updatedAt: new Date('2026-01-01'),
        createdBy: 'user-1',
        status: 'STOPPED',
        version: 1,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any),
    ),
    update: vi.fn(async (_id: string, e: unknown) => e),
    // `approveSummary` now CASes the Consultation row too.
    updateWithVersion: vi.fn(async (_id: string, e: unknown, _expectedVersion?: number, _tx?: unknown) => e),
  },
  summaryMetaRepository: { create: vi.fn().mockResolvedValue({ id: 'meta-1' }), findByContextItem: vi.fn().mockResolvedValue(null) },
  namedEntityRepository: { create: vi.fn() },
  httpService: { axiosRef: { post: vi.fn().mockResolvedValue({ data: { summary: 'AI DRAFT BODY', modelName: 'm' } }) } },
  configService: { get: vi.fn(() => undefined) },
  eventEmitter: { emit: vi.fn() },
  contextItemVersionRepository: {
    create: vi.fn(async (e: unknown) => e),
    getVersionsByChangeReason: vi.fn().mockResolvedValue([]),
  },
  promptAssembly: {
    assemble: vi.fn().mockResolvedValue({ userPrompt: 'p', systemPrompt: '', hyperparameters: {}, responseFormat: null, resolvedFrom: 'default' }),
  },
  harnessAudit: { append: vi.fn().mockResolvedValue({ id: 'a-1' }) },
  harnessPolicy: { resolveTextSelection: vi.fn().mockResolvedValue({ provider: 'lm-studio', model: 'medgemma' }) },
});

const build = (m: ReturnType<typeof makeMocks>) => {
  const service = new SummaryService(
    m.contextItemRepository as any,
    m.consultationRepository as any,
    m.summaryMetaRepository as any,
    m.namedEntityRepository as any,
    m.httpService as any,
    m.configService as any,
    m.eventEmitter as any,
    cls() as any,
    m.contextItemVersionRepository as any,
    m.promptAssembly as any,
    undefined, // secretsService
    undefined, // userProfileRepository
    m.harnessAudit as any, // harnessAuditService
    undefined, // harnessGatewayService
    m.harnessPolicy as any, // harnessPolicyService
  );
  return service;
};

const EDITED = 'Assessment: stable angina. Plan: ECG and troponin.';

describe('TASK-1181 AC-6 — updateSummary restamps the content counters', () => {
  let m: ReturnType<typeof makeMocks>;
  let service: SummaryService;
  const item = (type: string) => ({
    id: 'ctx-1',
    tenantId: 'tenant-1',
    consultationId: 'c-1',
    type,
    content: 'AI DRAFT BODY',
    contentCharCount: 13,
    contentWordCount: 3,
    isSummary: true,
    isFinalSummary: true,
    currentVersionNumber: 1,
    updatedBy: null as string | null,
    createdAt: new Date('2026-06-15T00:00:00.000Z'),
    updatedAt: new Date('2026-06-15T00:00:00.000Z'),
    toObject: vi.fn().mockReturnValue({}),
    changes: {},
  });
  const stored = () =>
    m.contextItemRepository.updateWithVersion.mock.calls[0]![1] as { content: string; contentCharCount?: number; contentWordCount?: number };

  beforeEach(() => {
    vi.clearAllMocks();
    m = makeMocks();
    service = build(m);
  });

  it.each(['RAW_SUMMARY', 'MODIFIED_SUMMARY'])('%s: the counters describe the stored body', async (type) => {
    m.contextItemRepository.findById.mockResolvedValue(item(type));
    await service.updateSummary('ctx-1', { content: EDITED } as any);

    const row = stored();
    expect(row.content).toBe(EDITED);
    expect(row.contentCharCount).toBe([...EDITED].length);
    expect(row.contentWordCount).toBe(EDITED.split(/\s+/).filter(Boolean).length);
  });

  it('a metadata-only save (no content) leaves the counters alone', async () => {
    m.contextItemRepository.findById.mockResolvedValue(item('RAW_SUMMARY'));
    await service.updateSummary('ctx-1', { changeReason: 'retitle' } as any);

    expect(stored().contentCharCount).toBe(13);
    expect(stored().contentWordCount).toBe(3);
  });
});

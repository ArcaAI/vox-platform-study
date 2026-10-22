/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * TASK-1092 lane DT — the clinician SAVE (`updateSummary`) stores the case note in the consultation's
 * Document template, like every other note write: the template's sections, order and exact headings,
 * text under a non-template heading moved, never dropped. A pre-summary edit is never conformed.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { SummaryService } from '../summary.service';
import { ConsultationEntity } from '@arcaai/domains';
import { ExpectedNoteTemplateService } from '../../note-composition/expected-note-template.service';
import { splitHeadedNote } from '../final-note-sections';
import { BREN_REVISIT } from './fixtures/task1092-dt/bren-templates';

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

const REVISIT_TEMPLATE = {
  slug: 'arcaai-bren-soap-revisit',
  templateId: 't',
  visitType: 'revisit',
  workflowDefinitionSlug: 'w',
  sections: BREN_REVISIT,
};
const EDITED = ['## Plan of Care - Current', 'Increase metformin to 1000 mg twice daily.', '', '## Assessment', 'HbA1c 9.2%, not controlled.'].join(
  '\n',
);

describe('TASK-1092 DT — the clinician save stores the note in its Document template', () => {
  let m: ReturnType<typeof makeMocks>;
  let service: SummaryService;
  const expected = { forConsultation: vi.fn() };
  const item = (extra: Record<string, unknown> = {}) => ({
    id: 'ctx-1',
    tenantId: 'tenant-1',
    consultationId: 'c-1',
    type: 'MODIFIED_SUMMARY',
    content: 'AI DRAFT BODY',
    isSummary: true,
    isFinalSummary: true,
    currentVersionNumber: 1,
    updatedBy: null as string | null,
    createdAt: new Date('2026-06-15T00:00:00.000Z'),
    updatedAt: new Date('2026-06-15T00:00:00.000Z'),
    toObject: vi.fn().mockReturnValue({}),
    changes: {},
    ...extra,
  });
  const stored = () => (m.contextItemRepository.updateWithVersion.mock.calls[0]![1] as { content: string }).content;

  beforeEach(() => {
    vi.clearAllMocks();
    m = makeMocks();
    service = build(m);
    expected.forConsultation.mockReset().mockResolvedValue(REVISIT_TEMPLATE);
    (service as any).moduleRef = { get: vi.fn((token: unknown) => (token === ExpectedNoteTemplateService ? expected : undefined)) };
  });

  it('a saved case note is stored in the consultation template', async () => {
    m.contextItemRepository.findById.mockResolvedValue(item());
    await service.updateSummary('ctx-1', { content: EDITED } as any);

    expect(expected.forConsultation).toHaveBeenCalledWith(expect.objectContaining({ id: 'c-1' }));
    const content = stored();
    expect(splitHeadedNote(content).map((span) => span.title)).toEqual(BREN_REVISIT.map((section) => section.title));
    expect(content).toContain('## Plan of Care – Current\nIncrease metformin to 1000 mg twice daily.');
    expect(content).toContain('Assessment: HbA1c 9.2%, not controlled.');
  });

  it('a pre-summary edit is never conformed', async () => {
    m.contextItemRepository.findById.mockResolvedValue(item({ type: 'PRE_SUMMARY', isFinalSummary: false }));
    await service.updateSummary('ctx-1', { content: EDITED } as any);
    expect(stored()).toBe(EDITED);
    expect(expected.forConsultation).not.toHaveBeenCalled();
  });

  it('no template → saved as written', async () => {
    expected.forConsultation.mockResolvedValue(null);
    m.contextItemRepository.findById.mockResolvedValue(item());
    await service.updateSummary('ctx-1', { content: EDITED } as any);
    expect(stored()).toBe(EDITED);
  });
});

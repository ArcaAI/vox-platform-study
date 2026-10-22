/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * TASK-1092 w6d — the clinician SAVE honours the workflow's "Today's Recorded Facts" add-on: off, a
 * recorded-facts block still in the note (written while the add-on was on) is not kept; on (or not
 * set), the block is kept verbatim after the template's sections.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { SummaryService } from '../summary.service';
import { ConsultationEntity } from '@arcaai/domains';
import { ExpectedNoteTemplateService } from '../../note-composition/expected-note-template.service';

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

const NOTE = '## Assessment\nStable angina.\n\n## Plan\nECG.';
const BLOCK =
  "## Today's Recorded Facts\nFrom this visit's transcript, compiled by code (not the AI) — verify before signing.\nVitals: BP 152/94 mmHg";
const TEMPLATE = {
  slug: 't',
  templateId: 't',
  visitType: 'new-visit',
  workflowDefinitionSlug: 'w',
  sections: [
    { key: 'assessment', title: 'Assessment' },
    { key: 'plan', title: 'Plan' },
  ],
};

describe('TASK-1092 w6d — the clinician save honours the Recorded Facts add-on', () => {
  let m: ReturnType<typeof makeMocks>;
  let service: SummaryService;
  const resolver = { forConsultation: vi.fn(), noteAddonsForConsultation: vi.fn() };
  const item = () => ({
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
  });
  const stored = () => (m.contextItemRepository.updateWithVersion.mock.calls[0]![1] as { content: string }).content;

  beforeEach(() => {
    vi.clearAllMocks();
    m = makeMocks();
    service = build(m);
    resolver.forConsultation.mockReset().mockResolvedValue(TEMPLATE);
    resolver.noteAddonsForConsultation.mockReset();
    (service as any).moduleRef = { get: vi.fn((token: unknown) => (token === ExpectedNoteTemplateService ? resolver : undefined)) };
    m.contextItemRepository.findById.mockResolvedValue(item());
  });

  it('add-on OFF: the block is not kept in the saved note', async () => {
    resolver.noteAddonsForConsultation.mockResolvedValue({ recordedFacts: false });
    await service.updateSummary('ctx-1', { content: `${NOTE}\n\n${BLOCK}` } as any);
    expect(stored()).toBe(NOTE);
  });

  it('add-on ON: the block is kept verbatim', async () => {
    resolver.noteAddonsForConsultation.mockResolvedValue({ recordedFacts: true });
    await service.updateSummary('ctx-1', { content: `${NOTE}\n\n${BLOCK}` } as any);
    expect(stored()).toBe(`${NOTE}\n\n${BLOCK}`);
  });
});

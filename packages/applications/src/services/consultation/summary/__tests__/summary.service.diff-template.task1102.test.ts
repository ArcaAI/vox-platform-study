/**
 * TASK-1102 T3 (L-RES) — edit-capture keys its diff on the template the ONE resolver chooses
 * (AC-5): the consultation's explicit choice or binding, not just the tenant default.
 *
 * The resolver is called WITHOUT the workflow's template (`laneSlug`), so with no rows and no
 * choice the diff is keyed on exactly what it was keyed on before — the tenant default, else the
 * built-in SOAP shape (AC-3; the 192-case table in `zero-row-invariance.task1102.test.ts`).
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { SummaryService } from '../summary.service';
import { wireSessionApproval } from './session-approval.fixture';
import { ConsultationEntity } from '@arcaai/domains';
import { compileDocumentTemplate } from '../../../document-template/document-template-compiler';
import { SOAP_NOTE_SHAPE } from '../../../document-template/platform-document-shapes';
import type { DocumentTemplateShape } from '../../../document-template/document-template-shape';
import type { ResolvedConsultationTemplate } from '../../../personalization/contracts';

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
      CreateSignedNoteVersion: vi.fn((props) => ({
        id: 'signed-1',
        contextItemId: props.contextItemId,
        versionNumber: props.versionNumber,
        content: props.content ?? null,
        changeReason: props.changeReason ?? 'approved',
        changedBy: props.attestedBy,
        changeSource: 'attestation',
        contentDiff: null,
        fieldChanges: null,
        attestedBy: props.attestedBy,
        attestationHash: props.attestationHash,
        tenantId: props.tenantId,
        createdAt: new Date('2026-06-15T00:00:00.000Z'),
      })),
    },
  };
});

/** A five-section, non-SOAP tenant shape — the case that used to be inexpressible. */
const DISCHARGE_SHAPE: DocumentTemplateShape = {
  schemaVersion: '1.0',
  title: 'Discharge Summary',
  sections: [
    { key: 'admission_reason', title: 'Reason for Admission', form: 'PROSE' },
    { key: 'hospital_course', title: 'Hospital Course', form: 'PROSE' },
    { key: 'discharge_medications', title: 'Discharge Medications', form: 'BULLETS' },
    { key: 'follow_up', title: 'Follow-up', form: 'PROSE' },
    { key: 'red_flags', title: 'Red Flags', form: 'PROSE' },
  ],
};

const dischargeNote = (course: string): string =>
  ['Reason for Admission:', 'Chest pain.', 'Hospital Course:', course, 'Follow-up:', 'GP in 2 weeks.'].join('\n');

const soapNote = (subjective: string): string =>
  ['Subjective:', subjective, 'Objective:', 'BP 120/80.', 'Assessment:', 'Tension headache.', 'Plan:', 'Rest and fluids.'].join('\n');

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
    updateWithVersion: vi.fn(async (_id: string, e: unknown, _expectedVersion?: number, _tx?: unknown) => e),
  },
  consultationRepository: {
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
    updateWithVersion: vi.fn(async (_id: string, e: unknown, _expectedVersion?: number, _tx?: unknown) => e),
  },
  summaryMetaRepository: { create: vi.fn().mockResolvedValue({ id: 'meta-1' }), findByContextItem: vi.fn().mockResolvedValue(null) },
  namedEntityRepository: { create: vi.fn() },
  httpService: { axiosRef: { post: vi.fn() } },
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

const resolved = (shape: DocumentTemplateShape): ResolvedConsultationTemplate => ({
  templateId: 'tpl-bound',
  slug: 'bound',
  versionNumber: 1,
  documentTemplateVersionId: 'ver-bound',
  compiled: compileDocumentTemplate(shape),
  resolvedFrom: 'doctor',
  resolvedVia: 'binding',
  matchedVisitTypeKey: '',
  visitTypeKey: 'new-visit',
  name: 'Bound',
  overrideSlug: null,
  enforced: true,
});

const build = (m: ReturnType<typeof makeMocks>, options: { docTemplates?: unknown; resolution?: unknown; moduleRef?: unknown } = {}) => {
  const positional: unknown[] = [
    m.contextItemRepository,
    m.consultationRepository,
    m.summaryMetaRepository,
    m.namedEntityRepository,
    m.httpService,
    m.configService,
    m.eventEmitter,
    cls(),
    m.contextItemVersionRepository,
    m.promptAssembly,
    undefined, // secretsService
    undefined, // userProfileRepository
    m.harnessAudit,
    undefined, // harnessGatewayService
    m.harnessPolicy,
  ];
  while (positional.length < 28) positional.push(undefined);
  positional.push(options.docTemplates); // documentTemplateService (29th)
  // TASK-1102 — the template resolver sits just before the trailing `moduleRef`.
  while (positional.length < SummaryService.length - 2) positional.push(undefined);
  positional.push(options.resolution);
  const service = new (SummaryService as unknown as new (...args: unknown[]) => SummaryService)(...positional);
  wireSessionApproval(service);
  // W4 B6 — the generation-path template read is resolved through `moduleRef`, which the approval
  // wiring replaces; a spec that needs it installs its own after.
  if (options.moduleRef !== undefined) (service as unknown as { moduleRef: unknown }).moduleRef = options.moduleRef;
  return service;
};

const draftItem = (content: string) => ({
  id: 'ctx-1',
  tenantId: 'tenant-1',
  consultationId: 'c-1',
  type: 'RAW_SUMMARY',
  content,
  isSummary: true,
  isFinalSummary: true,
  currentVersionNumber: 1,
  updatedBy: null as string | null,
  createdAt: new Date('2026-06-15T00:00:00.000Z'),
  updatedAt: new Date('2026-06-15T00:00:00.000Z'),
  toObject: vi.fn().mockReturnValue({}),
  changes: {},
});

describe('TASK-1102 T3 — edit-capture diffs against the resolved template', () => {
  let m: ReturnType<typeof makeMocks>;

  beforeEach(() => {
    vi.clearAllMocks();
    m = makeMocks();
  });

  it("keys fieldChanges on the consultation's resolved template, resolved without the workflow tier", async () => {
    const docTemplates = {
      resolveForGeneration: vi.fn().mockResolvedValue({ templateId: null, slug: 'soap_note', compiled: compileDocumentTemplate(SOAP_NOTE_SHAPE) }),
    };
    const resolution = { resolveForConsultation: vi.fn().mockResolvedValue(resolved(DISCHARGE_SHAPE)) };
    const service = build(m, { docTemplates, resolution });
    m.contextItemRepository.findById.mockResolvedValue(draftItem(dischargeNote('Troponin negative.')));

    await service.updateSummary('ctx-1', { content: dischargeNote('Troponin negative; serial ECGs unchanged.') } as any);

    expect(resolution.resolveForConsultation).toHaveBeenCalledWith(
      expect.objectContaining({ consultationId: 'c-1', tenantId: 'tenant-1', doctorId: 'doctor-1', departmentId: null, visitTypeKey: 'new-visit' }),
    );
    // AC-3 — no `laneSlug`: the workflow tier never changes the diff vocabulary.
    expect(resolution.resolveForConsultation.mock.calls[0]).toHaveLength(1);
    expect(docTemplates.resolveForGeneration).not.toHaveBeenCalled();
    const version = m.contextItemVersionRepository.create.mock.calls[0][0];
    expect(version.fieldChanges).toEqual({
      hospital_course: { old: 'Troponin negative.', new: 'Troponin negative; serial ECGs unchanged.' },
    });
  });

  it('the sign-off delta is keyed on the same resolved template', async () => {
    const resolution = { resolveForConsultation: vi.fn().mockResolvedValue(resolved(DISCHARGE_SHAPE)) };
    const service = build(m, { resolution });
    m.contextItemRepository.findById.mockResolvedValue(draftItem(dischargeNote('Troponin negative; serial ECGs unchanged.')));
    m.contextItemVersionRepository.getVersionsByChangeReason.mockImplementation(async (_id: string, reason: string) =>
      reason === 'ai_draft_v1' ? [{ content: dischargeNote('Troponin negative.') }] : [],
    );

    await service.approveSummary('ctx-1');

    expect(resolution.resolveForConsultation).toHaveBeenCalledWith(expect.objectContaining({ consultationId: 'c-1' }));
    const signed = m.contextItemVersionRepository.create.mock.calls[0][0];
    expect(signed.fieldChanges).toEqual({
      hospital_course: { old: 'Troponin negative.', new: 'Troponin negative; serial ECGs unchanged.' },
    });
  });

  it('an unreadable consultation, or a resolver that throws, degrades to the whole-document delta', async () => {
    const resolution = { resolveForConsultation: vi.fn().mockRejectedValue(new Error('boom')) };
    const service = build(m, { resolution });
    const before = soapNote('Patient reports headache.');
    const after = soapNote('Patient reports severe headache.');
    m.contextItemRepository.findById.mockResolvedValue(draftItem(before));

    await service.updateSummary('ctx-1', { content: after } as any);

    const version = m.contextItemVersionRepository.create.mock.calls[0][0];
    expect(version.fieldChanges).toEqual({ document: { old: before, new: after } });
  });

  // W4 B6 — the diff keys on the template GENERATION uses (`ExpectedNoteTemplateService.
  // resolutionForConsultation`: the workflow's visit-branch template at its tier), so in OD-1 S2 a
  // tenant row no longer re-keys a department workflow's note.
  it('W4 B6 — keys fieldChanges on the generation-path resolution (workflow tier + lane slug) when it is reachable', async () => {
    const resolution = { resolveForConsultation: vi.fn().mockResolvedValue(resolved(SOAP_NOTE_SHAPE)) };
    const expectedNoteTemplates = {
      forConsultation: vi.fn(),
      // Unenforced, so the save path leaves the note as written and only the diff keys on it.
      resolutionForConsultation: vi.fn().mockResolvedValue({ resolved: { ...resolved(DISCHARGE_SHAPE), enforced: false }, workflowDefinitionSlug: 'dept-wf' }),
    };
    const moduleRef = { get: vi.fn(() => expectedNoteTemplates) };
    const service = build(m, { resolution, moduleRef });
    m.contextItemRepository.findById.mockResolvedValue(draftItem(dischargeNote('Troponin negative.')));

    await service.updateSummary('ctx-1', { content: dischargeNote('Troponin negative; serial ECGs unchanged.') } as any);

    expect(expectedNoteTemplates.resolutionForConsultation).toHaveBeenCalledWith(expect.objectContaining({ id: 'c-1', tenantId: 'tenant-1' }));
    expect(resolution.resolveForConsultation).not.toHaveBeenCalled();
    const version = m.contextItemVersionRepository.create.mock.calls[0][0];
    expect(version.fieldChanges).toEqual({
      hospital_course: { old: 'Troponin negative.', new: 'Troponin negative; serial ECGs unchanged.' },
    });
  });

  it('unwired ⇒ the tenant default, exactly as before', async () => {
    const docTemplates = {
      resolveForGeneration: vi.fn().mockResolvedValue({ templateId: 't', slug: 's', compiled: compileDocumentTemplate(SOAP_NOTE_SHAPE) }),
    };
    const service = build(m, { docTemplates });
    m.contextItemRepository.findById.mockResolvedValue(draftItem(soapNote('Patient reports headache.')));

    await service.updateSummary('ctx-1', { content: soapNote('Patient reports severe headache.') } as any);

    expect(docTemplates.resolveForGeneration).toHaveBeenCalledWith('tenant-1');
  });
});

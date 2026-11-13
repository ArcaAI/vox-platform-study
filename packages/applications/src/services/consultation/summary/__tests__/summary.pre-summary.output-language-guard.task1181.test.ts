/**
 * TASK-1181 (§5.2, AC-2/AC-3) — the direct pre-summary (`SummaryService.generatePreSummary`, also the
 * live warm-start's) is a NOTE-writing generation: TEXT receives `output_language: {tag, enforce:
 * true}` with the resolved platform output language, and a generation TEXT answers `unresolved` for is
 * stored as generated and its PRE_SUMMARY marked WARNED (OD-3).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SummaryService } from '../summary.service';

const CID = 'c-982';
const TENANT = 'tenant-982';

const VITALS = { bloodPressure: '128/82', heartRate: 88, temperature: 36.8 };
const NOTES = {
  notes: [
    { date: '2026-01-14', title: 'Hypertension review', text: 'PRIOR-NOTE-ALPHA: controlled on amlodipine 5 mg.' },
    { date: '2026-03-02', title: 'Lipid panel follow-up', text: 'PRIOR-NOTE-BRAVO: LDL 3.9 mmol/L.' },
  ],
};

/** What the open-time materializer writes for each of those notes. */
const MATERIALIZED = NOTES.notes.map((note) => `${note.title}\n${note.text}`);

interface Wiring {
  /** `{ [kindKey]: payload }` the consultation carries as STRUCTURED context items. */
  kinds?: Record<string, unknown>;
  caseNotes?: string[];
}

function buildService(wiring: Wiring = {}) {
  const assemble = vi.fn().mockResolvedValue({
    userPrompt: 'assembled',
    systemPrompt: '',
    hyperparameters: {},
    responseFormat: null,
    resolvedFrom: 'tenant',
  });

  const contextItemRepository = {
    findCaseNotes: vi.fn(async () => (wiring.caseNotes ?? MATERIALIZED).map((content, index) => ({ id: `cn-${index}`, content }))),
    findTranscripts: vi.fn(async () => [{ id: 'tr-1', content: 'Today: patient reports chest tightness.' }]),
    findLatestByKindKey: vi.fn(async (_cid: string, kindKey: string) => {
      const payload = wiring.kinds?.[kindKey];
      return payload === undefined ? null : { id: `ci-${kindKey}`, kindKey, content: JSON.stringify(payload), createdAt: new Date() };
    }),
    findLatestPreSummaryWithDecryptedContent: vi.fn(async () => ({ entity: null, plaintext: null })),
    create: vi.fn(async (entity: unknown) => ({ ...(entity as object), id: 'ctx-new', createdAt: new Date(), updatedAt: new Date() })),
    encryptContentIntoEntity: vi.fn(),
    setGuardrailStatus: vi.fn(async () => undefined),
  };

  const consultationRepository = {
    findById: vi.fn(async () => ({
      id: CID,
      tenantId: TENANT,
      doctorId: 'doctor-1',
      departmentId: 'dept-1',
      parentConsultationId: null,
      metadata: null,
      currentEncounterSeq: 2,
    })),
  };

  const post = vi.fn().mockResolvedValue({ data: { summary: 'generated', modelName: 'm' } });
  const service = new SummaryService(
    contextItemRepository as never,
    consultationRepository as never,
    { create: vi.fn(), encryptFieldsIntoEntity: vi.fn() } as never, // summaryMetaRepository
    { create: vi.fn() } as never, // namedEntityRepository
    { axiosRef: { post } } as never,
    { get: vi.fn((k: string) => (k === 'TEXT_URL' ? 'http://text' : k === 'NLP_URL' ? 'http://nlp' : undefined)) } as never,
    { emit: vi.fn() } as never,
    { get: vi.fn((k: string) => (k === 'tenantId' ? TENANT : k === 'user' ? { id: 'user-1' } : null)), set: vi.fn() } as never,
    { create: vi.fn(), encryptFieldsIntoEntity: vi.fn() } as never, // contextItemVersionRepository
    { assemble } as never,
    undefined, // secretsService
    undefined, // userProfileRepository
    undefined, // harnessAuditService
    undefined, // harnessGatewayService
    { resolveTextSelection: vi.fn().mockResolvedValue({ provider: 'lm-studio', model: 'm' }) } as never,
  );

  return { service, assemble, contextItemRepository, post };
}

beforeEach(() => vi.clearAllMocks());

describe('generatePreSummary — TASK-1181 output-language guard', () => {
  it('sends output_language {tag: en, enforce: true}', async () => {
    const { service, post } = buildService();
    await service.generatePreSummary(CID, {} as never);

    const [, body] = post.mock.calls.at(-1)! as [string, Record<string, unknown>];
    expect(body.output_language).toEqual({ tag: 'en', enforce: true });
  });

  it('unresolved → the PRE_SUMMARY is stored as generated and marked WARNED', async () => {
    const { service, post, contextItemRepository } = buildService();
    post.mockResolvedValue({ data: { summary: 'generated', modelName: 'm', stats: { output_language: { status: 'unresolved' } } } });

    await service.generatePreSummary(CID, {} as never);

    expect(contextItemRepository.create).toHaveBeenCalledTimes(1);
    expect(contextItemRepository.setGuardrailStatus).toHaveBeenCalledWith('ctx-new', 'WARNED', undefined);
  });

  it('repaired → no marker', async () => {
    const { service, post, contextItemRepository } = buildService();
    post.mockResolvedValue({ data: { summary: 'generated', modelName: 'm', stats: { output_language: { status: 'repaired' } } } });

    await service.generatePreSummary(CID, {} as never);

    expect(contextItemRepository.setGuardrailStatus).not.toHaveBeenCalled();
  });
});

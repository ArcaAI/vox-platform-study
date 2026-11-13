// MUST be first — the package barrel reproduces the production evaluation order (see chain-summary.agent-plane.task1006).
import '../../../../index';
/**
 * TASK-1181 (§5.2, AC-2/AC-3) — the comprehensive summary writes a RAW_SUMMARY note, so its agent
 * invocation asks for the output-language guard (`options.outputLanguage = {tag, enforce: true}`, the
 * resolved platform output language), and a note TEXT answers `unresolved` for is stored as generated
 * and marked WARNED (OD-3).
 *
 * AC-6 — the RAW_SUMMARY it creates stamps `contentCharCount` / `contentWordCount`.
 */
import { describe, expect, it, vi } from 'vitest';
import { ChainSummaryService } from '../chain-summary.service';

const TENANT = 'tenant-1';

function build(outputLanguageStatus: string | null = null) {
  const consultation = {
    id: 'c-1',
    tenantId: TENANT,
    patientId: 'pat-1',
    doctorId: 'doc-1',
    departmentId: 'dept-1',
    parentConsultationId: null,
    metadata: null,
    Department: { name: 'Cardiology' },
    Doctor: { username: 'dr.a' },
  };
  const contextItemRepository = {
    findById: vi.fn(),
    findTranscripts: vi.fn().mockResolvedValue([]),
    findSummaries: vi.fn().mockResolvedValue([{ id: 's-1', content: 'Chest pain, resolved.', currentVersionNumber: 4, createdAt: new Date() }]),
    findCaseNotes: vi.fn().mockResolvedValue([{ id: 'cn-1', content: 'Smoker.', currentVersionNumber: 1, createdAt: new Date() }]),
    findPreSummaries: vi.fn().mockResolvedValue([{ id: 'ps-1', content: '   ', currentVersionNumber: 1, createdAt: new Date() }]),
    findSharedContext: vi.fn().mockResolvedValue([]),
    create: vi
      .fn()
      .mockImplementation((item: { id: string; consultationId: string; type: string }) =>
        Promise.resolve({ id: item.id, consultationId: item.consultationId, type: item.type, createdAt: new Date(), updatedAt: new Date() }),
      ),
    encryptContentIntoEntity: vi.fn().mockResolvedValue(undefined),
    setGuardrailStatus: vi.fn().mockResolvedValue(undefined),
  };
  const invokeText = vi
    .fn()
    .mockResolvedValue({ text: 'Note.', provider: 'p', model: 'm', usage: null, usageDetail: null, promptFragments: null, guardrailNotices: [], outputLanguageStatus });
  const service = new ChainSummaryService(
    contextItemRepository as never,
    {
      findById: vi.fn().mockResolvedValue(consultation),
      findConsultationChain: vi.fn().mockResolvedValue([consultation]),
      findByPatientAndDate: vi.fn().mockResolvedValue([consultation]),
    } as never,
    { create: vi.fn().mockResolvedValue({ id: 'meta-1' }), encryptFieldsIntoEntity: vi.fn().mockResolvedValue(undefined) } as never,
    { findByContextItem: vi.fn().mockResolvedValue([]) } as never,
    { emit: vi.fn() } as never,
    {
      get: vi.fn((key: string) => (key === 'tenantId' ? TENANT : key === 'user' ? { id: 'doc-1' } : null)),
      set: vi.fn(),
      run: vi.fn((cb: () => unknown) => cb()),
    } as never,
    { resolve: vi.fn().mockResolvedValue({ slug: 'general-medicine-summarization', task: 'TEXT_GENERATION' }) } as never,
    { invokeText } as never,
    { getSecretOptional: vi.fn().mockResolvedValue('') } as never,
  );

  return { service, invokeText, contextItemRepository };
}

describe('ChainSummaryService — TASK-1181 output-language guard', () => {
  it('asks the invocation for the guard, in the resolved platform output language', async () => {
    const { service, invokeText } = build();
    await service.generateComprehensiveSummary('c-1', { includeNER: false });

    expect((invokeText.mock.calls.at(-1)?.[4] as { outputLanguage?: unknown }).outputLanguage).toEqual({ tag: 'en', enforce: true });
  });

  it('unresolved → the RAW_SUMMARY is stored as generated and marked WARNED', async () => {
    const { service, contextItemRepository } = build('unresolved');
    const result = await service.generateComprehensiveSummary('c-1', { includeNER: false });

    expect(contextItemRepository.create).toHaveBeenCalledTimes(1);
    expect(contextItemRepository.setGuardrailStatus).toHaveBeenCalledWith(result.id, 'WARNED', undefined);
  });

  it('repaired → no marker', async () => {
    const { service, contextItemRepository } = build('repaired');
    await service.generateComprehensiveSummary('c-1', { includeNER: false });

    expect(contextItemRepository.setGuardrailStatus).not.toHaveBeenCalled();
  });
});

describe('ChainSummaryService — TASK-1181 AC-6 content counters', () => {
  it('the RAW_SUMMARY it creates carries the counters of the generated note', async () => {
    const { service, contextItemRepository } = build();
    await service.generateComprehensiveSummary('c-1', { includeNER: false });

    const [created] = contextItemRepository.create.mock.calls[0] as unknown as [{ contentCharCount?: number; contentWordCount?: number }];
    expect(created.contentCharCount).toBe([...'Note.'].length);
    expect(created.contentWordCount).toBe(1);
  });
});

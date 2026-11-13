/**
 * TASK-1181 (§5.2, AC-2/AC-3) — the async pre-summary is a NOTE-writing generation: its TEXT body
 * carries `output_language: {tag, enforce: true}` (the resolved platform output language), and a
 * generation TEXT answers `stats.output_language.status = unresolved` is persisted as generated and
 * its PRE_SUMMARY marked WARNED (OD-3) — never dropped, never failing the job.
 *
 * The REAL `TextRequestEnrichmentService` builds the body, so the assertion is on what TEXT receives.
 */
import { describe, expect, it, vi } from 'vitest';
import { PreSummaryProcessor } from '../pre-summary.processor';
import { TextRequestEnrichmentService } from '../../../../text-request/text-request-enrichment.service';

const TENANT = 'tenant-1';

function buildProcessor() {
  const contextItemRepository = {
    findByConsultation: vi.fn().mockResolvedValue([
      { id: 'note-1', content: 'Chest pain for three days.', currentVersionNumber: 2 },
      { id: 'note-empty', content: '   ', currentVersionNumber: 1 },
      { id: 'note-3', content: 'Smoker.', currentVersionNumber: 1 },
    ]),
    findById: vi.fn(),
    create: vi
      .fn()
      .mockImplementation(async (entity: { content?: string }) => ({
        id: 'ctx-1',
        consultationId: 'consult-1',
        guardrailStatus: 'CLEAN',
        content: entity.content,
      })),
    setGuardrailStatus: vi.fn().mockResolvedValue(undefined),
    encryptContentIntoEntity: vi.fn(),
  };
  const httpService = { axiosRef: { post: vi.fn().mockResolvedValue({ data: { summary: 'PRE-SUMMARY' } }) } };
  const processor = new PreSummaryProcessor(
    {
      notifyProgress: vi.fn().mockResolvedValue(undefined),
      notifyComplete: vi.fn().mockResolvedValue(undefined),
      notifyFailed: vi.fn().mockResolvedValue(undefined),
    } as never,
    contextItemRepository as never,
    {
      findById: vi.fn().mockResolvedValue({ id: 'consult-1', tenantId: TENANT, departmentId: null, parentConsultationId: null, doctorId: 'd-1' }),
    } as never,
    httpService as never,
    { get: vi.fn(() => 'http://text.test') } as never,
    { resolve: vi.fn().mockResolvedValue({ resolvedFrom: 'tenant', template: 'Pre-Summary', promptId: 'p1' }) } as never,
    {
      assemble: vi
        .fn()
        .mockResolvedValue({ userPrompt: 'assembled', systemPrompt: 'system', hyperparameters: {}, responseFormat: null, resolvedFrom: 'tenant' }),
    } as never,
    {
      recordJobStart: vi.fn(() => () => 1),
      recordWaitingDuration: vi.fn(),
      recordJobComplete: vi.fn(),
      recordJobFailed: vi.fn(),
      recordTextCallDuration: vi.fn(),
    } as never,
    { run: vi.fn(async (fn: () => Promise<unknown>) => fn()), set: vi.fn(), get: vi.fn() } as never,
    undefined,
    { resolveTextSelection: vi.fn().mockResolvedValue({ provider: 'lm-studio', model: 'medgemma', agentSlug: 'platform-summarization' }) } as never,
    undefined,
    undefined,
    new TextRequestEnrichmentService({ get: vi.fn().mockReturnValue(TENANT) } as never, undefined, undefined) as never,
  );
  return { processor, httpService, contextItemRepository };
}

const JOB = {
  id: 'bull-1',
  timestamp: Date.now(),
  data: { jobId: 'job-1', consultationId: 'consult-1', tenantId: TENANT, userId: 'user-1', request: {} },
} as never;

describe('PreSummaryProcessor — TASK-1181 output-language guard', () => {
  it('sends output_language {tag: en, enforce: true} on the TEXT call', async () => {
    const { processor, httpService } = buildProcessor();
    await processor.process(JOB);

    const [, body] = httpService.axiosRef.post.mock.calls.at(-1)! as [string, Record<string, unknown>];
    expect(body.output_language).toEqual({ tag: 'en', enforce: true });
  });

  it('unresolved → the PRE_SUMMARY is stored as generated and marked WARNED', async () => {
    const { processor, httpService, contextItemRepository } = buildProcessor();
    httpService.axiosRef.post.mockResolvedValue({
      data: { summary: 'PRE-SUMMARY', stats: { output_language: { status: 'unresolved', indic_chars_before: 9, indic_chars_after: 9 } } },
    });
    const result = (await processor.process(JOB)) as { contextItemId: string };

    expect(result.contextItemId).toBe('ctx-1');
    expect(contextItemRepository.create).toHaveBeenCalledTimes(1);
    expect(contextItemRepository.setGuardrailStatus).toHaveBeenCalledWith('ctx-1', 'WARNED', undefined);
  });

  it.each(['clean', 'repaired', 'skipped'])('%s → no marker', async (status) => {
    const { processor, httpService, contextItemRepository } = buildProcessor();
    httpService.axiosRef.post.mockResolvedValue({ data: { summary: 'PRE-SUMMARY', stats: { output_language: { status } } } });
    await processor.process(JOB);

    expect(contextItemRepository.setGuardrailStatus).not.toHaveBeenCalled();
  });
});

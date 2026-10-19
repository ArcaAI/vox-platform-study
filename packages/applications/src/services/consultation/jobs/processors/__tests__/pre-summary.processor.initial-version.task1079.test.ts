/**
 * TASK-1079 lane B2 (owner OD-3) — the PRE_SUMMARY the async processor stores gets its version-1 row
 * at creation (`initial_creation` / `ai_model`, authored by the job's user). Best-effort: a failed
 * version write never fails the job.
 */
import { describe, expect, it, vi } from 'vitest';
import { PreSummaryProcessor } from '../pre-summary.processor';
import { TextRequestEnrichmentService } from '../../../../text-request/text-request-enrichment.service';

const TENANT = 'tenant-1';

function buildProcessor() {
  const versionRepository = { create: vi.fn(async (entity: unknown) => entity), encryptFieldsIntoEntity: vi.fn() };
  const jobService = {
    notifyProgress: vi.fn().mockResolvedValue(undefined),
    notifyComplete: vi.fn().mockResolvedValue(undefined),
    notifyFailed: vi.fn().mockResolvedValue(undefined),
  };
  const contextItemRepository = {
    findByConsultation: vi.fn().mockResolvedValue([
      { id: 'note-1', content: 'Chest pain for three days.', currentVersionNumber: 2 },
      { id: 'note-empty', content: '   ', currentVersionNumber: 1 },
      { id: 'note-3', content: 'Smoker.', currentVersionNumber: 1 },
    ]),
    findById: vi.fn(),
    create: vi.fn().mockImplementation(async (entity: { content?: string }) => ({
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
    jobService as never,
    contextItemRepository as never,
    {
      findById: vi.fn().mockResolvedValue({
        id: 'consult-1',
        tenantId: TENANT,
        departmentId: null,
        parentConsultationId: null,
        doctorId: 'd-1',
        currentEncounterSeq: 2,
      }),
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
    undefined, // visitTypes
    undefined, // effectiveSettings
    undefined, // tenantLock
    undefined, // contextJudge
    versionRepository as never,
  );
  return { processor, httpService, contextItemRepository, versionRepository, jobService };
}

const JOB = {
  id: 'bull-1',
  timestamp: Date.now(),
  data: { jobId: 'job-1', consultationId: 'consult-1', tenantId: TENANT, userId: 'user-1', request: {} },
};

describe('PreSummaryProcessor — the version-1 row at creation', () => {
  it('writes v1 for the stored PRE_SUMMARY with the generated content', async () => {
    const { processor, versionRepository } = buildProcessor();
    await processor.process(JOB as never);

    expect(versionRepository.create).toHaveBeenCalledTimes(1);
    const [version] = versionRepository.create.mock.calls[0] as unknown as [Record<string, unknown>];
    expect(version).toMatchObject({
      contextItemId: 'ctx-1',
      versionNumber: 1,
      tenantId: TENANT,
      content: 'PRE-SUMMARY',
      changeReason: 'initial_creation',
      changeSource: 'ai_model',
      changedBy: 'user-1',
    });
  });

  it('a failed version write never fails the job', async () => {
    const { processor, versionRepository, jobService } = buildProcessor();
    versionRepository.create.mockRejectedValue(new Error('unique violation'));
    await processor.process(JOB as never);
    expect(jobService.notifyComplete).toHaveBeenCalled();
    expect(jobService.notifyFailed).not.toHaveBeenCalled();
  });
});

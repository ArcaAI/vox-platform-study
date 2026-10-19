/**
 * TASK-1079 r15 (lane K2) — SAFETY on the ASYNC pre-summary path (the BullMQ processor): the stored
 * pre-summary never says "no known allergies" over a prior record that states one, and the context
 * judge never leaves out the earlier-visits block (or case note) that carries the allergy.
 */
import { describe, expect, it, vi } from 'vitest';
import { PreSummaryProcessor } from '../pre-summary.processor';
import { TextRequestEnrichmentService } from '../../../../text-request/text-request-enrichment.service';
import type { ContextJudgeRequest, ContextJudgeResult } from '../../../../guardrail-context-judge/IContextMedicalJudgeService';

const TENANT = 'tenant-1';

function judgeOf(offScope: (text: string) => boolean) {
  return {
    judge: vi.fn(async (request: ContextJudgeRequest): Promise<ContextJudgeResult> => {
      const verdicts = request.items.map((entry) => ({
        id: entry.id,
        digest: 'd',
        inScope: !offScope(entry.text),
        contextType: 'clinical',
        confidence: 1,
        cached: false,
      }));
      const inScopeIds = verdicts.filter((v) => v.inScope).map((v) => v.id);
      return { verdicts, inScopeIds, excludedIds: verdicts.filter((v) => !v.inScope).map((v) => v.id), refused: inScopeIds.length === 0 };
    }),
  };
}

function buildProcessor(
  judge: { judge: ReturnType<typeof vi.fn> } | undefined,
  opts: { summary: string; notes: Array<{ id: string; content: string }>; previous?: Array<{ date: string; text: string }> },
) {
  const contextItemRepository = {
    findByConsultation: vi.fn().mockResolvedValue(opts.notes.map((note) => ({ ...note, currentVersionNumber: 1 }))),
    findById: vi.fn(),
    // The clinic's stated vitals (typed) and previous visits (narrative).
    findLatestByKindKey: vi.fn(async (_cid: string, kindKey: string) =>
      kindKey === 'vitals'
        ? { id: 'v', content: JSON.stringify({ bloodPressure: '120/80' }) }
        : kindKey === 'previous_case_notes'
          ? opts.previous
            ? { id: 'p', content: JSON.stringify({ notes: opts.previous }) }
            : null
          : null,
    ),
    create: vi.fn().mockImplementation(async (entity: { content?: string }) => ({
      id: 'ctx-1',
      consultationId: 'consult-1',
      guardrailStatus: 'CLEAN',
      content: entity.content,
    })),
    setGuardrailStatus: vi.fn().mockResolvedValue(undefined),
    encryptContentIntoEntity: vi.fn(),
  };
  const httpService = { axiosRef: { post: vi.fn().mockResolvedValue({ data: { summary: opts.summary } }) } };
  const jobService = {
    notifyProgress: vi.fn().mockResolvedValue(undefined),
    notifyComplete: vi.fn().mockResolvedValue(undefined),
    notifyFailed: vi.fn().mockResolvedValue(undefined),
  };
  const assemble = vi
    .fn()
    .mockResolvedValue({ userPrompt: 'assembled', systemPrompt: 'system', hyperparameters: {}, responseFormat: null, resolvedFrom: 'tenant' });
  const processor = new PreSummaryProcessor(
    jobService as never,
    contextItemRepository as never,
    {
      findById: vi.fn().mockResolvedValue({ id: 'consult-1', tenantId: TENANT, departmentId: null, parentConsultationId: null, doctorId: 'd-1' }),
    } as never,
    httpService as never,
    { get: vi.fn(() => 'http://text.test') } as never,
    { resolve: vi.fn().mockResolvedValue({ resolvedFrom: 'tenant', template: 'Pre-Summary', promptId: 'p1' }) } as never,
    { assemble } as never,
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
    undefined,
    undefined,
    undefined,
    judge as never,
  );
  return { processor, httpService, assemble, jobService, contextItemRepository };
}

const job = {
  id: 'bull-1',
  timestamp: Date.now(),
  data: { jobId: 'job-1', consultationId: 'consult-1', tenantId: TENANT, userId: 'user-1', request: {} },
};

const NKA = '## Allergies\n- No known allergies documented\n\n## Plan\n- Review.';
const PENICILLIN_VISIT = { date: '2025-11-14', text: 'Fever for two days. Allergy: penicillin (rash). Paracetamol given.' };

describe('PreSummaryProcessor — recorded allergies (TASK-1079 r15 K2)', () => {
  it('replaces a "no known allergies" claim with the allergy the previous visits record, in what is stored and returned', async () => {
    const { processor, contextItemRepository } = buildProcessor(undefined, {
      summary: NKA,
      notes: [{ id: 'note-1', content: 'Chest pain for three days.' }],
      previous: [PENICILLIN_VISIT],
    });
    const result = (await processor.process(job as never)) as { content?: string };
    const stored = contextItemRepository.create.mock.calls[0]![0] as { content: string };
    expect(stored.content).not.toMatch(/no known allergies/i);
    expect(stored.content).toContain('Allergy: penicillin (rash) (recorded 2025-11-14)');
    expect(result.content).toBe(stored.content);
  });

  it('reads an allergy a case note states, too', async () => {
    const { processor, contextItemRepository } = buildProcessor(undefined, {
      summary: NKA,
      notes: [{ id: 'note-1', content: 'Allergic to sulfa drugs.' }],
    });
    await processor.process(job as never);
    const stored = contextItemRepository.create.mock.calls[0]![0] as { content: string };
    expect(stored.content).toMatch(/Allergic to sulfa drugs/);
    expect(stored.content).not.toMatch(/no known allergies/i);
  });

  it('leaves the output alone when no record states an allergy', async () => {
    const { processor, contextItemRepository } = buildProcessor(undefined, {
      summary: NKA,
      notes: [{ id: 'note-1', content: 'Chest pain for three days. No known allergies.' }],
    });
    await processor.process(job as never);
    expect((contextItemRepository.create.mock.calls[0]![0] as { content: string }).content).toBe(NKA);
  });

  it('never leaves out the earlier-visits block that records an allergy, even when the judge marks it off-scope', async () => {
    const judge = judgeOf((text) => text.includes('penicillin') || text.includes('travel agent'));
    const { processor, assemble } = buildProcessor(judge, {
      summary: NKA,
      notes: [
        { id: 'note-1', content: 'Chest pain for three days.' },
        { id: 'note-2', content: 'Please call my travel agent.' },
      ],
      previous: [PENICILLIN_VISIT],
    });
    await processor.process(job as never);
    const assembled = assemble.mock.calls[0]![0] as { previousVisits?: string; caseNotes: string[] };
    expect(assembled.previousVisits).toContain('penicillin');
    // An off-scope note with no allergy is still left out.
    expect(assembled.caseNotes).toEqual(['Chest pain for three days.']);
  });

  it('never leaves out a case note that records an allergy', async () => {
    const judge = judgeOf((text) => text.includes('sulfa'));
    const { processor, assemble } = buildProcessor(judge, {
      summary: NKA,
      notes: [
        { id: 'note-1', content: 'Chest pain for three days.' },
        { id: 'note-2', content: 'Allergic to sulfa drugs.' },
      ],
    });
    await processor.process(job as never);
    expect((assemble.mock.calls[0]![0] as { caseNotes: string[] }).caseNotes).toEqual(['Chest pain for three days.', 'Allergic to sulfa drugs.']);
  });
});

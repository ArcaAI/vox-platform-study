/**
 * TASK-1102 W4 (A2, AC-9) — pre-summary/async resolves its writing style through the tier chain,
 * behind both gates, exactly as the summary path does: the resolved style TEXT and rules reach
 * prompt assembly (`dnaStyleText` / `dnaRedactionRulesText`), and a caller-supplied `dnaStyleId`
 * no longer chooses the profile.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PreSummaryProcessor } from '../pre-summary.processor';

const CONSULTATION = {
  id: 'consult-1',
  tenantId: 'tenant-1',
  departmentId: 'dept-surg' as string | null,
  parentConsultationId: null as string | null,
  doctorId: 'doctor-1',
  metadata: {},
};

function createProcessor(consultation: Record<string, unknown>, configResolver?: Record<string, unknown>, writingStyles?: Record<string, unknown>) {
  const promptResolutionService = {
    resolve: vi.fn().mockResolvedValue({ resolvedFrom: 'tenant', template: 'Pre-Summary', promptId: 'p1' }),
  };
  const promptAssemblyService = {
    assemble: vi.fn().mockResolvedValue({
      userPrompt: 'assembled',
      systemPrompt: 'system',
      hyperparameters: {},
      responseFormat: null,
      resolvedFrom: 'tenant',
    }),
  };
  const jobService = {
    notifyProgress: vi.fn().mockResolvedValue(undefined),
    notifyComplete: vi.fn().mockResolvedValue(undefined),
    notifyFailed: vi.fn().mockResolvedValue(undefined),
  };
  const contextItemRepository = {
    findByConsultation: vi.fn().mockResolvedValue([{ id: 'note-1', content: 'Chest pain for three days.' }]),
    findById: vi.fn(),
    create: vi.fn().mockImplementation(async (entity: any) => ({ id: 'ctx-1', content: entity.content })),
    encryptContentIntoEntity: vi.fn(),
  };
  const consultationRepository = { findById: vi.fn().mockResolvedValue(consultation) };
  const httpService = { axiosRef: { post: vi.fn().mockResolvedValue({ data: { summary: 'PRE-SUMMARY' } }) } };
  const configService = { get: vi.fn(() => 'http://text.test') };
  const jobMetrics = {
    recordJobStart: vi.fn(() => () => 1),
    recordWaitingDuration: vi.fn(),
    recordJobComplete: vi.fn(),
    recordJobFailed: vi.fn(),
    recordTextCallDuration: vi.fn(),
  };
  const cls = { run: vi.fn(async (fn: () => Promise<unknown>) => fn()), set: vi.fn(), get: vi.fn() };

  const processor = new PreSummaryProcessor(
    jobService as any,
    contextItemRepository as any,
    consultationRepository as any,
    httpService as any,
    configService as any,
    promptResolutionService as any,
    promptAssemblyService as any,
    jobMetrics as any,
    cls as any,
    // 9-13: secretsService, harnessPolicyService, configResolver,
    // noteGenerationService, textRequestEnrichment — all @Optional().
    undefined,
    undefined,
    configResolver as any,
    undefined,
    undefined,
    undefined, // 14: visitTypes
    undefined, // 15: effectiveSettings
    undefined, // 16: tenantLock
    undefined, // 17: contextJudge
    undefined, // 18: contextItemVersionRepository
    writingStyles as any, // 19: TASK-1102 W4 (A2) — the writing-style tier chain
  );

  return { processor, promptResolutionService, promptAssemblyService, httpService, contextItemRepository };
}

const job = (dnaStyleId?: string) =>
  ({
    id: 'bull-1',
    timestamp: Date.now(),
    data: {
      jobId: 'job-1',
      consultationId: 'consult-1',
      tenantId: 'tenant-1',
      userId: 'user-1',
      request: { options: {}, ...(dnaStyleId ? { dnaStyleId } : {}) },
    },
  }) as any;

const gates = (style: boolean, redaction: boolean) => ({
  resolvePreferredPromptTemplateId: vi.fn(async () => null),
  resolveEffectiveDnaStyleEnabled: vi.fn(async () => ({ effective: style })),
  resolveEffectiveDnaRedactionEnabled: vi.fn(async () => ({ effective: redaction })),
});

const chain = (style: Record<string, unknown>) => ({ resolveWritingStyle: vi.fn(async () => style) });

const HOUSE = {
  resolvedFrom: 'department',
  profileKind: 'house',
  profileId: 'hs-surg',
  styleText: 'Surgery voice',
  rulesText: '- Remove "ward 7"',
  rulesOnly: false,
};

describe('PreSummaryProcessor — writing style through the AC-9 tier chain (W4 A2)', () => {
  beforeEach(() => vi.clearAllMocks());

  it("walks the chain with the consultation's subject and both gates; the resolved text and rules reach assembly", async () => {
    const styles = chain(HOUSE);
    const { processor, promptAssemblyService } = createProcessor({ ...CONSULTATION }, gates(true, true), styles);

    await processor.process(job());

    expect(styles.resolveWritingStyle).toHaveBeenCalledWith(
      expect.objectContaining({ consultationId: 'consult-1', tenantId: 'tenant-1', doctorId: 'doctor-1', departmentId: 'dept-surg' }),
      { styleOn: true, redactionOn: true },
    );
    const params = promptAssemblyService.assemble.mock.calls[0][0];
    expect(params.dnaStyleText).toBe('Surgery voice');
    expect(params.dnaRedactionRulesText).toBe('- Remove "ward 7"');
    // a house style shapes the note without naming a doctor report
    expect(params.dnaStyleId).toBeUndefined();
  });

  it("ignores the caller's dnaStyleId: the chain chooses (assembly, TEXT payload and the stored item)", async () => {
    const styles = chain({ ...HOUSE, resolvedFrom: 'doctor', profileKind: 'doctor', profileId: 'rep-surg' });
    const { processor, promptAssemblyService, httpService, contextItemRepository } = createProcessor({ ...CONSULTATION }, gates(true, false), styles);

    await processor.process(job('rep-caller-picked'));

    expect(promptAssemblyService.assemble.mock.calls[0][0].dnaStyleId).toBe('rep-surg');
    expect(JSON.stringify(httpService.axiosRef.post.mock.calls[0][1])).not.toContain('rep-caller-picked');
    expect(contextItemRepository.create.mock.calls[0][0].dnaWritingStyleId ?? null).not.toBe('rep-caller-picked');
  });

  it('OD-13 S4 — rules only: no style text reaches the prompt, the rules do', async () => {
    const styles = chain({ ...HOUSE, styleText: null, rulesOnly: true });
    const { processor, promptAssemblyService } = createProcessor({ ...CONSULTATION }, gates(false, true), styles);

    await processor.process(job('rep-caller-picked'));

    const params = promptAssemblyService.assemble.mock.calls[0][0];
    expect(params.dnaStyleText).toBeUndefined();
    expect(params.dnaStyleId).toBeUndefined();
    expect(params.dnaRedactionRulesText).toBe('- Remove "ward 7"');
  });

  it('nothing resolved ⇒ no style, no rules, no id', async () => {
    const styles = chain({ resolvedFrom: 'none', profileKind: null, profileId: null, styleText: null, rulesText: null, rulesOnly: false });
    const { processor, promptAssemblyService } = createProcessor({ ...CONSULTATION }, gates(true, true), styles);

    await processor.process(job('rep-caller-picked'));

    const params = promptAssemblyService.assemble.mock.calls[0][0];
    expect([params.dnaStyleId, params.dnaStyleText, params.dnaRedactionRulesText]).toEqual([undefined, undefined, undefined]);
  });
});

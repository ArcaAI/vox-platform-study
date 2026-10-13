/**
 * The pre-summary prompt carries its history the way the finalizer does, and fits the same
 * per-call budget as a live flush (`agentic.context.realtimePrompt.maxTokens`).
 *
 * The pre-summary ran at every encounter start beside the first live flushes, each carrying the
 * client's 12.4 KB prior-visit history raw and undated-as-history. On the 2026-10-13 cluster run
 * three of them plus three live flushes overflowed LM Studio's shared context.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { HISTORY_LABEL_PREFIX, REPEATED_HISTORY_MARKER } from '../../note-composition/prompt-hygiene';

const PLAIN_BODY = 'Summarise the prior records for the clinician.';

const body = (text: string, times: number) => `${text} `.repeat(times).trim();
const VISIT_NEW = `2026-03-03 · NEPHROLOGY · Dr. A · PATIENT CASE SHEET\nChief Complaints\n\n${body('Routine check for chronic kidney disease Stage 2.', 40)}`;
const VISIT_OLD = `2024-01-02 · CARDIOLOGY · Dr. C · PATIENT CASE SHEET\nChief Complaints\n\n${body('Follow-up for hypertension; ECG normal sinus rhythm.', 40)}`;
const PREVIOUS_VISITS = `${VISIT_NEW}\n\n${VISIT_OLD}`;
const CASE_NOTE = 'Clinic case note: patient reports dizziness on standing.';

const mockPromptResolutionService = { resolve: vi.fn() };
const mockPromptTemplateRepository = { findById: vi.fn() };
const mockDnaWritingStyleRepository = { findById: vi.fn(), findByIdWithDecryptedFields: vi.fn() };
const mockDepartmentRepository = { findById: vi.fn() };

async function getService(budget?: number) {
  const { PromptAssemblyService } = await import('../prompt-assembly.service');
  const effectiveSettings =
    budget === undefined
      ? undefined
      : { resolveEffective: vi.fn(async (key: string) => ({ key, tier: 'global-kv', value: budget, sourceScope: 'global-kv' })) };
  return new PromptAssemblyService(
    mockPromptResolutionService as any,
    mockPromptTemplateRepository as any,
    mockDnaWritingStyleRepository as any,
    undefined, // cls
    undefined, // exemplarRetriever
    undefined, // secretsService
    mockDepartmentRepository as any,
    undefined, // contextSchemaRepository
    undefined, // contextSchemaVersionRepository
    effectiveSettings as any,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockPromptResolutionService.resolve.mockResolvedValue({
    template: 'body',
    promptId: 'template-1',
    content: PLAIN_BODY,
    resolvedFrom: 'tenant',
    resolutionTrace: { usedDefaults: [] },
  });
  mockPromptTemplateRepository.findById.mockResolvedValue({ id: 'template-1', metaData: null });
  mockDepartmentRepository.findById.mockResolvedValue({ id: 'dept-1', name: 'General Medicine' });
});

const preSummary = (overrides: Record<string, unknown> = {}) => ({
  tenantId: 'tenant-1',
  promptType: 'pre-summary' as const,
  transcript: '',
  caseNotes: [CASE_NOTE],
  conversationLanguage: 'en',
  previousVisits: PREVIOUS_VISITS,
  ...overrides,
});

describe('history hygiene on the pre-summary', () => {
  it('labels the previous visits and the same-day earlier visits as history', async () => {
    const service = await getService();

    const { userPrompt } = await service.assemble(
      preSummary({ sameDayPrequelSummary: '### Earlier visit today (09:10 IST, status CLOSED_COMPLETE)\nPlan: amlodipine.' }),
    );

    expect(userPrompt).toContain(`--- ${HISTORY_LABEL_PREFIX}PREVIOUS CASE NOTES SUMMARY ---\n${VISIT_NEW}`);
    expect(userPrompt).toContain(`--- ${HISTORY_LABEL_PREFIX}SAME-DAY EARLIER VISIT(S) ---`);
  });

  it('carries a passage repeated across the history blocks once', async () => {
    const passage = [
      'Allergies: Allopurinol (rash, 2025) — documented by the anaesthesia team before surgery.',
      'Past history: type 2 diabetes mellitus on metformin since 2019, well controlled.',
      'Surgical history: laparoscopic cholecystectomy in 2021, uneventful recovery.',
    ].join('\n');
    const service = await getService();

    const { userPrompt } = await service.assemble(
      preSummary({
        previousVisits: `${VISIT_NEW}\n${passage}`,
        sameDayPrequelSummary: `### Earlier visit today (09:10 IST, status CLOSED_COMPLETE)\n${passage}`,
      }),
    );

    expect(userPrompt.split('documented by the anaesthesia team')).toHaveLength(2);
    expect(userPrompt).toContain(REPEATED_HISTORY_MARKER);
  });

  it('drops a history line that only restates the clinic vitals the RECENT VITALS block dates', async () => {
    const service = await getService();

    const { userPrompt } = await service.assemble(
      preSummary({
        vitals: 'BP 110/60 mmHg · HR 74 bpm · recorded 2025-06-20',
        previousVisits: `${VISIT_NEW}\nRecent vital signs: BP 110/60 mmHg, HR 74 bpm`,
      }),
    );

    expect(userPrompt).not.toContain('Recent vital signs');
    expect(userPrompt).toContain('BP 110/60 mmHg · HR 74 bpm');
  });
});

describe('the pre-summary fits the realtime prompt budget', () => {
  const sizeOf = (assembled: { systemPrompt: string; userPrompt: string }) =>
    Math.ceil(Buffer.byteLength(assembled.systemPrompt, 'utf8') / 2) + Math.ceil(Buffer.byteLength(assembled.userPrompt, 'utf8') / 2);

  it('leaves a prompt that fits alone', async () => {
    const whole = await (await getService(0)).assemble(preSummary());
    const fitting = await (await getService(sizeOf(whole))).assemble(preSummary());

    expect(fitting.userPrompt).toBe(whole.userPrompt);
  });

  it('drops the oldest previous visit to fit, and never the case notes', async () => {
    const whole = await (await getService(0)).assemble(preSummary());
    const budget = sizeOf(whole) - 50;

    const fitted = await (await getService(budget)).assemble(preSummary());

    expect(sizeOf(fitted)).toBeLessThanOrEqual(budget);
    expect(fitted.userPrompt).not.toContain('CARDIOLOGY');
    expect(fitted.userPrompt).toContain('NEPHROLOGY');
    expect(fitted.userPrompt).toContain('older history record omitted to fit the prompt budget');
    expect(fitted.userPrompt).toContain(CASE_NOTE);
  });

  it('applies to the pre-summary only, not to a summary assembled the same way', async () => {
    const fitted = await (await getService(10)).assemble(preSummary({ promptType: 'revisit', transcript: 'today' }));

    expect(fitted.userPrompt).toContain('CARDIOLOGY');
  });
});

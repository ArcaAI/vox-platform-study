/**
 * BUG-063: section-order normalisation (reuses the PHI-containment test doubles).
 *
 * DNA Writing-Style PHI Containment.
 *
 * Proves the closed loop end-to-end once a DNA_ANALYSIS template carries a
 * closed-vocabulary `metaData.promptConfig.outputSchema`:
 *   1. The outgoing TEXT call binds `response_format` from that schema.
 *   2. A response that is valid JSON but violates the schema (extra property,
 *      missing required key, out-of-enum value, or an over-length string
 *      field) hard-fails the job — nothing is ever persisted.
 *   3. The persisted `styleText` is rendered deterministically from the
 *      validated fields only, never the model's raw prose.
 *   4. A doctor who has opted out cannot have a profile generated via EITHER
 *      the automatic path or an explicit `textSamples` (admin/migration) call.
 *   5. The approved-only corpus filter is unaffected by the schema fix.
 *
 * Mocks at the same boundaries as `dna-writing-style.processor.test.ts`
 * (HTTP/TEXT, repositories, job service); see that file for the base-case
 * coverage this file does not repeat.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { DnaWritingStyleProcessor } from '../dna-writing-style.processor';

// ─── A representative closed-vocabulary DNA schema (test-local — mirrors the
// shape of `DNA_OUTPUT_SCHEMA` in packages/database/.../seed/07-prompt-template.ts
// without importing across the applications → database boundary, which is
// lint-banned per `04-application-services.md`). ─────────────────────────
const DNA_TEST_SCHEMA = {
  title: 'DnaStyleProfile',
  type: 'object',
  additionalProperties: false,
  properties: {
    sentenceStructure: { type: 'string', enum: ['active', 'passive', 'mixed'] },
    verbosity: { type: 'string', enum: ['terse', 'moderate', 'verbose'] },
    listVsNarrative: { type: 'string', enum: ['list', 'narrative', 'mixed'] },
    sectionOrderPreference: { type: 'string', maxLength: 200 },
    abbreviationFrequency: { type: 'string', enum: ['low', 'medium', 'high'] },
    toneFormality: { type: 'string', enum: ['casual', 'neutral', 'formal'] },
    confidenceScores: { type: 'object', additionalProperties: { type: 'number', minimum: 0, maximum: 1 } },
  },
  required: [
    'sentenceStructure',
    'verbosity',
    'listVsNarrative',
    'sectionOrderPreference',
    'abbreviationFrequency',
    'toneFormality',
    'confidenceScores',
  ],
};

const VALID_PROFILE = {
  sentenceStructure: 'active',
  verbosity: 'terse',
  listVsNarrative: 'narrative',
  sectionOrderPreference: 'Subjective, Objective, Assessment, Plan',
  abbreviationFrequency: 'high',
  toneFormality: 'formal',
  confidenceScores: { sentenceStructure: 0.9 },
};

// ─── Mock Factories (mirrors dna-writing-style.processor.test.ts) ─────────

const createMockJobService = () => ({
  notifyProgress: vi.fn(),
  notifyComplete: vi.fn(),
  notifyFailed: vi.fn(),
});

const createMockContextItemRepository = () => ({ findFinalSummariesByDoctor: vi.fn() });
const createMockContextItemVersionRepository = () => ({ getVersionsByChangeReason: vi.fn() });
const createMockDnaReportRepository = () => ({ findLatestForDoctor: vi.fn(), create: vi.fn(), update: vi.fn() });
const createMockDnaVersionRepository = () => ({ create: vi.fn() });
const createMockDnaUsageRecordRepository = () => ({ create: vi.fn() });
const createMockPromptUsageRecordRepository = () => ({ create: vi.fn() });
const createMockPromptManagementService = () => ({ listPromptTemplates: vi.fn() });
const createMockPromptTemplateRepository = () => ({ findById: vi.fn() });
const createMockHttpService = () => ({ axiosRef: { post: vi.fn() } });
const createMockConfigService = () => ({ get: vi.fn().mockReturnValue('http://localhost:8862') });
const createMockClsService = () => ({
  get: vi.fn(),
  set: vi.fn(),
  run: vi.fn(<T>(fn: () => T): T => fn()),
});
const createMockJobMetrics = () => ({
  recordJobStart: vi.fn().mockReturnValue(vi.fn().mockReturnValue(5.0)),
  recordJobComplete: vi.fn(),
  recordJobFailed: vi.fn(),
  recordWaitingDuration: vi.fn(),
  recordTextCallDuration: vi.fn(),
});
const createMockAppSettingsService = () => ({
  getValueWithDefault: vi.fn(<T>(_key: string, defaultValue: T): T => defaultValue),
});
const createMockConfigResolver = () => ({
  resolveEffectiveDnaStyleEnabled: vi.fn().mockResolvedValue({ effective: true, tenantEnabled: true, doctorToggle: null }),
});

vi.mock('@arcaai/domains', async () => {
  const actual = await vi.importActual('@arcaai/domains');
  return {
    ...actual,
    DnaWritingStyleReportFactory: {
      CreateDnaWritingStyleReport: vi.fn((data: Record<string, unknown>) => ({
        ...data,
        id: 'new-report-id',
        createdAt: new Date(),
        updatedAt: new Date(),
      })),
    },
    DnaWritingStyleVersionFactory: {
      CreateDnaWritingStyleVersion: vi.fn((data: Record<string, unknown>) => ({ ...data, id: 'new-version-id', createdAt: new Date() })),
    },
    DnaUsageRecordFactory: {
      CreateDnaUsageRecord: vi.fn((data: Record<string, unknown>) => ({ ...data, id: 'new-usage-id', createdAt: new Date() })),
    },
    PromptUsageRecordFactory: {
      CreatePromptUsageRecord: vi.fn((data: Record<string, unknown>) => ({ ...data, id: 'new-prompt-usage-id', createdAt: new Date() })),
    },
  };
});

const createMockJob = (overrides: Record<string, unknown> = {}) => ({
  data: {
    jobId: overrides.jobId ?? 'job-1',
    doctorId: overrides.doctorId ?? 'doctor-1',
    tenantId: overrides.tenantId ?? 'tenant-1',
    userId: overrides.userId ?? 'user-1',
    textSamples: overrides.textSamples ?? undefined,
  },
  id: overrides.jobId ?? 'job-1',
  progress: 0,
  timestamp: Date.now(),
  updateProgress: vi.fn().mockResolvedValue(undefined),
});

const createAxiosTextResponse = (content: string) => ({
  data: {
    task_id: 'task-text-1',
    status: 'completed' as const,
    content,
    provider: 'openai',
    model: 'gpt-4',
    usage: { prompt_tokens: 500, completion_tokens: 200, total_tokens: 700 },
    latency_ms: 3200,
    finish_reason: 'stop' as const,
    created_at: '2026-02-18T10:00:00Z',
  },
});

describe('DnaWritingStyleProcessor — BUG-063 section order', () => {
  let mockJobService: ReturnType<typeof createMockJobService>;
  let mockAppSettings: ReturnType<typeof createMockAppSettingsService>;
  let mockContextItemRepo: ReturnType<typeof createMockContextItemRepository>;
  let mockDnaReportRepo: ReturnType<typeof createMockDnaReportRepository>;
  let mockDnaVersionRepo: ReturnType<typeof createMockDnaVersionRepository>;
  let mockDnaUsageRepo: ReturnType<typeof createMockDnaUsageRecordRepository>;
  let mockPromptUsageRepo: ReturnType<typeof createMockPromptUsageRecordRepository>;
  let mockPromptService: ReturnType<typeof createMockPromptManagementService>;
  let mockPromptTemplateRepo: ReturnType<typeof createMockPromptTemplateRepository>;
  let mockHttpService: ReturnType<typeof createMockHttpService>;
  let mockConfigService: ReturnType<typeof createMockConfigService>;
  let mockJobMetrics: ReturnType<typeof createMockJobMetrics>;
  let mockClsService: ReturnType<typeof createMockClsService>;
  let mockContextItemVersionRepo: ReturnType<typeof createMockContextItemVersionRepository>;
  let mockHarnessPolicyService: { resolveTextSelection: ReturnType<typeof vi.fn> };
  let mockConfigResolver: ReturnType<typeof createMockConfigResolver>;

  const buildProcessor = () =>
    new DnaWritingStyleProcessor(
      mockJobService as never,
      mockAppSettings as never,
      mockContextItemRepo as never,
      mockContextItemVersionRepo as never,
      mockDnaReportRepo as never,
      mockDnaVersionRepo as never,
      mockDnaUsageRepo as never,
      mockPromptUsageRepo as never,
      mockPromptService as never,
      mockHttpService as never,
      mockConfigService as never,
      mockJobMetrics as never,
      mockClsService as never,
      undefined, // secretsService
      mockHarnessPolicyService as never,
      mockConfigResolver as never,
      mockPromptTemplateRepo as never,
      // (re-opened): `IPhiRedactor` is a REQUIRED dependency now — an
      // absent redactor aborts the job rather than posting the raw
      // cross-patient corpus to TEXT. Pass-through double keeps this file's
      // assertions byte-identical.
      { redact: vi.fn(async (text: string) => text) } as never,
    );

  const primeTemplateWithSchema = () => {
    mockPromptService.listPromptTemplates.mockResolvedValue([
      { id: 'dna-tpl-schema', content: 'Analyze.', category: 'DNA_ANALYSIS', currentVersionNumber: 3 },
    ]);
    mockPromptTemplateRepo.findById.mockResolvedValue({
      id: 'dna-tpl-schema',
      metaData: { promptConfig: { outputSchema: DNA_TEST_SCHEMA } },
    });
  };

  const primeStorageMocks = () => {
    mockDnaReportRepo.findLatestForDoctor.mockResolvedValue(null);
    mockDnaReportRepo.create.mockResolvedValue({ id: 'new-report-id', createdAt: new Date(), updatedAt: new Date() });
    mockDnaVersionRepo.create.mockResolvedValue({});
    mockDnaUsageRepo.create.mockResolvedValue({});
    mockPromptUsageRepo.create.mockResolvedValue({});
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockJobService = createMockJobService();
    mockAppSettings = createMockAppSettingsService();
    mockContextItemRepo = createMockContextItemRepository();
    mockDnaReportRepo = createMockDnaReportRepository();
    mockDnaVersionRepo = createMockDnaVersionRepository();
    mockDnaUsageRepo = createMockDnaUsageRecordRepository();
    mockPromptUsageRepo = createMockPromptUsageRecordRepository();
    mockPromptService = createMockPromptManagementService();
    mockPromptTemplateRepo = createMockPromptTemplateRepository();
    mockHttpService = createMockHttpService();
    mockConfigService = createMockConfigService();
    mockJobMetrics = createMockJobMetrics();
    mockClsService = createMockClsService();
    mockContextItemVersionRepo = createMockContextItemVersionRepository();
    mockContextItemVersionRepo.getVersionsByChangeReason.mockImplementation(async (contextItemId: string, changeReason: string) =>
      changeReason === 'approved' ? [{ id: 'v', contextItemId, changeReason: 'approved', versionNumber: 1 }] : [],
    );
    mockHarnessPolicyService = { resolveTextSelection: vi.fn().mockResolvedValue({ provider: 'lm-studio', model: 'resolved-medgemma' }) };
    mockConfigResolver = createMockConfigResolver();
    primeStorageMocks();
  });

  const run = async (sectionOrderPreference: string) => {
    primeTemplateWithSchema();
    mockHttpService.axiosRef.post.mockResolvedValue(createAxiosTextResponse(JSON.stringify({ ...VALID_PROFILE, sectionOrderPreference })));
    await buildProcessor().process(createMockJob({ textSamples: ['sample'] }) as never);
    return mockDnaReportRepo.create.mock.calls[0][0] as { reportData: { sectionOrderPreference: string }; styleText: string };
  };

  it('drops an unbalanced trailing "(" fragment instead of rendering "(."', async () => {
    const saved = await run('Vitals, Symptoms, Labs, Assessment, Plan. Data is condensed, using arrows or trends (');
    expect(saved.styleText).not.toMatch(/\(\./);
    expect(saved.styleText).not.toContain('(');
    expect(saved.reportData.sectionOrderPreference).toBe('Vitals, Symptoms, Labs, Assessment, Plan');
  });

  it('strips a parenthetical aside and arrows into a comma-separated heading list', async () => {
    const saved = await run('Clinical Note -> Physical Exam/Labs -> Care Coordination & Plan (or vice versa depending on focus)');
    expect(saved.reportData.sectionOrderPreference).toBe('Clinical Note, Physical Exam/Labs, Care Coordination & Plan');
  });

  it('strips leaked markup characters from headings', async () => {
    const saved = await run('**Subjective**, `Objective`, | Assessment |, # Plan');
    expect(saved.reportData.sectionOrderPreference).toBe('Subjective, Objective, Assessment, Plan');
  });

  it('stores an empty section order, without failing the report, when no usable heading remains', async () => {
    const saved = await run('(a parenthetical only)');
    expect(saved.reportData.sectionOrderPreference).toBe('');
    expect(saved.styleText).not.toContain('Preferred section order');
  });

  it('keeps lowercase headings as written', async () => {
    const saved = await run('subjective, objective, assessment, plan');
    expect(saved.reportData.sectionOrderPreference).toBe('subjective, objective, assessment, plan');
  });

  it('keeps non-Latin-script headings (Malayalam)', async () => {
    const value = 'ആമുഖം, പരിശോധന, രോഗനിർണയം, ചികിത്സ';
    const saved = await run(value);
    expect(saved.reportData.sectionOrderPreference).toBe(value);
  });

  // OD-7 (owner, 2026-11-06) replaces the 2026-10-31 "keep every heading" expectation: at exactly the
  // cap a cut list and a complete list look the same, and losing one heading is the safer error.
  it('drops the last heading of a clean list that is exactly 200 characters long (OD-7 accepted cost)', async () => {
    const heads = ['Subjective', 'Objective', 'Assessment', 'Plan', 'Disposition', 'Follow Up', 'Patient Education'];
    let value = heads.join(', ');
    let i = 0;
    while (value.length < 200) value += `, H${i++}`;
    value = value.slice(0, 200);
    expect(value.length).toBe(200);
    // make the cut land on a heading boundary: pad the final heading to reach exactly 200
    const parts = value.split(', ');
    const last = parts.pop() as string;
    const clean = [...parts, last.padEnd(200 - parts.join(', ').length - 2, 'x')].join(', ');
    expect(clean.length).toBe(200);
    const saved = await run(clean);
    expect(saved.reportData.sectionOrderPreference).toBe(parts.join(', '));
  });

  it('drops the partial last heading of a list cut exactly at the cap', async () => {
    const complete = Array.from({ length: 17 }, (_, i) => `Heading ${i}`).join(', ');
    const value = `${complete}, Follow`;
    expect(value.length).toBe(200);
    const saved = await run(value);
    expect(saved.reportData.sectionOrderPreference).toBe(complete);
  });

  it('keeps the last complete heading when a comma-joined clause runs into the cap', async () => {
    const value = 'Vitals, Labs, Plan, the physician then condenses the data using arrows and trends '.padEnd(200, 'z');
    expect(value.length).toBe(200);
    const saved = await run(value);
    expect(saved.reportData.sectionOrderPreference).toBe('Vitals, Labs, Plan');
  });

  it('keeps a list that ends one character below the cap whole', async () => {
    const complete = Array.from({ length: 17 }, (_, i) => `Heading ${i}`).join(', ');
    const value = `${complete}, Follo`;
    expect(value.length).toBe(199);
    const saved = await run(value);
    expect(saved.reportData.sectionOrderPreference).toBe(value);
  });

  describe('values quoted in issue #63, each exactly 200 characters', () => {
    it('V1: keeps the arrow list and drops the asides and the trailing sentence', async () => {
      const value =
        'Subjective -> Objective (Vitals/Labs) -> Trend Commentary -> Assessment -> Plan (Numbered list with specific dosing details). This follows a standard SOAP format but prioritizes the clinical narrative';
      expect(value.length).toBe(200);
      const saved = await run(value);
      expect(saved.reportData.sectionOrderPreference).toBe('Subjective, Objective, Trend Commentary, Assessment, Plan');
    });

    it('V2: keeps the arrow list before the aside, ignoring the comma inside the aside', async () => {
      const value =
        "Clinical Note -> Physical Exam/Labs -> Care Coordination & Plan (or vice versa depending on the note's primary focus, but generally structured clinical flow). Focus is on presenting data followed by a";
      expect(value.length).toBe(200);
      const saved = await run(value);
      expect(saved.reportData.sectionOrderPreference).toBe('Clinical Note, Physical Exam/Labs, Care Coordination & Plan');
      expect(saved.styleText).not.toContain('followed by a');
    });

    it('V3: takes the headings from the parentheses, keeps the last one, and leaks no "(."', async () => {
      const value =
        'structured (Vitals -> Symptoms/Review -> Labs -> Assessment/Plan). Uses clear headings for A/P sections with numbered lists within them. Data presentation is highly condensed, using arrows or trends (';
      expect(value.length).toBe(200);
      const saved = await run(value);
      expect(saved.reportData.sectionOrderPreference).toBe('Vitals, Symptoms/Review, Labs, Assessment/Plan');
      expect(saved.styleText).toContain('Preferred section order: Vitals, Symptoms/Review, Labs, Assessment/Plan.');
      expect(saved.styleText).not.toMatch(/\(\.|structured\./);
    });
  });

  describe('heading list inside parentheses', () => {
    it('passes parenthesis contents through the same heading filter (PHI containment)', async () => {
      const saved = await run('structured (12 Jan -> the treating consultant reviewed this case at the clinic today -> Labs -> Plan)');
      expect(saved.reportData.sectionOrderPreference).toBe('Labs, Plan');
    });

    it('does not use parenthesis contents when the text before them is already a list', async () => {
      const saved = await run('Subjective, Objective (Vitals, Labs), Plan');
      expect(saved.reportData.sectionOrderPreference).toBe('Subjective, Objective, Plan');
    });

    it('does not use parenthesis contents that are not a list', async () => {
      const saved = await run('Structured Flow (mostly chronological)');
      expect(saved.reportData.sectionOrderPreference).toBe('Structured Flow');
    });

    it('drops the partial last heading of a parenthesised list the cap cut before ")"', async () => {
      const headings = Array.from({ length: 12 }, (_, i) => `Heading ${i}`);
      const value = `structured (${headings.join(' -> ')} -> Follow Up Instr`.padEnd(200, 'z');
      expect(value.length).toBe(200);
      const saved = await run(value);
      expect(saved.reportData.sectionOrderPreference).toBe(headings.join(', '));
    });
  });

  it('drops the half-written last heading when a sentence runs into the 200-character cap', async () => {
    const value = ('Vitals, Symptoms, Labs. ' + 'The physician condenses data using arrows, trends and shorthand, followed by a short Assess')
      .slice(0, 200)
      .padEnd(200, 'z');
    expect(value.length).toBe(200);
    const saved = await run(value);
    expect(saved.reportData.sectionOrderPreference).toBe('Vitals, Symptoms, Labs');
  });
});

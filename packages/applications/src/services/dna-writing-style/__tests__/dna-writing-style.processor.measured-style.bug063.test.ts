/**
 * BUG-063 (OD-4, OD-5, OD-6): measured values reach the report whatever the model said.
 * Every note below is synthetic. The stubbed model always answers `high`, as it did in the issue.
 */
import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DnaWritingStyleProcessor } from '../dna-writing-style.processor';

vi.mock('@arcaai/domains', async () => {
  const actual = await vi.importActual('@arcaai/domains');
  const withId =
    (id: string) =>
    (data: Record<string, unknown>): Record<string, unknown> => ({ ...data, id });
  return {
    ...actual,
    DnaWritingStyleReportFactory: { CreateDnaWritingStyleReport: vi.fn(withId('report')) },
    DnaWritingStyleVersionFactory: { CreateDnaWritingStyleVersion: vi.fn(withId('version')) },
    DnaUsageRecordFactory: { CreateDnaUsageRecord: vi.fn(withId('usage')) },
    PromptUsageRecordFactory: { CreatePromptUsageRecord: vi.fn(withId('prompt-usage')) },
  };
});

const CLOSED_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    sentenceStructure: { type: 'string', enum: ['active', 'passive', 'mixed'] },
    abbreviationFrequency: { type: 'string', enum: ['low', 'medium', 'high'] },
    toneFormality: { type: 'string', enum: ['casual', 'neutral', 'formal'] },
  },
  required: ['sentenceStructure', 'abbreviationFrequency', 'toneFormality'],
};
const MODEL_ANSWER = { sentenceStructure: 'mixed', abbreviationFrequency: 'high', toneFormality: 'formal' };

const CONFIGURED: Record<string, unknown> = {
  'dna-style.abbreviation-terms': ['BP', 'HR', 'SOB', 'Hx', 'Dx', 'Rx', 'pt', 'c/o', 'PRN'],
  'dna-style.abbreviation-medium-at': 2,
  'dna-style.abbreviation-high-at': 8,
  'dna-style.abbreviation-min-words': 20,
  'dna-style.lab-terms': ['Hb', 'WBC', 'Na', 'Creatinine'],
  'dna-style.lab-slash-min-count': 2,
};
const UNSET: Record<string, unknown> = { ...CONFIGURED, 'dna-style.abbreviation-terms': [], 'dna-style.lab-terms': [] };

const PROSE =
  'The patient came to the clinic this morning and described three days of worsening breathlessness on exertion. ' +
  'She has no fever and no chest pain, and she has been taking her usual medicines as prescribed by her family doctor.';
const V1_TABULAR = `Pt c/o SOB, Hx of asthma, Dx stable.\n\n| Test | Day 1 | Day 2 |\n|---|---|---|\n| Hb | 12.1 | 11.8 |\n| WBC | 8.4 | 9.0 |\n\n${PROSE}`;
const V3_EXECUTIVE = `1. Dyspnoea, improving.\n- Na/K/Cl 138/4.1/102, then 140/4.3/104.\n- Hb/WBC/Plt 12.1/8.4/220.\n${PROSE}`;

describe('DnaWritingStyleProcessor: BUG-063 measured style', () => {
  const notifications = { notifyProgress: vi.fn(), notifyComplete: vi.fn(), notifyFailed: vi.fn() };
  const reportCreate = vi.fn();
  const post = vi.fn();
  const redact = vi.fn(async (text: string) => text);
  const contextItems = { findFinalSummariesByDoctor: vi.fn() };
  const versions = { getVersionsByChangeReason: vi.fn() };
  let settings: Record<string, unknown>;
  const tenantResolve = vi.fn((key: string, _tenantId: string | null) => ({ key, value: settings[key], source: 'platform' }));

  const buildProcessor = (): DnaWritingStyleProcessor =>
    new DnaWritingStyleProcessor(
      notifications as never,
      { getValueWithDefault: vi.fn(<T>(_key: string, fallback: T): T => fallback) } as never,
      contextItems as never,
      versions as never,
      { findLatestForDoctor: vi.fn().mockResolvedValue(null), create: reportCreate, update: vi.fn() } as never,
      { create: vi.fn().mockResolvedValue({}) } as never,
      { create: vi.fn().mockResolvedValue({}) } as never,
      { create: vi.fn().mockResolvedValue({}) } as never,
      { listPromptTemplates: vi.fn().mockResolvedValue([{ id: 'tenant-tpl', content: 'Analyze.', currentVersionNumber: 1 }]) } as never,
      { axiosRef: { post } } as never,
      { get: vi.fn().mockReturnValue('http://localhost:8862') } as never,
      {
        recordJobStart: vi.fn().mockReturnValue(vi.fn().mockReturnValue(1)),
        recordJobComplete: vi.fn(),
        recordJobFailed: vi.fn(),
        recordWaitingDuration: vi.fn(),
        recordTextCallDuration: vi.fn(),
      } as never,
      { get: vi.fn(), set: vi.fn(), run: vi.fn(<T>(fn: () => T): T => fn()) } as never,
      undefined,
      { resolveTextSelection: vi.fn().mockResolvedValue({ provider: 'lm-studio', model: 'm' }) } as never,
      { resolveEffectiveDnaStyleEnabled: vi.fn().mockResolvedValue({ effective: true }) } as never,
      { findById: vi.fn().mockResolvedValue({ metaData: { promptConfig: { outputSchema: CLOSED_SCHEMA } } }) } as never,
      { redact } as never,
      undefined, // textRequestEnrichment
      undefined, // agentRepository
      undefined, // agentResolver
      undefined, // textAgents
      undefined, // databaseService
      undefined, // usageLedgerService
      undefined, // computeDevice
      undefined, // unitOfWorkService
      undefined, // metrics
      undefined, // tenantLock
      undefined, // sampleRepository
      { resolve: tenantResolve } as never,
    );

  const job = (data: Record<string, unknown>): never =>
    ({
      data: { jobId: 'job-1', doctorId: 'doctor-1', tenantId: 'tenant-1', userId: 'user-1', ...data },
      id: 'job-1',
      timestamp: Date.now(),
      updateProgress: vi.fn().mockResolvedValue(undefined),
    }) as never;

  const generate = (textSamples: string[]) => buildProcessor().process(job({ textSamples }));

  beforeEach(() => {
    vi.clearAllMocks();
    settings = CONFIGURED;
    reportCreate.mockResolvedValue({ id: 'report' });
    post.mockResolvedValue({ data: { content: JSON.stringify(MODEL_ANSWER) } });
    redact.mockImplementation(async (text: string) => text);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('AC-1: V2 narrative notes report low whatever the model returned', async () => {
    const result = await generate([PROSE, PROSE]);
    expect(result.reportData.abbreviationFrequency).toBe('low');
    expect(result.styleText).toContain('Abbreviation frequency: low.');
    expect(result.styleText).not.toContain('Lab Representation');
  });

  it('AC-2: V1 renders the Markdown table token', async () => {
    const result = await generate([V1_TABULAR]);
    expect(result.reportData.labRepresentation).toBe('markdown_table');
    expect(result.styleText).toContain('Abbreviation frequency: medium. Lab Representation: Markdown Table. Tone: formal.');
  });

  it('AC-3: V3 renders the inline slash token', async () => {
    const result = await generate([V3_EXECUTIVE]);
    expect(result.reportData.labRepresentation).toBe('inline_slash');
    expect(result.styleText).toContain('Lab Representation: Inline Slash Notation.');
  });

  it('AC-4: a closed tenant schema without the field neither rejects nor drops the measured value', async () => {
    const result = await generate([V1_TABULAR]);
    expect(CLOSED_SCHEMA.properties).not.toHaveProperty('labRepresentation');
    expect(notifications.notifyFailed).not.toHaveBeenCalled();
    expect(reportCreate.mock.calls[0]![0]).toMatchObject({ reportData: expect.objectContaining({ labRepresentation: 'markdown_table' }) });
    expect(result.styleText).toContain('Lab Representation: Markdown Table.');
  });

  it('AC-5: measures the text before redaction, and only enum values come out', async () => {
    redact.mockResolvedValue('[REDACTED]');
    const logged = [
      vi.spyOn(Logger.prototype, 'log'),
      vi.spyOn(Logger.prototype, 'warn'),
      vi.spyOn(Logger.prototype, 'error'),
      vi.spyOn(Logger.prototype, 'debug'),
    ];
    const sentinel = 'Zebulon-Quartermaine';
    const result = await generate([`${V1_TABULAR}\n${sentinel} 555-0100`]);

    expect(result.reportData.labRepresentation).toBe('markdown_table');
    expect(post.mock.calls[0]![1].prompt).toBe('[REDACTED]');
    const everything = JSON.stringify([result, reportCreate.mock.calls, logged.map((spy) => spy.mock.calls)]);
    expect(everything).not.toContain(sentinel);
    expect(everything).not.toContain('12.1');
    expect(Object.keys(result.reportData).sort()).toEqual(['abbreviationFrequency', 'labRepresentation', 'sentenceStructure', 'toneFormality']);
  });

  it('AC-5: AI DRAFT wording is not counted as the doctor writing', async () => {
    const draft = `Pt c/o SOB BP HR Hx Dx Rx PRN pt c/o SOB BP HR. ${'BP HR SOB '.repeat(30)}\n| Hb | 1 |\n|---|---|`;
    contextItems.findFinalSummariesByDoctor.mockResolvedValue([{ id: 'item-1', type: 'RAW_SUMMARY', content: PROSE, updatedAt: new Date() }]);
    versions.getVersionsByChangeReason.mockImplementation(async (_id: string, reason: string) =>
      reason === 'approved' ? [{ id: 'v1' }] : [{ id: 'v0', content: draft }],
    );

    const result = await buildProcessor().process(job({}));

    expect(post.mock.calls[0]![1].prompt).toContain('AI DRAFT:');
    expect(result.reportData.abbreviationFrequency).toBe('low');
    expect(result.reportData.labRepresentation).toBe('none');
  });

  it('measures ingested items without their rendered headers', async () => {
    const samples = [{ text: V1_TABULAR, writtenAt: '2026-11-01T00:00:00.000Z', kind: 'OTHER' }];
    const result = await buildProcessor().process(job({ samples }));
    expect(result.reportData.labRepresentation).toBe('markdown_table');
  });

  it('AC-6: unset word lists leave the model value and render no lab line', async () => {
    settings = UNSET;
    const result = await generate([V1_TABULAR]);
    expect(result.reportData.abbreviationFrequency).toBe('high');
    expect(result.reportData).not.toHaveProperty('labRepresentation');
    expect(result.styleText).not.toContain('Lab Representation');
  });

  it('AC-7: reads every key for the job tenant, so the tenant → SYSTEM cascade applies', async () => {
    await generate([PROSE]);
    for (const key of Object.keys(CONFIGURED)) {
      expect(tenantResolve).toHaveBeenCalledWith(key, 'tenant-1');
    }
  });
});

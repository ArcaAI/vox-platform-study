/**
 * TASK-1102 W4 (A1) — the auto-pipeline's `trigger.dna_redaction_rules` come from the AC-9 tier
 * chain (the profile the prompt uses), never from the doctor's general report directly.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ConsultationEventHandler } from '../consultation-event.handler';
import { DEFAULT_PIPELINE_CONFIG, type TranscriptionCreatedPayload } from '../consultation.events';

const TENANT = 'tenant-abc';
const HOUSE_RULE = { id: 'h1', type: 'remove', match: 'literal', pattern: 'ward 7' };

const consultation = {
  id: 'consultation-001',
  tenantId: TENANT,
  departmentId: 'dept-surg',
  doctorId: 'dr-1',
  parentConsultationId: null,
  metadata: { pipelineConfig: { autoSummaryEnabled: true } },
};

const payload = (): TranscriptionCreatedPayload => ({
  consultationId: 'consultation-001',
  tenantId: TENANT,
  timestamp: new Date().toISOString(),
  correlationId: 'corr-1',
  userId: 'dr-1',
  contextItemId: 'ctx-transcript-001',
  jobId: 'stt-job-001',
  wordCount: 10,
  transcriptionSource: 'streaming',
});

describe('ConsultationEventHandler — DNA redaction rules through the tier chain (W4 A1)', () => {
  let noteGeneration: { generate: ReturnType<typeof vi.fn>; resolveConfig: ReturnType<typeof vi.fn> };
  let dnaReports: {
    findLatestForDoctor: ReturnType<typeof vi.fn>;
    findByIdOrNull: ReturnType<typeof vi.fn>;
    decryptFieldsFromEntity: ReturnType<typeof vi.fn>;
  };
  let houseStyles: { findByIdOrNull: ReturnType<typeof vi.fn> };
  let writingStyles: { resolveWritingStyle: ReturnType<typeof vi.fn> };
  let configResolver: Record<string, ReturnType<typeof vi.fn>>;

  const build = (wired = true) =>
    new ConsultationEventHandler(
      { findById: vi.fn(async () => consultation) } as never,
      { emit: vi.fn() } as never,
      { run: vi.fn((...args: unknown[]) => (args[args.length - 1] as () => unknown)()), set: vi.fn(), get: vi.fn() } as never,
      noteGeneration as never,
      {
        findById: vi.fn(async () => ({ id: 'ctx-transcript-001', content: 'hello' })),
        findTranscripts: vi.fn(async () => []),
        findByType: vi.fn(async () => []),
      } as never,
      configResolver as never,
      dnaReports as never,
      undefined, // secretsService (house rows carry plaintext in this fixture)
      undefined, // contextItemVersionRepository
      undefined, // workflowDispatch
      undefined, // lifecycleGate
      wired ? (writingStyles as never) : undefined,
      houseStyles as never,
    );

  beforeEach(() => {
    noteGeneration = {
      generate: vi.fn(async () => ({ generator: 'harness', harnessJobId: 'h-1' })),
      resolveConfig: vi.fn(async () => ({ ...DEFAULT_PIPELINE_CONFIG, autoSummaryEnabled: true })),
    };
    dnaReports = {
      findLatestForDoctor: vi.fn(async () => ({ id: 'rep-general', tenantId: TENANT })),
      findByIdOrNull: vi.fn(),
      decryptFieldsFromEntity: vi.fn(),
    };
    houseStyles = { findByIdOrNull: vi.fn(async (id: string) => ({ id, tenantId: TENANT, redactionRules: { rules: [HOUSE_RULE] } })) };
    writingStyles = {
      resolveWritingStyle: vi.fn(async () => ({
        resolvedFrom: 'department',
        profileKind: 'house',
        profileId: 'hs-surg',
        styleText: 'Surgery voice',
        rulesText: '- Remove "ward 7"',
        rulesOnly: false,
      })),
    };
    configResolver = {
      resolvePreferredPromptTemplateId: vi.fn(async () => null),
      resolveEffectiveDnaStyleEnabled: vi.fn(async () => ({ effective: true })),
      resolveEffectiveDnaRedactionEnabled: vi.fn(async () => ({ effective: true })),
    };
  });

  it("threads the RESOLVED profile's rules (a department house style), not the doctor's general report", async () => {
    await build().handleTranscriptionCreated(payload());

    expect(writingStyles.resolveWritingStyle).toHaveBeenCalledWith(
      expect.objectContaining({ consultationId: 'consultation-001', tenantId: TENANT, doctorId: 'dr-1', departmentId: 'dept-surg' }),
      { styleOn: true, redactionOn: true },
    );
    expect(houseStyles.findByIdOrNull).toHaveBeenCalledWith('hs-surg');
    expect(dnaReports.findLatestForDoctor).not.toHaveBeenCalled();
    expect(noteGeneration.generate.mock.calls[0][1].redactionRules).toEqual([HOUSE_RULE]);
  });

  it('resolver unwired ⇒ the pre-1102 path is kept', async () => {
    await build(false).handleTranscriptionCreated(payload());

    expect(writingStyles.resolveWritingStyle).not.toHaveBeenCalled();
    expect(noteGeneration.generate).toHaveBeenCalledTimes(1);
  });
});

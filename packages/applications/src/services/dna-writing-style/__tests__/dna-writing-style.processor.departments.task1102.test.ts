/**
 * TASK-1102 (W0 Q1, OD-9) — the processor writes a DEPARTMENT profile when the job names one,
 * and demotes the owner's previous latest report in the SAME transaction that creates the new
 * one, so an owner never ends with two latest profiles (or none) — the partial unique index on
 * `(tenantId, doctorId, COALESCE(departmentId,''))` would otherwise refuse the create.
 *
 * Harness copied from `dna-writing-style.processor.usage.task974.test.ts`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentTask, DnaWritingStyleReportFactory, SYSTEM_TENANT_ID } from '@arcaai/domains';
import { DnaWritingStyleProcessor } from '../dna-writing-style.processor';
import { DNA_WRITING_STYLE_ANALYST_SLUG } from '../../agent/platform-hidden-agents';
import { TextRequestEnrichmentService } from '../../text-request/text-request-enrichment.service';

const TENANT = 'tenant-1';
const DOCTOR = 'doctor-1';
const JOB_ID = 'dna-job-1';
const TX = { __brand: 'tx' } as unknown as never;

vi.mock('@arcaai/domains', async () => {
  const actual = await vi.importActual('@arcaai/domains');
  const stamp = (data: Record<string, unknown>, id: string) => ({ ...data, id, createdAt: new Date(), updatedAt: new Date() });
  return {
    ...actual,
    DnaWritingStyleReportFactory: {
      CreateDnaWritingStyleReport: vi.fn((d: Record<string, unknown>) => ({ ...stamp(d, 'report-1'), isLatest: true, currentVersionNumber: 1 })),
    },
    DnaWritingStyleVersionFactory: { CreateDnaWritingStyleVersion: vi.fn((d: Record<string, unknown>) => stamp(d, 'version-1')) },
    DnaUsageRecordFactory: { CreateDnaUsageRecord: vi.fn((d: Record<string, unknown>) => stamp(d, 'usage-1')) },
    PromptUsageRecordFactory: { CreatePromptUsageRecord: vi.fn((d: Record<string, unknown>) => stamp(d, 'prompt-usage-1')) },
  };
});

const DNA_PROFILE = {
  sentenceStructure: 'active',
  verbosity: 'terse',
  listVsNarrative: 'list',
  sectionOrderPreference: 'Subjective, Objective',
  abbreviationFrequency: 'high',
  toneFormality: 'neutral',
  confidenceScores: { verbosity: 0.9 },
};

const DNA_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: [
    'sentenceStructure',
    'verbosity',
    'listVsNarrative',
    'sectionOrderPreference',
    'abbreviationFrequency',
    'toneFormality',
    'confidenceScores',
  ],
  properties: {
    sentenceStructure: { type: 'string', enum: ['active', 'passive', 'mixed'] },
    verbosity: { type: 'string', enum: ['terse', 'moderate', 'verbose'] },
    listVsNarrative: { type: 'string', enum: ['list', 'narrative', 'mixed'] },
    sectionOrderPreference: { type: 'string', maxLength: 200 },
    abbreviationFrequency: { type: 'string', enum: ['low', 'medium', 'high'] },
    toneFormality: { type: 'string', enum: ['casual', 'neutral', 'formal'] },
    confidenceScores: { type: 'object' },
  },
};

/** What TEXT reports for the analyst's own call — a self-hosted engine, so a device applies. */
function usageDetail(overrides: Record<string, unknown> = {}) {
  return {
    task_id: 'text-task-1',
    provider: 'lm-studio',
    model: 'gemma-4-e2b-it-qat',
    endpoint_kind: 'lmstudio.chat',
    interrupted: false,
    byok: false,
    occurred_at: '2026-09-15T10:00:00.000Z',
    prompt_tokens: 12_000,
    completion_tokens: 400,
    total_ms: 42_000,
    raw: { prompt_tokens: 12_000, completion_tokens: 400 },
    ...overrides,
  };
}

/** The guard TEXT forwarded — its OWN engine, which is why it resolves its own device. */
const GUARDRAIL_USAGE = {
  task_id: 'text-guard-1',
  provider: 'ollama',
  model: 'granite-guardian',
  endpoint_kind: 'openai.chat',
  interrupted: false,
  byok: false,
  occurred_at: '2026-09-15T09:59:58.000Z',
  prompt_tokens: 900,
  completion_tokens: 6,
  total_ms: 800,
  raw: { prompt_tokens: 900, completion_tokens: 6 },
};

function makeCls() {
  const store: Record<string, unknown> = {};
  return {
    store,
    get: vi.fn((key: string) => store[key]),
    set: vi.fn((key: string, value: unknown) => {
      store[key] = value;
    }),
    run: vi.fn((optionsOrWork: unknown, maybeWork?: unknown) => {
      const work = (typeof optionsOrWork === 'function' ? optionsOrWork : maybeWork) as () => unknown;
      const snapshot = { ...store };
      const restore = () => {
        for (const key of Object.keys(store)) delete store[key];
        Object.assign(store, snapshot);
      };
      const result = work();
      return result instanceof Promise ? result.finally(restore) : (restore(), result);
    }),
  };
}

interface BuildOptions {
  usageDetail?: Record<string, unknown> | null;
  guardrailUsage?: Record<string, unknown> | null;
  device?: string;
  /** Wire no ledger / no unit-of-work — the legacy composition, which must stay byte-identical. */
  unmetered?: boolean;
  /** Make `recordUsage` throw, to exercise the roll-back-and-re-persist path. */
  ledgerThrows?: boolean;
  templates?: Array<Record<string, unknown>>;
  templateEntity?: Record<string, unknown> | null;
  /** Wire the unit of work but no ledger (a composition with nothing to meter). */
  ledgerless?: boolean;
  /** The owner's current latest report. */
  previous?: Record<string, unknown> | null;
}

function build(options: BuildOptions = {}) {
  const {
    usageDetail: detail = usageDetail(),
    guardrailUsage = GUARDRAIL_USAGE,
    device = 'cuda',
    unmetered = false,
    ledgerThrows = false,
    templates = [],
    templateEntity = null,
    ledgerless = false,
    previous = null,
  } = options;

  const httpService = {
    axiosRef: {
      post: vi.fn().mockResolvedValue({
        data: {
          task_id: 'text-task-1',
          status: 'completed',
          content: JSON.stringify(DNA_PROFILE),
          ...(detail ? { usage_detail: detail } : {}),
          ...(guardrailUsage ? { guardrail_usage: guardrailUsage } : {}),
        },
      }),
    },
  };

  const resolvedAgent = {
    agentId: 'sys-agent-1',
    agentVersionId: 'sys-agent-1',
    slug: DNA_WRITING_STYLE_ANALYST_SLUG,
    versionNumber: 4,
    task: AgentTask.TEXT_GENERATION,
    tenantId: SYSTEM_TENANT_ID,
    source: 'explicit',
    compiledConfig: {
      resolvedPrompt: { source: 'inline', content: 'PLATFORM DNA INSTRUCTION' },
      parameters: { generation: {} },
      outputSchema: DNA_SCHEMA,
    },
    models: [],
  };

  const dnaReportRepository = {
    findLatestForDoctor: vi.fn().mockResolvedValue(previous),
    create: vi.fn().mockResolvedValue({ id: 'report-1' }),
    update: vi.fn(async (_id: string, entity: unknown) => entity),
    encryptFieldsIntoEntity: vi.fn().mockResolvedValue(undefined),
  };
  const dnaVersionRepository = {
    create: vi.fn().mockResolvedValue({ id: 'version-1' }),
    encryptFieldsIntoEntity: vi.fn().mockResolvedValue(undefined),
  };
  const dnaUsageRecordRepository = { create: vi.fn().mockResolvedValue({ id: 'usage-1' }) };
  const promptUsageRecordRepository = { create: vi.fn().mockResolvedValue({ id: 'prompt-usage-1' }) };

  const recordUsage = ledgerThrows
    ? vi.fn().mockRejectedValue(new Error('outbox unavailable'))
    : vi.fn().mockResolvedValue({ outboxIds: ['o1'], events: 3 });
  const usageLedgerService = { recordUsage };
  const computeDevice = { resolve: vi.fn().mockResolvedValue(device) };
  const unitOfWorkService = {
    runInTransaction: vi.fn(async (work: (tx: unknown) => Promise<unknown>) => work(TX)),
  };

  const processor = new DnaWritingStyleProcessor(
    { notifyProgress: vi.fn(), notifyComplete: vi.fn(), notifyFailed: vi.fn() } as never,
    { getValueWithDefault: vi.fn(<T>(_key: string, fallback: T): T => fallback) } as never,
    { findFinalSummariesByDoctor: vi.fn() } as never,
    { getVersionsByChangeReason: vi.fn().mockResolvedValue([]) } as never,
    dnaReportRepository as never,
    dnaVersionRepository as never,
    dnaUsageRecordRepository as never,
    promptUsageRecordRepository as never,
    { listPromptTemplates: vi.fn().mockResolvedValue(templates) } as never,
    httpService as never,
    { get: vi.fn().mockReturnValue('http://text.test') } as never,
    {
      recordJobStart: vi.fn().mockReturnValue(vi.fn().mockReturnValue(5)),
      recordJobComplete: vi.fn(),
      recordJobFailed: vi.fn(),
      recordWaitingDuration: vi.fn(),
      recordTextCallDuration: vi.fn(),
    } as never,
    makeCls() as never,
    undefined, // secretsService
    { resolveTextSelection: vi.fn().mockResolvedValue({ provider: 'tenant-provider', model: 'tenant-model' }) } as never,
    undefined, // configResolver
    { findById: vi.fn().mockResolvedValue(templateEntity) } as never,
    { redact: vi.fn(async (text: string) => text) } as never,
    new TextRequestEnrichmentService({ get: vi.fn().mockReturnValue(TENANT) } as never, undefined, undefined) as never,
    {
      findPlatformHiddenBySlug: vi
        .fn()
        .mockResolvedValue({ id: 'sys-agent-1', tenantId: SYSTEM_TENANT_ID, slug: DNA_WRITING_STYLE_ANALYST_SLUG, outputSchema: DNA_SCHEMA }),
    } as never,
    { resolve: vi.fn().mockResolvedValue(resolvedAgent) } as never,
    {
      resolveFromAgent: vi.fn().mockResolvedValue({
        agent: resolvedAgent,
        primary: {
          kind: 'primary',
          agent: { slug: DNA_WRITING_STYLE_ANALYST_SLUG, versionId: 'sys-agent-1', versionNumber: 4, tenantId: SYSTEM_TENANT_ID, source: 'explicit' },
          modelSlug: 'lms-gemma-4-e2b-it-qat',
          provider: 'lm-studio',
          model: 'gemma-4-e2b-it-qat',
          resolvedPrompt: { source: 'inline', content: 'PLATFORM DNA INSTRUCTION' },
          instruction: null,
          parameters: { generation: {} },
          tools: [],
          fundingTier: 'CLOUD',
          contextSchema: null,
        },
        fallback: { autoSwitch: true, chain: [] },
      }),
    } as never,
    { baseClient: { __base: true } } as never,
    // ─── TASK-974 §9.2 — the metering seam, `@Optional()` and TRAILING ──────────────
    unmetered || ledgerless ? undefined : (usageLedgerService as never),
    unmetered || ledgerless ? undefined : (computeDevice as never),
    unmetered ? undefined : (unitOfWorkService as never),
  );

  return {
    processor,
    recordUsage,
    computeDevice,
    unitOfWorkService,
    dnaReportRepository,
    dnaVersionRepository,
    dnaUsageRecordRepository,
    promptUsageRecordRepository,
  };
}

const job = (data: Record<string, unknown> = {}) =>
  ({
    id: JOB_ID,
    timestamp: Date.now(),
    progress: 0,
    updateProgress: vi.fn(),
    data: { jobId: JOB_ID, doctorId: DOCTOR, tenantId: TENANT, userId: 'user-1', textSamples: ['Chest pain, resolved.'], origin: 'ingest', ...data },
  }) as never;

beforeEach(() => vi.clearAllMocks());

const previousReport = () => ({ id: 'report-old', tenantId: TENANT, doctorId: DOCTOR, departmentId: null, isLatest: true });

describe('TASK-1102 — department profiles', () => {
  it('a job naming a department reads and writes THAT owner', async () => {
    const { processor, dnaReportRepository } = build();

    await processor.process(job({ departmentId: 'dept-surg' }));

    expect(dnaReportRepository.findLatestForDoctor).toHaveBeenCalledWith(DOCTOR, 'dept-surg');
    expect(DnaWritingStyleReportFactory.CreateDnaWritingStyleReport).toHaveBeenCalledWith(
      expect.objectContaining({ doctorId: DOCTOR, departmentId: 'dept-surg', isLatest: true }),
    );
  });

  it('a job without a department writes the general profile', async () => {
    const { processor, dnaReportRepository } = build();

    await processor.process(job());

    expect(dnaReportRepository.findLatestForDoctor).toHaveBeenCalledWith(DOCTOR, null);
    expect(DnaWritingStyleReportFactory.CreateDnaWritingStyleReport).toHaveBeenCalledWith(expect.objectContaining({ departmentId: null }));
  });
});

describe('TASK-1102 — demote-then-create is ONE transaction', () => {
  it('metered: the demotion joins the report + ledger transaction, before the create', async () => {
    const previous = previousReport();
    const { processor, unitOfWorkService, dnaReportRepository } = build({ previous });

    await processor.process(job());

    expect(unitOfWorkService.runInTransaction).toHaveBeenCalledTimes(1);
    expect(previous.isLatest).toBe(false);
    expect(dnaReportRepository.update).toHaveBeenCalledWith('report-old', previous, TX);
    expect(dnaReportRepository.create).toHaveBeenCalledWith(expect.anything(), TX);
    expect(dnaReportRepository.update.mock.invocationCallOrder[0]).toBeLessThan(dnaReportRepository.create.mock.invocationCallOrder[0]);
  });

  it('nothing to meter: a demotion still opens a transaction of its own', async () => {
    const previous = previousReport();
    const { processor, unitOfWorkService, dnaReportRepository } = build({ previous, ledgerless: true });

    await processor.process(job());

    expect(unitOfWorkService.runInTransaction).toHaveBeenCalledTimes(1);
    expect(dnaReportRepository.update).toHaveBeenCalledWith('report-old', previous, TX);
    expect(dnaReportRepository.create).toHaveBeenCalledWith(expect.anything(), TX);
  });

  it('a metering failure re-persists demotion AND create together, in a fresh transaction', async () => {
    const previous = previousReport();
    const { processor, unitOfWorkService, dnaReportRepository } = build({ previous, ledgerThrows: true });

    await expect(processor.process(job())).resolves.toMatchObject({ reportId: 'report-1' });

    expect(unitOfWorkService.runInTransaction).toHaveBeenCalledTimes(2);
    expect(dnaReportRepository.update).toHaveBeenCalledTimes(2);
    expect(dnaReportRepository.update).toHaveBeenLastCalledWith('report-old', previous, TX);
    expect(dnaReportRepository.create).toHaveBeenLastCalledWith(expect.anything(), TX);
  });

  it('no previous profile and nothing to meter: no transaction, as before', async () => {
    const { processor, unitOfWorkService, dnaReportRepository } = build({ ledgerless: true });

    await processor.process(job());

    expect(unitOfWorkService.runInTransaction).not.toHaveBeenCalled();
    expect(dnaReportRepository.update).not.toHaveBeenCalled();
    expect(dnaReportRepository.create).toHaveBeenCalledWith(expect.anything(), undefined);
  });
});

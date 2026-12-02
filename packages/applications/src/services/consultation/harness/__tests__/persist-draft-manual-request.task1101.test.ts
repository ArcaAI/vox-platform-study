/**
 * TASK-1101 AC-11 (T11a, persist half) — a note written for an explicit request in MANUAL mode
 * says so on the note itself: `persistDraft` copies `trigger: 'MANUAL_REQUEST'` from the
 * consultation's `metadata.summaryRequest` onto the note row's metadata (`generationTrigger`), on
 * create and on a replacing re-draft. A delivery for another job (a harness-doc run the request did
 * not start) and a consultation with no request record carry nothing.
 *
 * `SummaryMeta` has no column (and no JSON field) that could hold the trigger; adding one is a schema
 * change outside this lane, so the note row's own metadata is where it is recorded.
 */
import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import { ConsultationEntity, ConsultationProcessing, ConsultationStatus, ContextItemType, ResourceStatusType } from '@arcaai/domains';

import { HarnessInternalService } from '../harness-internal.service';
import type { ResolvedConsultationTemplate, ResolvedWritingStyle } from '../../../personalization/contracts';
import { GENERATION_TRIGGER_METADATA_KEY } from '../../summary-trigger/summary-trigger';

const TENANT = '50000000-0000-0000-0000-000000001102';
const CID = '0199a000-0000-7000-8000-000000001102';

const cls = () => {
  const store = new Map<string, unknown>();
  return {
    run: vi.fn((...args: unknown[]) => ((args.length === 1 ? args[0] : args[1]) as () => unknown)()),
    set: vi.fn((key: string, value: unknown) => store.set(key, value)),
    get: vi.fn((key?: string) => (key === undefined ? Object.fromEntries(store) : store.get(key))),
  };
};

function consultation(overrides: Record<string, unknown> = {}): ConsultationEntity {
  return new ConsultationEntity({
    id: CID,
    tenantId: TENANT,
    patientId: 'patient-1',
    doctorId: 'doctor-1',
    departmentId: 'dept-1',
    appointmentDate: new Date('2026-10-30'),
    metadata: { visitType: 'revisit' },
    degradedReasons: [],
    status: ConsultationStatus.STOPPED,
    processing: ConsultationProcessing.SUMMARIZING,
    resourceStatus: ResourceStatusType.ENABLED,
    createdAt: new Date('2026-10-30'),
    updatedAt: new Date('2026-10-30'),
    createdBy: 'user-1',
    resourceStatusUpdatedAt: null,
    resourceStatusUpdatedBy: null,
    version: 3,
    ...overrides,
  } as never);
}

const RESOLUTION: ResolvedConsultationTemplate = {
  templateId: 'tpl-1',
  slug: 'surgery-revisit',
  versionNumber: 4,
  documentTemplateVersionId: 'ver-4',
  compiled: { checklist: [{ key: 'body', title: 'Body', form: 'PROSE', required: false }], sectionKeys: ['body'] } as never,
  resolvedFrom: 'department',
  resolvedVia: 'binding',
  matchedVisitTypeKey: '',
  visitTypeKey: 'revisit',
  name: 'Surgery revisit',
  overrideSlug: null,
  enforced: true,
};

const STYLE: ResolvedWritingStyle = {
  resolvedFrom: 'doctor',
  profileKind: 'doctor',
  profileId: 'dna-report-7',
  styleText: 'Terse.',
  rulesText: JSON.stringify({ rules: [{ id: 'r1', type: 'remove', match: 'literal', pattern: 'Ms. Ada Byron' }] }),
  rulesOnly: false,
};

function configResolver(gates: { style?: boolean | 'throw'; redaction?: boolean | 'throw' } = {}) {
  const gate = (value: boolean | 'throw' | undefined) => async () => {
    if (value === 'throw') throw new Error('graph lookup down');
    return { effective: value ?? true, tenantEnabled: true, doctorToggle: null };
  };
  return {
    resolveRevisitCarryForwardEnabled: vi.fn(async () => false),
    resolvePreferredPromptTemplateId: vi.fn(async () => null),
    resolveEffectiveDnaStyleEnabled: vi.fn(gate(gates.style)),
    resolveEffectiveDnaRedactionEnabled: vi.fn(gate(gates.redaction)),
  };
}

interface BuildOptions {
  row?: ConsultationEntity;
  existingMeta?: Record<string, unknown> | null;
  ownDrafts?: Array<Record<string, unknown>>;
  resolution?: ResolvedConsultationTemplate | null;
  style?: ResolvedWritingStyle | 'throw' | null;
  gates?: Parameters<typeof configResolver>[0];
  /** false ⇒ the writing-style resolver is not wired (legacy composition). */
  wired?: boolean;
}

function build(options: BuildOptions = {}) {
  const row = options.row ?? consultation();
  const contextItemRepository = {
    findTranscripts: vi.fn().mockResolvedValue([{ id: 'tx-1', content: 'Patient feels better.' }]),
    findCaseNotes: vi.fn().mockResolvedValue([]),
    findWorknotes: vi.fn().mockResolvedValue([]),
    findAttachments: vi.fn().mockResolvedValue([]),
    findPreSummaries: vi.fn().mockResolvedValue([]),
    findLatestByKindKey: vi.fn().mockResolvedValue(null),
    findByType: vi.fn(async (_cid: string, type: ContextItemType) => (type === ContextItemType.RAW_SUMMARY ? (options.ownDrafts ?? []) : [])),
    findLatestPreSummaryWithDecryptedContent: vi.fn(async () => ({ entity: null, plaintext: null })),
    findById: vi.fn(async (id: string) => ({ id, content: 'note' })),
    create: vi.fn(async (entity: Record<string, unknown>) => ({ ...entity, id: 'ctx-new' })),
    update: vi.fn(),
    updateWithVersion: vi.fn(async (id: string, entity: Record<string, unknown>) => ({ ...entity, id })),
    encryptContentIntoEntity: vi.fn(),
  };
  const summaryMetaRepository = {
    findByContextItem: vi.fn(async () => options.existingMeta ?? null),
    updateWithVersion: vi.fn(async () => ({ id: 'sm-1' })),
    encryptFieldsIntoEntity: vi.fn(),
    create: vi.fn(async () => ({ id: 'sm-new' })),
  };
  const promptAssemblyService = {
    assemble: vi.fn().mockResolvedValue({
      userPrompt: 'p',
      systemPrompt: 's',
      hyperparameters: {},
      responseFormat: null,
      resolvedFrom: 'department',
      promptId: 'tpl-1',
    }),
  };
  const resolution = options.resolution === undefined ? RESOLUTION : options.resolution;
  const expectedNoteTemplates = {
    forConsultation: vi.fn(async () => null),
    resolutionForConsultation: vi.fn(async () => (resolution ? { resolved: resolution, workflowDefinitionSlug: 'wf' } : null)),
  };
  const writingStyles = {
    resolveWritingStyle: vi.fn(async () => {
      if (options.style === 'throw') throw new Error('style read down');
      return options.style === undefined ? STYLE : options.style;
    }),
  };
  const dnaReportRepository = {
    findLatestForDoctor: vi.fn(async () => ({ id: 'legacy-report' })),
    decryptFieldsFromEntity: vi.fn(async () => ({
      styleText: 'Legacy.',
      redactionRules: { rules: [{ id: 'r9', type: 'remove', match: 'literal', pattern: 'legacy' }] },
    })),
  };
  const resolver = configResolver(options.gates);
  const positional: unknown[] = [
    contextItemRepository,
    { findById: vi.fn(async () => row), update: vi.fn(), updateWithVersion: vi.fn() },
    { findByConsultation: vi.fn().mockResolvedValue([]), findByContextItem: vi.fn().mockResolvedValue([]) },
    summaryMetaRepository,
    promptAssemblyService,
    { findById: vi.fn().mockResolvedValue({ id: 'tpl-1', currentVersionNumber: 1 }) },
    { append: vi.fn().mockResolvedValue({ id: 'audit-1' }) },
    cls(),
    undefined, // jobService
    undefined, // highlightRepository
    undefined, // assuranceService
    resolver, // configResolver
    undefined, // contextItemVersionRepository
    { encrypt: vi.fn(), decrypt: vi.fn() }, // secretsService
    undefined, // redisCache
    undefined, // transcriptSegmentRepository
    undefined, // harnessPolicyService
    undefined, // mcpServerRepository
    undefined, // usageLedgerService
    undefined, // notificationService
    undefined, // providerConnectionService
    undefined, // visitTypes
    undefined, // aiModelRepository
    { reportProgress: vi.fn().mockResolvedValue({ ok: true }) }, // progressService
    { emit: vi.fn() }, // eventEmitter
    undefined, // routingPolicies
    undefined, // effectiveSettings
    dnaReportRepository,
    { assertContentWritable: vi.fn(), setProcessing: vi.fn().mockResolvedValue(undefined) }, // lifecycleGate
    undefined, // noteComposer
    undefined, // guardrailNotices
    undefined, // transcriptionJobs
    expectedNoteTemplates,
    undefined, // userRepository
  ];
  // TASK-1102 — the writing-style resolver; TASK-1101 appended the summary-trigger resolver after it
  // (left unwired here: the pre-1101 settle), and TASK-1143 the live monitor's publisher after that.
  // TASK-1183 appended `citationPolicy` after `liveEvents`: the slot sits one further from the end.
  // TASK-1188 appended `modelGates` after `citationPolicy`: one further again.
  // TASK-1183 OD-8 appended `ledgerPolicy` after `modelGates`: one further again.
  expect(positional.length).toBe(HarnessInternalService.length - 6);
  positional.push(options.wired === false ? undefined : writingStyles);
  const service = new (HarnessInternalService as unknown as new (...args: unknown[]) => HarnessInternalService)(...positional);
  return { service, contextItemRepository, summaryMetaRepository, promptAssemblyService, writingStyles, resolver, dnaReportRepository };
}

const draft = (extra: Record<string, unknown> = {}) =>
  ({ tenantId: TENANT, userId: 'harness', content: '## Body\nFeels better.', modelName: 'm', modelVersion: 'v', ...extra }) as never;
const REQUEST = { summaryRequest: { trigger: 'MANUAL_REQUEST', jobId: 'harness-doc-job-1', requestedAt: '2026-11-01T09:00:00.000Z' } };
const createdNote = (repo: ReturnType<typeof build>['contextItemRepository']) =>
  repo.create.mock.calls[0]![0] as { metaData: Record<string, unknown> };

describe('TASK-1101 AC-11 — persistDraft records MANUAL_REQUEST on the note', () => {
  it('a governed (jobId-less) delivery for a manual request: the new note carries MANUAL_REQUEST', async () => {
    const { service, contextItemRepository } = build({ row: consultation({ metadata: { visitType: 'revisit', ...REQUEST } }) });
    await service.persistDraft(CID, draft());
    expect(createdNote(contextItemRepository).metaData[GENERATION_TRIGGER_METADATA_KEY]).toBe('MANUAL_REQUEST');
  });

  it('the harness-doc run the request started (same job id): MANUAL_REQUEST', async () => {
    const { service, contextItemRepository } = build({ row: consultation({ metadata: { visitType: 'revisit', ...REQUEST } }) });
    await service.persistDraft(CID, draft({ jobId: 'harness-doc-job-1' }));
    expect(createdNote(contextItemRepository).metaData[GENERATION_TRIGGER_METADATA_KEY]).toBe('MANUAL_REQUEST');
  });

  it('a delivery for another job carries nothing', async () => {
    const { service, contextItemRepository } = build({ row: consultation({ metadata: { visitType: 'revisit', ...REQUEST } }) });
    await service.persistDraft(CID, draft({ jobId: 'harness-doc-other' }));
    expect(createdNote(contextItemRepository).metaData).not.toHaveProperty(GENERATION_TRIGGER_METADATA_KEY);
  });

  it('no request record (auto_on_stop, or before TASK-1101): nothing', async () => {
    const { service, contextItemRepository } = build();
    await service.persistDraft(CID, draft());
    expect(createdNote(contextItemRepository).metaData).not.toHaveProperty(GENERATION_TRIGGER_METADATA_KEY);
  });

  it('a replacing re-draft for a manual request stamps the adopted note', async () => {
    const own = { id: 'ctx-own', metaData: { subType: 'HARNESS_DRAFT' }, currentVersionNumber: 1, version: 1, content: 'old' };
    const { service } = build({ row: consultation({ metadata: { visitType: 'revisit', ...REQUEST } }), ownDrafts: [own] });
    await service.persistDraft(CID, draft());
    expect((own.metaData as Record<string, unknown>)[GENERATION_TRIGGER_METADATA_KEY]).toBe('MANUAL_REQUEST');
  });
});

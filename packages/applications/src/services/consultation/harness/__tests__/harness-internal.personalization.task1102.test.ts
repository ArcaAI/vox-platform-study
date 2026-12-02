/**
 * TASK-1102 T3 (L-RES) — the harness boundary.
 *
 *  1. `persistDraft` stamps the note's provenance on `SummaryMeta` (AC-4): the document template
 *     the note was conformed against (slug, version, resolvedFrom / resolvedVia, the matched visit
 *     type) and the writing-style profile (id, resolvedFrom, rules-only) — on create and on the
 *     adopted re-stamp.
 *  2. `assemble` takes the DNA style and redaction rules from the tier chain (AC-9) — the gates
 *     from `ConfigResolver`, the profile from `IWritingStyleResolutionService` — and a caller's
 *     `dnaStyleId` no longer selects the profile.
 */
import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import { ConsultationEntity, ConsultationProcessing, ConsultationStatus, ContextItemType, ResourceStatusType } from '@arcaai/domains';

import { HarnessInternalService } from '../harness-internal.service';
import type { ResolvedConsultationTemplate, ResolvedWritingStyle } from '../../../personalization/contracts';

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
    assemble: vi
      .fn()
      .mockResolvedValue({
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
const createdMeta = (repo: ReturnType<typeof build>['summaryMetaRepository']) => repo.create.mock.calls[0]![0] as Record<string, unknown>;

describe('TASK-1102 AC-4 — persistDraft stamps template and writing-style provenance on SummaryMeta', () => {
  it('stamps both on a NEW SummaryMeta', async () => {
    const { service, summaryMetaRepository, writingStyles } = build();
    await service.persistDraft(CID, draft());

    expect(createdMeta(summaryMetaRepository)).toMatchObject({
      documentTemplateSlug: 'surgery-revisit',
      documentTemplateVersionId: 'ver-4',
      documentTemplateResolvedFrom: 'department',
      documentTemplateResolvedVia: 'binding',
      documentTemplateVisitTypeKey: '',
      writingStyleProfileId: 'dna-report-7',
      writingStyleResolvedFrom: 'doctor',
      writingStyleRulesOnly: false,
    });
    expect(writingStyles.resolveWritingStyle).toHaveBeenCalledWith(
      expect.objectContaining({ consultationId: CID, tenantId: TENANT, doctorId: 'doctor-1', departmentId: 'dept-1', visitTypeKey: 'revisit' }),
      { styleOn: true, redactionOn: true },
    );
  });

  it('re-stamps an ADOPTED SummaryMeta field by field', async () => {
    const existingMeta = {
      id: 'sm-1',
      version: 2,
      documentTemplateSlug: 'old',
      writingStyleProfileId: 'old',
    } as Record<string, unknown>;
    const { service, summaryMetaRepository } = build({
      ownDrafts: [{ id: 'ctx-own', metaData: { subType: 'HARNESS_DRAFT' }, currentVersionNumber: 1, version: 1, content: 'old' }],
      existingMeta,
    });
    await service.persistDraft(CID, draft());

    expect(summaryMetaRepository.create).not.toHaveBeenCalled();
    expect(summaryMetaRepository.updateWithVersion).toHaveBeenCalled();
    expect(existingMeta).toMatchObject({
      documentTemplateSlug: 'surgery-revisit',
      documentTemplateVersionId: 'ver-4',
      documentTemplateResolvedFrom: 'department',
      documentTemplateResolvedVia: 'binding',
      documentTemplateVisitTypeKey: '',
      writingStyleProfileId: 'dna-report-7',
      writingStyleResolvedFrom: 'doctor',
      writingStyleRulesOnly: false,
    });
  });

  it('a rules-only style (OD-13 S4) is stamped as such', async () => {
    const { service, summaryMetaRepository } = build({
      style: { ...STYLE, styleText: null, rulesOnly: true },
      gates: { style: false },
    });
    await service.persistDraft(CID, draft());
    expect(createdMeta(summaryMetaRepository)).toMatchObject({ writingStyleRulesOnly: true, writingStyleResolvedFrom: 'doctor' });
  });

  it('nothing resolved ⇒ resolvedFrom `none`, no profile', async () => {
    const { service, summaryMetaRepository } = build({
      style: { resolvedFrom: 'none', profileKind: null, profileId: null, styleText: null, rulesText: null, rulesOnly: false },
    });
    await service.persistDraft(CID, draft());
    expect(createdMeta(summaryMetaRepository)).toMatchObject({ writingStyleProfileId: null, writingStyleResolvedFrom: 'none' });
  });

  it('unwired resolvers stamp nothing (the columns stay null), and a failing style read never fails the delivery', async () => {
    const unwired = build({ resolution: null, wired: false });
    await unwired.service.persistDraft(CID, draft());
    expect(createdMeta(unwired.summaryMetaRepository)).toMatchObject({
      documentTemplateSlug: null,
      documentTemplateResolvedFrom: null,
      writingStyleProfileId: null,
      writingStyleResolvedFrom: null,
    });

    const failing = build({ style: 'throw' });
    await failing.service.persistDraft(CID, draft());
    expect(createdMeta(failing.summaryMetaRepository)).toMatchObject({ documentTemplateSlug: 'surgery-revisit', writingStyleResolvedFrom: null });
  });
});

describe('TASK-1102 AC-9 — assemble takes the DNA style and rules from the tier chain', () => {
  const dto = (extra: Record<string, unknown> = {}) => ({ tenantId: TENANT, userId: 'user-1', conversationLanguage: 'en', ...extra }) as never;
  const paramsOf = (assemble: ReturnType<typeof vi.fn>) => assemble.mock.calls[0][0] as Record<string, unknown>;

  it('applies the resolved doctor profile and renders its rules; the gates come from ConfigResolver', async () => {
    const { service, promptAssemblyService, writingStyles, resolver } = build({ row: consultation({ status: ConsultationStatus.RECORDING }) });
    await service.assemble(CID, dto());

    const params = paramsOf(promptAssemblyService.assemble);
    expect(params.dnaStyleId).toBe('dna-report-7');
    expect(params.dnaRedactionRulesText).toBe('- Never write "Ms. Ada Byron".');
    expect(resolver.resolveEffectiveDnaStyleEnabled).toHaveBeenCalledWith({ tenantId: TENANT, departmentId: 'dept-1', doctorId: 'doctor-1' });
    expect(resolver.resolveEffectiveDnaRedactionEnabled).toHaveBeenCalledWith({ tenantId: TENANT, departmentId: 'dept-1', doctorId: 'doctor-1' });
    expect(writingStyles.resolveWritingStyle).toHaveBeenCalledWith(expect.objectContaining({ consultationId: CID }), {
      styleOn: true,
      redactionOn: true,
    });
  });

  it('a caller-supplied dnaStyleId no longer selects the profile', async () => {
    const { service, promptAssemblyService } = build({ row: consultation({ status: ConsultationStatus.RECORDING }) });
    await service.assemble(CID, dto({ dnaStyleId: 'caller-picked' }));
    expect(paramsOf(promptAssemblyService.assemble).dnaStyleId).toBe('dna-report-7');
  });

  it('a HOUSE style carries no report id the prompt assembler can load: rules only reach the prompt (reported gap)', async () => {
    const { service, promptAssemblyService } = build({
      row: consultation({ status: ConsultationStatus.RECORDING }),
      style: { ...STYLE, resolvedFrom: 'department', profileKind: 'house', profileId: 'house-1' },
    });
    await service.assemble(CID, dto());
    const params = paramsOf(promptAssemblyService.assemble);
    expect(params.dnaStyleId).toBeUndefined();
    expect(params.dnaRedactionRulesText).toBe('- Never write "Ms. Ada Byron".');
  });

  it('accepts already-rendered rule text as is', async () => {
    const { service, promptAssemblyService } = build({
      row: consultation({ status: ConsultationStatus.RECORDING }),
      style: { ...STYLE, rulesText: '- Never write "X".' },
    });
    await service.assemble(CID, dto());
    expect(paramsOf(promptAssemblyService.assemble).dnaRedactionRulesText).toBe('- Never write "X".');
  });

  it.each([
    ['the style gate is off (no style text)', { style: { ...STYLE, styleText: null, rulesOnly: true } }, undefined, '- Never write "Ms. Ada Byron".'],
    [
      'nothing resolved',
      { style: { resolvedFrom: 'none', profileKind: null, profileId: null, styleText: null, rulesText: null, rulesOnly: false } },
      undefined,
      undefined,
    ],
    ['the style read throws', { style: 'throw' }, undefined, undefined],
    [
      'the rule set is malformed',
      { style: { ...STYLE, rulesText: JSON.stringify({ rules: [{ id: 'r1', type: 'delete' }] }) } },
      'dna-report-7',
      undefined,
    ],
  ] as const)('%s', async (_label, opts, styleId, rulesText) => {
    const { service, promptAssemblyService } = build({ row: consultation({ status: ConsultationStatus.RECORDING }), ...(opts as BuildOptions) });
    await service.assemble(CID, dto());
    const params = paramsOf(promptAssemblyService.assemble);
    expect(params.dnaStyleId).toBe(styleId);
    if (rulesText === undefined) expect(params).not.toHaveProperty('dnaRedactionRulesText');
    else expect(params.dnaRedactionRulesText).toBe(rulesText);
  });

  it('a gate that throws is OFF for that half (fail-safe), never an error', async () => {
    const { service, writingStyles } = build({ row: consultation({ status: ConsultationStatus.RECORDING }), gates: { redaction: 'throw' } });
    await service.assemble(CID, dto());
    expect(writingStyles.resolveWritingStyle).toHaveBeenCalledWith(expect.anything(), { styleOn: true, redactionOn: false });
  });

  it('unwired ⇒ the legacy path: the caller id behind the style gate, rules from the latest report', async () => {
    const { service, promptAssemblyService, dnaReportRepository } = build({
      row: consultation({ status: ConsultationStatus.RECORDING }),
      wired: false,
    });
    await service.assemble(CID, dto({ dnaStyleId: 'caller-picked' }));
    const params = paramsOf(promptAssemblyService.assemble);
    expect(params.dnaStyleId).toBe('caller-picked');
    expect(params.dnaRedactionRulesText).toBe('- Never write "legacy".');
    expect(dnaReportRepository.findLatestForDoctor).toHaveBeenCalledWith('doctor-1');
  });
});

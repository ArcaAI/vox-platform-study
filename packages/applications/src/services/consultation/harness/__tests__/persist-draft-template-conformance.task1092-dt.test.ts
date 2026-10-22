/**
 * TASK-1092 lane DT — `persistDraft` (every harness delivery: first finalize, section regenerate,
 * whole regenerate) stores the note in the consultation's Document template — the template derived
 * from the consultation's department and visit type — and a note written against ANOTHER template is
 * held for review with a `template_conformance` coverage gap, never silently accepted.
 *
 * The SOAP note is the real e2e round-17 section regenerate of a BREN revisit (R17BB).
 */
import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { ConsultationEntity, ConsultationProcessing, ConsultationStatus, ContextItemType, ResourceStatusType } from '@arcaai/domains';

import { HarnessInternalService } from '../harness-internal.service';
import { splitHeadedNote } from '../../summary/final-note-sections';
import { BREN_REVISIT } from '../../summary/__tests__/fixtures/task1092-dt/bren-templates';

const fixture = (name: string) => readFileSync(join(__dirname, '..', '..', 'summary', '__tests__', 'fixtures', 'task1092-dt', name), 'utf8');
const REVISIT_TEMPLATE = {
  slug: 'arcaai-bren-soap-revisit',
  templateId: 't',
  visitType: 'revisit',
  workflowDefinitionSlug: 'arcaai-bren-consultation',
  sections: BREN_REVISIT,
};
/** The note without its code-built block (persistDraft adds that block itself). */
const withoutFacts = (note: string) => note.slice(0, note.indexOf("\n\n## Today's Recorded Facts"));

const TENANT = '50000000-0000-0000-0000-000000000045';
const CID = '0199a000-0000-7000-8000-0000000000c1';

const coverage = (name: string) => structuredClone(fixture.coverageResults.find((entry) => entry.name === name)!.result) as Record<string, unknown>;

const createMockCls = () => {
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
    appointmentDate: new Date('2026-10-05'),
    metadata: null,
    degradedReasons: [],
    status: ConsultationStatus.STOPPED,
    processing: ConsultationProcessing.SUMMARIZING,
    resourceStatus: ResourceStatusType.ENABLED,
    createdAt: new Date('2026-10-05'),
    updatedAt: new Date('2026-10-05'),
    createdBy: 'user-1',
    resourceStatusUpdatedAt: null,
    resourceStatusUpdatedBy: null,
    version: 7,
    ...overrides,
  } as never);
}

function build(
  options: {
    consultation?: ConsultationEntity;
    ownDrafts?: Array<Record<string, unknown>>;
    existingMeta?: Record<string, unknown> | null;
    expected?: unknown;
  } = {},
) {
  const row = options.consultation ?? consultation();
  const contextItemRepository = {
    findTranscripts: vi.fn().mockResolvedValue([]),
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
  const lifecycleGate = {
    assertContentWritable: vi.fn(),
    setProcessing: vi.fn().mockResolvedValue(undefined),
  };
  const progressService = { reportProgress: vi.fn().mockResolvedValue({ ok: true }) };
  const expectedNoteTemplates = { forConsultation: vi.fn(async () => (options.expected === undefined ? REVISIT_TEMPLATE : options.expected)) };
  const secretsService = { encrypt: vi.fn(), decrypt: vi.fn() };
  const positional: unknown[] = [
    contextItemRepository,
    { findById: vi.fn(async () => row) },
    { findByConsultation: vi.fn().mockResolvedValue([]), findByContextItem: vi.fn().mockResolvedValue([]) },
    summaryMetaRepository,
    { assemble: vi.fn() },
    { findById: vi.fn() },
    { append: vi.fn().mockResolvedValue({ id: 'audit-1' }) },
    createMockCls(),
    undefined, // jobService
    undefined, // highlightRepository
    undefined, // assuranceService
    undefined, // configResolver
    undefined, // contextItemVersionRepository
    secretsService, // 14
    undefined, // redisCache
    undefined, // transcriptSegmentRepository
    undefined, // harnessPolicyService
    undefined, // mcpServerRepository
    undefined, // usageLedgerService
    undefined, // notificationService
    undefined, // providerConnectionService
    undefined, // visitTypes
    undefined, // aiModelRepository
    progressService, // 24
    { emit: vi.fn() }, // 25 eventEmitter
    undefined, // routingPolicies
    undefined, // effectiveSettings
    undefined, // dnaReportRepository
    lifecycleGate, // 29
    undefined, // 30 noteComposer
    undefined, // 31 guardrailNotices
    undefined, // 32 transcriptionJobs
    expectedNoteTemplates, // 33
  ];
  const service = new (HarnessInternalService as unknown as new (...args: unknown[]) => HarnessInternalService)(...positional);
  return { service, row, contextItemRepository, summaryMetaRepository, lifecycleGate, progressService, expectedNoteTemplates };
}

const draft = (content: string, extra: Record<string, unknown> = {}) =>
  ({ tenantId: TENANT, userId: 'harness', content, modelName: 'm', modelVersion: 'v', ...extra }) as never;
const createdContent = (repo: ReturnType<typeof build>['contextItemRepository']) => (repo.create.mock.calls[0]![0] as { content: string }).content;
const createdMeta = (repo: ReturnType<typeof build>['summaryMetaRepository']) => repo.create.mock.calls[0]![0] as Record<string, unknown>;

describe("TASK-1092 DT — persistDraft stores the note in the consultation's Document template", () => {
  it('a SOAP note on a BREN revisit is conformed to the revisit template and held for review', async () => {
    const { service, contextItemRepository, summaryMetaRepository, lifecycleGate, expectedNoteTemplates } = build({
      consultation: consultation({ departmentId: 'dept-bren', metadata: { visitType: 'revisit' } }),
    });

    await service.persistDraft(CID, draft(withoutFacts(fixture('R17BB-revisit-soap-section-regen.md'))));

    expect(expectedNoteTemplates.forConsultation).toHaveBeenCalledWith(expect.objectContaining({ id: CID, departmentId: 'dept-bren' }));
    const stored = createdContent(contextItemRepository);
    expect(splitHeadedNote(stored).map((span) => span.title)).toEqual(BREN_REVISIT.map((section) => section.title));
    expect(stored).toContain('Subjective: Patient reported occasional nocturnal breathlessness (R1).');
    const meta = createdMeta(summaryMetaRepository);
    expect(meta.coverageStatus).toBe('gaps');
    expect(meta.coverageGapCount).toBe(1);
    expect((meta.coverageReport as { gaps: Array<{ kind: string; detail: string }> }).gaps[0]).toMatchObject({
      kind: 'template_conformance',
      detail: expect.stringContaining('arcaai-bren-soap-revisit'),
    });
    expect(lifecycleGate.setProcessing).toHaveBeenCalledWith(CID, ConsultationProcessing.AWAITING_REVIEW, 'NOTE_COVERAGE_GAPS:1');
  });

  it('the conformance gap is added to the harness coverage, which keeps its own gaps', async () => {
    const { service, summaryMetaRepository } = build();
    const harnessCoverage = {
      schema: 'hope.note_coverage.v1',
      status: 'complete',
      repairPasses: 0,
      criticalFacts: { total: 0, present: 0, missing: [] },
      numbers: { total: 0, matched: 0, unsupported: 0 },
      citations: { total: 0, resolved: 0, unresolved: [] },
      gaps: [],
    };
    await service.persistDraft(CID, draft(withoutFacts(fixture('R17BB-revisit-soap-section-regen.md')), { coverage: harnessCoverage }));
    const meta = createdMeta(summaryMetaRepository);
    expect(meta.coverageStatus).toBe('gaps');
    expect(meta.coverageGapCount).toBe(1);
  });

  it('a note already in the template is stored byte-identical, with no gap', async () => {
    const { service, contextItemRepository, summaryMetaRepository, lifecycleGate } = build();
    const note = withoutFacts(fixture('R19BB-revisit-v4.md'));

    await service.persistDraft(CID, draft(note));

    expect(createdContent(contextItemRepository)).toBe(note);
    expect(createdMeta(summaryMetaRepository).coverageStatus).toBeNull();
    expect(lifecycleGate.setProcessing).not.toHaveBeenCalledWith(CID, ConsultationProcessing.AWAITING_REVIEW, expect.anything());
  });

  it("a heading spelled differently is stored under the template's exact heading (no gap)", async () => {
    const { service, contextItemRepository, summaryMetaRepository } = build();
    const note = withoutFacts(fixture('R19BB-revisit-v4.md'));

    await service.persistDraft(CID, draft(note.replace('## Plan of Care – Current', '## Plan of Care - Current')));

    expect(createdContent(contextItemRepository)).toBe(note);
    expect(createdMeta(summaryMetaRepository).coverageStatus).toBeNull();
  });

  it('no expected template (nothing to enforce) → the note is stored as delivered', async () => {
    const { service, contextItemRepository } = build({ expected: null });
    const note = withoutFacts(fixture('R17BB-revisit-soap-section-regen.md'));
    await service.persistDraft(CID, draft(note));
    expect(createdContent(contextItemRepository)).toBe(note);
  });
});

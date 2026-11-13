/**
 * TASK-1181 — the harness → gateway hand-off of the note output-language guard's verdict, and the
 * F6 content counters on every harness RAW_SUMMARY write.
 *
 *  - `HarnessDraftRequest.outputLanguageStatus` (optional, `clean | repaired | unresolved | skipped`):
 *    lane C sends what TEXT answered for the `core.agent` note node; `unresolved` → the note is stored
 *    as delivered and marked `guardrailStatus = WARNED` (OD-3), on a first draft and on a re-draft
 *    that replaces the content. Anything else, or absent, writes no marker.
 *  - AC-6: the RAW_SUMMARY create, the re-draft update and the WITHHELD placeholder stamp
 *    `contentCharCount` / `contentWordCount`, so the ciphertext-size audit covers every row.
 */
import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@arcaai/domains', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...(await import('../../../guardrail-notice/__tests__/support/w0-domains')),
}));

import { ConsultationEntity, ConsultationProcessing, ConsultationStatus, ContextItemType, ResourceStatusType } from '@arcaai/domains';
import { HarnessInternalService } from '../harness-internal.service';
import { HARNESS_DRAFT_SUBTYPE } from '../harness-draft.constants';
import { HarnessDraftRequest } from '../dto';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';

const TENANT = '50000000-0000-0000-0000-000000000050';
const CID = '0199a000-0000-7000-8000-0000000000d1';

const createMockCls = () => {
  const store = new Map<string, unknown>();
  return {
    run: vi.fn((...args: unknown[]) => ((args.length === 1 ? args[0] : args[1]) as () => unknown)()),
    set: vi.fn((key: string, value: unknown) => store.set(key, value)),
    get: vi.fn((key?: string) => (key === undefined ? Object.fromEntries(store) : store.get(key))),
  };
};

function consultation(): ConsultationEntity {
  return new ConsultationEntity({
    id: CID,
    tenantId: TENANT,
    patientId: 'patient-1',
    doctorId: 'doctor-1',
    appointmentDate: new Date('2026-10-07'),
    metadata: { governingEngine: { engine: 'tenant-workflow', workflowRunId: 'run-1', workflowDefinitionSlug: 'wf' } },
    degradedReasons: [],
    status: ConsultationStatus.STOPPED,
    processing: ConsultationProcessing.AWAITING_REVIEW,
    processingReason: 'GUARDRAIL_HOLD',
    resourceStatus: ResourceStatusType.ENABLED,
    createdAt: new Date('2026-10-07'),
    updatedAt: new Date('2026-10-07'),
    createdBy: 'user-1',
    currentEncounterSeq: 2,
    version: 3,
  } as never);
}

function build(drafts: Array<Record<string, unknown>> = []) {
  const notices: Array<Record<string, unknown>> = [];
  const items: Array<Record<string, unknown>> = [];
  const contextItemRepository = {
    findTranscripts: vi.fn(async () => items.filter((i) => i.type === ContextItemType.TRANSCRIPT)),
    findCaseNotes: vi.fn(async () => items.filter((i) => i.type === ContextItemType.CASE_NOTE)),
    findWorknotes: vi.fn(async () => []),
    findAttachments: vi.fn(async () => []),
    findByType: vi.fn(async (_cid: string, type: string) => (type === ContextItemType.RAW_SUMMARY ? drafts : [])),
    findLatestPreSummaryWithDecryptedContent: vi.fn(async () => ({ entity: null, plaintext: null })),
    create: vi.fn(async (entity: Record<string, unknown>) => entity),
    setGuardrailStatus: vi.fn(async () => undefined),
    updateWithVersion: vi.fn(async () => undefined),
    encryptContentIntoEntity: vi.fn(),
  };
  const summaryMetaRepository = { findByContextItem: vi.fn(), create: vi.fn(), updateWithVersion: vi.fn(), encryptFieldsIntoEntity: vi.fn() };
  const promptAssemblyService = { assemble: vi.fn(async () => ({ systemPrompt: 'S', userPrompt: 'U' })) };
  const lifecycleGate = { assertContentWritable: vi.fn(), setProcessing: vi.fn() };
  const guardrailNotices = { findAll: vi.fn(async () => notices) };
  const positional: unknown[] = [
    contextItemRepository,
    { findById: vi.fn(async () => consultation()) },
    { findByConsultation: vi.fn().mockResolvedValue([]), findByContextItem: vi.fn().mockResolvedValue([]) },
    summaryMetaRepository,
    promptAssemblyService,
    { findById: vi.fn() },
    { append: vi.fn().mockResolvedValue({ id: 'audit-1' }) },
    createMockCls(),
    ...Array.from({ length: 16 }, () => undefined), // jobService … progressService
    { emit: vi.fn() }, // eventEmitter
    undefined, // routingPolicies
    undefined, // effectiveSettings
    undefined, // dnaReportRepository
    lifecycleGate,
    undefined, // noteComposer
    guardrailNotices,
  ];
  const service = new (HarnessInternalService as unknown as new (...args: unknown[]) => HarnessInternalService)(...positional);
  return { service, contextItemRepository, summaryMetaRepository, promptAssemblyService, guardrailNotices };
}

function draftRow(content: string) {
  return {
    id: 'note-1',
    type: ContextItemType.RAW_SUMMARY,
    encounterSeq: 2,
    content,
    version: 4,
    currentVersionNumber: 1,
    metaData: { subType: HARNESS_DRAFT_SUBTYPE },
    createdAt: new Date('2026-10-13T06:15:00Z'),
  };
}

const NOTE = 'Cough for three days. Paracetamol 500 mg.';

describe('HarnessDraftRequest.outputLanguageStatus — the hand-off field', () => {
  const check = async (data: Record<string, unknown>) => validate(plainToInstance(HarnessDraftRequest, { tenantId: TENANT, content: NOTE, ...data }));

  it.each(['clean', 'repaired', 'unresolved', 'skipped'])('accepts %s', async (status) => {
    expect(await check({ outputLanguageStatus: status })).toHaveLength(0);
  });

  it('is optional', async () => {
    expect(await check({})).toHaveLength(0);
  });

  it.each(['mixed', 'UNRESOLVED', 1, true])('refuses %s', async (status) => {
    const errors = await check({ outputLanguageStatus: status });
    expect(errors.map((e) => e.property)).toContain('outputLanguageStatus');
  });
});

describe('persistDraft — TASK-1181 WARNED on an unresolved note (OD-3)', () => {
  it('a first draft delivered unresolved is stored and marked WARNED', async () => {
    const { service, contextItemRepository } = build();
    await service
      .persistDraft(CID, { tenantId: TENANT, userId: 'harness', content: NOTE, outputLanguageStatus: 'unresolved' } as never)
      .catch(() => undefined);

    expect(contextItemRepository.create).toHaveBeenCalledTimes(1);
    const [created] = contextItemRepository.create.mock.calls[0] as unknown as [{ id: string }];
    expect(contextItemRepository.setGuardrailStatus).toHaveBeenCalledWith(created.id, 'WARNED', undefined);
  });

  it('a re-draft that replaces the content, delivered unresolved, marks the note WARNED', async () => {
    const { service, contextItemRepository } = build([draftRow('Earlier note.')]);
    await service
      .persistDraft(CID, { tenantId: TENANT, userId: 'harness', content: NOTE, outputLanguageStatus: 'unresolved' } as never)
      .catch(() => undefined);

    expect(contextItemRepository.updateWithVersion).toHaveBeenCalledTimes(1);
    expect(contextItemRepository.setGuardrailStatus).toHaveBeenCalledWith('note-1', 'WARNED', undefined);
  });

  it.each(['clean', 'repaired', 'skipped', undefined])('%s → no marker', async (status) => {
    const { service, contextItemRepository } = build();
    await service
      .persistDraft(CID, { tenantId: TENANT, userId: 'harness', content: NOTE, ...(status ? { outputLanguageStatus: status } : {}) } as never)
      .catch(() => undefined);

    expect(contextItemRepository.setGuardrailStatus).not.toHaveBeenCalled();
  });
});

describe('persistDraft — TASK-1181 AC-6 content counters on every RAW_SUMMARY write', () => {
  it('a new draft stamps the counters of the stored note', async () => {
    const { service, contextItemRepository } = build();
    await service.persistDraft(CID, { tenantId: TENANT, userId: 'harness', content: NOTE } as never).catch(() => undefined);

    const [created] = contextItemRepository.create.mock.calls[0] as unknown as [{ content: string; contentCharCount?: number; contentWordCount?: number }];
    expect(created.contentCharCount).toBe([...created.content].length);
    expect(created.contentWordCount).toBe(created.content.split(/\s+/).filter(Boolean).length);
  });

  it('a re-draft restamps them with the new content', async () => {
    const { service, contextItemRepository } = build([{ ...draftRow('Earlier note.'), contentCharCount: 13, contentWordCount: 2 }]);
    await service.persistDraft(CID, { tenantId: TENANT, userId: 'harness', content: NOTE } as never).catch(() => undefined);

    const [, entity] = contextItemRepository.updateWithVersion.mock.calls[0] as unknown as [
      string,
      { content: string; contentCharCount?: number; contentWordCount?: number },
    ];
    expect(entity.content).not.toBe('Earlier note.');
    expect(entity.contentCharCount).toBe([...entity.content].length);
    expect(entity.contentWordCount).toBe(entity.content.split(/\s+/).filter(Boolean).length);
  });

  it('the WITHHELD placeholder stamps a measured empty body', async () => {
    const { service, contextItemRepository } = build();
    await service.persistDraft(CID, { tenantId: TENANT, userId: 'harness', content: 'blocked', guardrailWithheld: { noticeId: 'n-1' } } as never);

    const [placeholder] = contextItemRepository.create.mock.calls[0] as unknown as [{ contentCharCount?: number; contentWordCount?: number }];
    expect(placeholder.contentCharCount).toBe(0);
    expect(placeholder.contentWordCount).toBe(0);
  });
});

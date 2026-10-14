/**
 * TASK-1068 (note-version contract) — the final note a client reads (`GET consultations/:id/summary/latest`,
 * the payload the ALaaS broker turns into `note.final`) names WHICH note and WHICH version it is, and why
 * that version exists: `noteId`, `noteVersion`, `encounterSeq`, `reason`. All optional and additive.
 *
 *  - the reason is STAMPED on the note row when the harness writes a version (`persistDraft`): v1 is
 *    `initial`; a re-draft after a FAILED governing run is `retry`; a supersede for a resumed recording is
 *    `resumed`; a supersede for an explicit regenerate is `regenerated`;
 *  - a version nobody stamped (a clinician / section edit) reads as `regenerated`, the nearest reason;
 *  - a note written while the consultation waited for review reads `review_resolved` once the wait is over.
 *
 * Driven through the real public methods with the repositories mocked. The notes are SYNTHETIC.
 */
import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@arcaai/domains', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...(await import('../../../guardrail-notice/__tests__/support/w0-domains')),
}));

import { ConsultationEntity, ConsultationProcessing, ConsultationStatus, ContextItemType, ResourceStatusType } from '@arcaai/domains';

import { SummaryService } from '../summary.service';
import { draftVersionReason, NOTE_VERSION_STAMP_KEY } from '../note-version-reason';
import { HarnessInternalService } from '../../harness/harness-internal.service';
import { HARNESS_DRAFT_SUBTYPE } from '../../harness/harness-draft.constants';
import { readGoverningEngineMarker, withGoverningEngineMarker } from '../../governing-engine';

const TENANT = '50000000-0000-0000-0000-000000000068';
const CID = '0199a000-0000-7000-8000-000000001068';
const ITEM = '0199a000-0000-7000-8000-0000000010aa';

const marker = (extra: Record<string, unknown> = {}) => ({
  governingEngine: { engine: 'tenant-workflow', workflowRunId: 'run-2', workflowDefinitionSlug: 'wf', ...extra },
});

describe('draftVersionReason — why the harness wrote this version', () => {
  it('v1 is the initial note, whatever started the run', () => {
    expect(draftVersionReason(1, null)).toBe('initial');
    expect(draftVersionReason(1, readGoverningEngineMarker(marker({ supersedeTriggerId: `refinalize:${ITEM}:v2` })))).toBe('initial');
  });

  it('a supersede for a resumed recording is `resumed`; one for an explicit regenerate is `regenerated`', () => {
    expect(draftVersionReason(2, readGoverningEngineMarker(marker({ supersededRunId: 'run-1', supersedeTriggerId: `refinalize:${ITEM}:v2` })))).toBe(
      'resumed',
    );
    expect(
      draftVersionReason(3, readGoverningEngineMarker(marker({ supersededRunId: 'run-1', supersedeTriggerId: `refinalize:${ITEM}:v2:job-9` }))),
    ).toBe('regenerated');
  });

  it('a re-draft by the run that replaced a FAILED (or timed-out) governing run is `retry`', () => {
    for (const status of ['FAILED', 'TIMED_OUT']) {
      expect(
        draftVersionReason(
          2,
          readGoverningEngineMarker(
            marker({ supersededRunId: 'run-1', supersededRunStatus: status, supersedeTriggerId: `refinalize:${ITEM}:v2:job-9` }),
          ),
        ),
      ).toBe('retry');
    }
  });

  it('a re-draft with no supersede on record (default engine / duplicate execution) is the nearest: `resumed`', () => {
    expect(draftVersionReason(2, null)).toBe('resumed');
    expect(draftVersionReason(2, readGoverningEngineMarker(marker()))).toBe('resumed');
  });
});

describe('governing marker — the superseded run’s outcome survives the supersede', () => {
  it('round-trips `supersededRunStatus`, and drops an unknown value', () => {
    const written = withGoverningEngineMarker(
      {},
      { workflowRunId: 'run-2', workflowDefinitionSlug: 'wf', supersededRunId: 'run-1', supersedeTriggerId: 't', supersededRunStatus: 'FAILED' },
    );
    expect(readGoverningEngineMarker(written)?.supersededRunStatus).toBe('FAILED');
    expect(readGoverningEngineMarker(marker({ supersededRunStatus: 'BOGUS' }))?.supersededRunStatus).toBeUndefined();
    expect(withGoverningEngineMarker({}, { workflowRunId: 'run-2', workflowDefinitionSlug: 'wf' }).governingEngine).not.toHaveProperty(
      'supersededRunStatus',
    );
  });
});

// ---------------------------------------------------------------------------------------------
// GET summary/latest
// ---------------------------------------------------------------------------------------------

function latestService(note: Record<string, unknown>, consultation: Record<string, unknown> | null = null) {
  const entity = {
    id: ITEM,
    consultationId: CID,
    type: 'summary',
    content: 'Assessment: cough.',
    dnaWritingStyleId: null,
    createdAt: new Date('2026-10-14T04:00:00.000Z'),
    updatedAt: new Date('2026-10-14T04:00:00.000Z'),
    version: 7,
    currentVersionNumber: 1,
    encounterSeq: 2,
    metaData: { subType: HARNESS_DRAFT_SUBTYPE },
    ...note,
  };
  const findById = vi.fn(async () => consultation);
  const args: unknown[] = new Array(39).fill(undefined);
  args[0] = { findLatestModifiedSummary: vi.fn().mockResolvedValue(null), findLatestRawSummary: vi.fn().mockResolvedValue(entity) };
  args[1] = { findById };
  args[5] = { get: vi.fn(() => undefined) };
  args[6] = { emit: vi.fn() };
  args[7] = { get: vi.fn((key: string) => (key === 'tenantId' ? TENANT : null)), set: vi.fn(), run: vi.fn((cb: () => unknown) => cb()) };
  const service = new (SummaryService as unknown as new (...a: unknown[]) => SummaryService)(...args);
  return { service, findById };
}

const stamp = (version: number, reason: string, reviewHeld?: boolean) => ({
  subType: HARNESS_DRAFT_SUBTYPE,
  [NOTE_VERSION_STAMP_KEY]: { version, reason, ...(reviewHeld ? { reviewHeld: true } : {}) },
});

describe('GET summary/latest — noteId, noteVersion, encounterSeq, reason', () => {
  it('names the note, its content version (not the OCC counter) and its encounter; v1 unstamped is `initial`', async () => {
    const { service, findById } = latestService({});
    const response = (await service.getLatestSummary(CID))!;
    expect(response).toMatchObject({ noteId: ITEM, noteVersion: 1, encounterSeq: 2, reason: 'initial', version: 7 });
    expect(findById).not.toHaveBeenCalled();
  });

  it('carries the reason stamped for THIS version', async () => {
    const { service } = latestService({ currentVersionNumber: 3, metaData: stamp(3, 'resumed') });
    expect(await service.getLatestSummary(CID)).toMatchObject({ noteVersion: 3, reason: 'resumed' });
  });

  it('a version nobody stamped (a clinician edit after the AI draft) reads as the nearest reason: `regenerated`', async () => {
    const { service } = latestService({ currentVersionNumber: 4, metaData: stamp(3, 'resumed') });
    expect(await service.getLatestSummary(CID)).toMatchObject({ noteVersion: 4, reason: 'regenerated' });
  });

  it('a note written under review reads `review_resolved` once the consultation no longer waits', async () => {
    const released = latestService(
      { currentVersionNumber: 2, metaData: stamp(2, 'retry', true) },
      { id: CID, processing: ConsultationProcessing.IDLE, processingReason: 'NOTE_READY' },
    );
    expect(await released.service.getLatestSummary(CID)).toMatchObject({ noteVersion: 2, reason: 'review_resolved' });

    const waiting = latestService(
      { currentVersionNumber: 2, metaData: stamp(2, 'retry', true) },
      { id: CID, processing: ConsultationProcessing.AWAITING_REVIEW, processingReason: 'GUARDRAIL_HOLD' },
    );
    expect(await waiting.service.getLatestSummary(CID)).toMatchObject({ noteVersion: 2, reason: 'retry' });
  });

  it('a note with no encounter carries no `encounterSeq`', async () => {
    const { service } = latestService({ encounterSeq: null });
    const response = (await service.getLatestSummary(CID))!;
    expect(response).not.toHaveProperty('encounterSeq');
    expect(response.noteId).toBe(ITEM);
  });
});

// ---------------------------------------------------------------------------------------------
// persistDraft stamps the reason
// ---------------------------------------------------------------------------------------------

function consultationRow(metadata: Record<string, unknown>, processing = ConsultationProcessing.SUMMARIZING, processingReason?: string) {
  return new ConsultationEntity({
    id: CID,
    tenantId: TENANT,
    patientId: 'patient-1',
    doctorId: 'doctor-1',
    appointmentDate: new Date('2026-10-14'),
    metadata,
    degradedReasons: [],
    status: ConsultationStatus.STOPPED,
    processing,
    processingReason,
    resourceStatus: ResourceStatusType.ENABLED,
    createdAt: new Date('2026-10-14'),
    updatedAt: new Date('2026-10-14'),
    createdBy: 'user-1',
    currentEncounterSeq: 1,
    version: 3,
  } as never);
}

function harness(consultation: ConsultationEntity, drafts: Array<Record<string, unknown>>) {
  const contextItemRepository = {
    findTranscripts: vi.fn(async () => []),
    findCaseNotes: vi.fn(async () => []),
    findWorknotes: vi.fn(async () => []),
    findAttachments: vi.fn(async () => []),
    findByType: vi.fn(async (_cid: string, type: string) => (type === ContextItemType.RAW_SUMMARY ? drafts : [])),
    findLatestPreSummaryWithDecryptedContent: vi.fn(async () => ({ entity: null, plaintext: null })),
    create: vi.fn(async (entity: Record<string, unknown>) => entity),
    setGuardrailStatus: vi.fn(async () => undefined),
    updateWithVersion: vi.fn(async () => undefined),
    encryptContentIntoEntity: vi.fn(),
  };
  const positional: unknown[] = [
    contextItemRepository,
    { findById: vi.fn(async () => consultation) },
    { findByConsultation: vi.fn().mockResolvedValue([]), findByContextItem: vi.fn().mockResolvedValue([]) },
    { findByContextItem: vi.fn(), create: vi.fn(), updateWithVersion: vi.fn(), encryptFieldsIntoEntity: vi.fn() },
    { assemble: vi.fn(async () => ({ systemPrompt: 'S', userPrompt: 'U' })) },
    { findById: vi.fn() },
    { append: vi.fn().mockResolvedValue({ id: 'audit-1' }) },
    {
      run: vi.fn((...args: unknown[]) => ((args.length === 1 ? args[0] : args[1]) as () => unknown)()),
      set: vi.fn(),
      get: vi.fn(() => undefined),
    },
    ...Array.from({ length: 16 }, () => undefined),
    { emit: vi.fn() },
    undefined,
    undefined,
    undefined,
    { assertContentWritable: vi.fn(), setProcessing: vi.fn() },
    undefined,
    { findAll: vi.fn(async () => []) },
  ];
  const service = new (HarnessInternalService as unknown as new (...args: unknown[]) => HarnessInternalService)(...positional);
  return { service, contextItemRepository };
}

const draft = (content: string) => ({
  id: ITEM,
  type: ContextItemType.RAW_SUMMARY,
  encounterSeq: 1,
  content,
  version: 4,
  currentVersionNumber: 1,
  metaData: { subType: HARNESS_DRAFT_SUBTYPE },
  createdAt: new Date('2026-10-14T10:00:00Z'),
});

const stampOf = (row: unknown) => ((row as { metaData?: Record<string, unknown> }).metaData ?? {})[NOTE_VERSION_STAMP_KEY];

describe('persistDraft — stamps why the version exists', () => {
  it('the first draft is stamped `initial` at v1, keeping the harness ownership marker', async () => {
    const { service, contextItemRepository } = harness(consultationRow(marker()), []);
    await service.persistDraft(CID, { tenantId: TENANT, userId: 'harness', content: 'First note.' } as never).catch(() => undefined);
    const [created] = contextItemRepository.create.mock.calls[0] as unknown as [Record<string, unknown>];
    expect(stampOf(created)).toEqual({ version: 1, reason: 'initial' });
    expect((created.metaData as Record<string, unknown>).subType).toBe(HARNESS_DRAFT_SUBTYPE);
  });

  it('a re-draft by the run that superseded for a resumed recording is stamped `resumed` at v2', async () => {
    const consultation = consultationRow(marker({ supersededRunId: 'run-1', supersedeTriggerId: `refinalize:${ITEM}:v2` }));
    const { service, contextItemRepository } = harness(consultation, [draft('First note.')]);
    await service.persistDraft(CID, { tenantId: TENANT, userId: 'harness', content: 'Whole-visit note.' } as never).catch(() => undefined);
    const [, row] = contextItemRepository.updateWithVersion.mock.calls[0] as unknown as [string, Record<string, unknown>];
    expect(stampOf(row)).toEqual({ version: 2, reason: 'resumed' });
  });

  it('a note written while the consultation waits for review (a guardrail hold) is stamped `reviewHeld`', async () => {
    const consultation = consultationRow(marker(), ConsultationProcessing.AWAITING_REVIEW, 'GUARDRAIL_HOLD');
    const { service, contextItemRepository } = harness(consultation, []);
    await service.persistDraft(CID, { tenantId: TENANT, userId: 'harness', content: 'Held note.' } as never).catch(() => undefined);
    const [created] = contextItemRepository.create.mock.calls[0] as unknown as [Record<string, unknown>];
    expect(stampOf(created)).toEqual({ version: 1, reason: 'initial', reviewHeld: true });
  });

  it('an identical re-delivery is not a revision: no new stamp', async () => {
    const { service, contextItemRepository } = harness(consultationRow(marker()), [draft('Same note.')]);
    await service.persistDraft(CID, { tenantId: TENANT, userId: 'harness', content: 'Same note.' } as never).catch(() => undefined);
    const call = contextItemRepository.updateWithVersion.mock.calls[0] as unknown as [string, Record<string, unknown>] | undefined;
    if (call) expect(stampOf(call[1])).toBeUndefined();
  });
});

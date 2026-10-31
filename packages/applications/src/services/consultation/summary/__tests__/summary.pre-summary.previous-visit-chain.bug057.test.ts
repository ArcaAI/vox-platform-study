/**
 * BUG-057 — a revisit's warm-start PRE-SUMMARY is fed by the previous visit it names.
 *
 * Since BUG-009 a revisit that names its previous visit is a NEW consultation with no case notes of
 * its own, so the pre-summary used to stop at "No case notes found" and the card said "Nothing to
 * summarise" over a signed previous visit. Owner decisions (2026-10-31, Tap Huynh): OD-1 the named
 * parent's authoritative note plus its ancestors' notes, up to the depth cap, in the capped history
 * block; OD-2 a named parent with no readable note says so (`previous_visit_no_note`).
 *
 * Assertions are on what reaches `PromptAssemblyService.assemble`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ContextItemType } from '@arcaai/domains';

import { degradeCode, PRE_SUMMARY_DEGRADE_FALLBACK } from '../../live-documentation/degrade-codes';
import { SummaryService } from '../summary.service';

const TENANT = 'tenant-057';
const PATIENT = 'patient-057';
const CID = 'c-revisit';
const PARENT = 'c-previous';
const GRANDPARENT = 'c-first';

interface Row {
  id: string;
  tenantId?: string;
  patientId?: string;
  appointmentDate?: Date;
  parentConsultationId?: string | null;
  status?: string;
  createdAt?: Date;
}

interface Wiring {
  ownCaseNotes?: string[];
  rows?: Row[];
  notes?: Record<string, Partial<Record<ContextItemType, string>>>;
}

const subject = (overrides: Partial<Row> = {}): Row => ({
  id: CID,
  tenantId: TENANT,
  patientId: PATIENT,
  appointmentDate: new Date('2026-10-20T00:00:00.000Z'),
  parentConsultationId: PARENT,
  ...overrides,
});
const parent = (overrides: Partial<Row> = {}): Row => ({
  id: PARENT,
  tenantId: TENANT,
  patientId: PATIENT,
  appointmentDate: new Date('2026-10-12T00:00:00.000Z'),
  parentConsultationId: null,
  status: 'CLOSED_COMPLETE',
  createdAt: new Date('2026-10-12T05:00:00.000Z'),
  ...overrides,
});

function buildService(wiring: Wiring = {}) {
  const assemble = vi
    .fn()
    .mockResolvedValue({ userPrompt: 'assembled', systemPrompt: '', hyperparameters: {}, responseFormat: null, resolvedFrom: 'tenant' });
  const rows = new Map((wiring.rows ?? [subject(), parent()]).map((row) => [row.id, row]));
  const notes = wiring.notes ?? { [PARENT]: { [ContextItemType.SIGNED_NOTE]: 'PARENT-SIGNED: tennis elbow, Diclofenac [S4 E1]' } };

  const contextItemRepository = {
    findCaseNotes: vi.fn(async () => (wiring.ownCaseNotes ?? []).map((content, index) => ({ id: `cn-${index}`, content }))),
    findByType: vi.fn(async (consultationId: string, type: ContextItemType) => {
      const text = notes[consultationId]?.[type];
      return text ? [{ content: text, createdAt: new Date() }] : [];
    }),
    findLatestByKindKey: vi.fn(async () => null),
    findLatestPreSummaryWithDecryptedContent: vi.fn(async () => ({ entity: null, plaintext: null })),
    create: vi.fn(async (entity: unknown) => ({ ...(entity as object), id: 'ctx-new', createdAt: new Date(), updatedAt: new Date() })),
    encryptContentIntoEntity: vi.fn(),
  };
  const consultationRepository = {
    findById: vi.fn(async (id: string) => {
      const row = rows.get(id);
      if (!row) throw new Error('DataNotFound');
      return { doctorId: 'doctor-1', departmentId: 'dept-1', metadata: null, ...row };
    }),
  };

  const service = new SummaryService(
    contextItemRepository as never,
    consultationRepository as never,
    { create: vi.fn(), encryptFieldsIntoEntity: vi.fn() } as never,
    { create: vi.fn() } as never,
    { axiosRef: { post: vi.fn().mockResolvedValue({ data: { summary: 'generated', modelName: 'm' } }) } } as never,
    { get: vi.fn((k: string) => (k === 'TEXT_URL' ? 'http://text' : k === 'NLP_URL' ? 'http://nlp' : undefined)) } as never,
    { emit: vi.fn() } as never,
    { get: vi.fn((k: string) => (k === 'tenantId' ? TENANT : k === 'user' ? { id: 'user-1' } : null)), set: vi.fn() } as never,
    { create: vi.fn(), encryptFieldsIntoEntity: vi.fn() } as never,
    { assemble } as never,
    undefined,
    undefined,
    undefined,
    undefined,
    { resolveTextSelection: vi.fn().mockResolvedValue({ provider: 'lm-studio', model: 'm' }) } as never,
  );
  return { service, assemble };
}

const paramsOf = (assemble: ReturnType<typeof vi.fn>) => assemble.mock.calls[0][0] as Record<string, unknown>;

beforeEach(() => vi.clearAllMocks());

describe('BUG-057 — generatePreSummary reads the named previous visit', () => {
  it('AC-1: a revisit with no case notes of its own summarises the parent note, dated and uncited', async () => {
    const { service, assemble } = buildService();

    await expect(service.generatePreSummary(CID, {} as never)).resolves.toBeDefined();

    expect(paramsOf(assemble).previousVisits).toBe('2026-10-12 · Previous visit · status CLOSED_COMPLETE\nPARENT-SIGNED: tennis elbow, Diclofenac');
  });

  it('AC-2: ancestors above the parent follow it, newest first', async () => {
    const { service, assemble } = buildService({
      rows: [
        subject(),
        parent({ parentConsultationId: GRANDPARENT }),
        parent({ id: GRANDPARENT, appointmentDate: new Date('2026-09-01T00:00:00.000Z'), status: 'CLOSED_INCOMPLETE' }),
      ],
      notes: {
        [PARENT]: { [ContextItemType.MODIFIED_SUMMARY]: 'PARENT-MODIFIED' },
        [GRANDPARENT]: { [ContextItemType.RAW_SUMMARY]: 'FIRST-RAW' },
      },
    });

    await service.generatePreSummary(CID, {} as never);

    expect(paramsOf(assemble).previousVisits).toBe(
      '2026-10-12 · Previous visit · status CLOSED_COMPLETE\nPARENT-MODIFIED\n\n2026-09-01 · Earlier visit · status CLOSED_INCOMPLETE\nFIRST-RAW',
    );
  });

  it("AC-2: another patient's row ends the chain and contributes nothing", async () => {
    const { service } = buildService({ rows: [subject(), parent({ patientId: 'someone-else' })] });

    const failure = await service.generatePreSummary(CID, {} as never).catch((error: unknown) => error);

    expect(degradeCode(failure, PRE_SUMMARY_DEGRADE_FALLBACK)).toBe('previous_visit_no_note');
  });

  it('AC-3: a same-day parent stays in the prequel only, and is enough to summarise', async () => {
    const { service, assemble } = buildService({ rows: [subject(), parent({ appointmentDate: new Date('2026-10-20T00:00:00.000Z') })] });

    await service.generatePreSummary(CID, {} as never);

    const params = paramsOf(assemble);
    expect(params.sameDayPrequelSummary).toContain('PARENT-SIGNED: tennis elbow, Diclofenac');
    expect(params.previousVisits).toBeUndefined();
  });

  it('AC-4: own case notes and the parent note both reach the prompt', async () => {
    const { service, assemble } = buildService({ ownCaseNotes: ['Pasted: BP 130/85 last week'] });

    await service.generatePreSummary(CID, {} as never);

    expect(paramsOf(assemble).caseNotes).toEqual(['Pasted: BP 130/85 last week']);
    expect(paramsOf(assemble).previousVisits).toContain('PARENT-SIGNED');
  });

  it('AC-5 (OD-2): a named parent with no readable note degrades as previous_visit_no_note', async () => {
    const { service, assemble } = buildService({ notes: {} });

    const failure = await service.generatePreSummary(CID, {} as never).catch((error: unknown) => error);

    expect(degradeCode(failure, PRE_SUMMARY_DEGRADE_FALLBACK)).toBe('previous_visit_no_note');
    expect(assemble).not.toHaveBeenCalled();
  });

  it('review #1: an explicit caseNoteIds selection that picks nothing is not widened by the chain', async () => {
    const { service, assemble } = buildService({ ownCaseNotes: ['Own note'] });

    const failure = await service.generatePreSummary(CID, { caseNoteIds: ['not-a-note'] } as never).catch((error: unknown) => error);

    expect(degradeCode(failure, PRE_SUMMARY_DEGRADE_FALLBACK)).toBe('no_case_notes');
    expect(assemble).not.toHaveBeenCalled();
  });

  it('review #1: a selection that picks a note gets the chain alongside, as the same-day prequel always has', async () => {
    const { service, assemble } = buildService({ ownCaseNotes: ['Own note'] });

    await service.generatePreSummary(CID, { caseNoteIds: ['cn-0'] } as never);

    expect(paramsOf(assemble).caseNotes).toEqual(['Own note']);
    expect(paramsOf(assemble).previousVisits).toContain('PARENT-SIGNED');
  });

  it('BUG-069: the other selected visits reach the prompt beside the parent', async () => {
    const { service, assemble } = buildService({
      rows: [
        { ...subject(), metadata: { previousVisitRefs: [GRANDPARENT] } } as Row,
        parent(),
        parent({ id: GRANDPARENT, appointmentDate: new Date('2026-09-01T00:00:00.000Z') }),
      ],
      notes: {
        [PARENT]: { [ContextItemType.SIGNED_NOTE]: 'PARENT-SIGNED' },
        [GRANDPARENT]: { [ContextItemType.SIGNED_NOTE]: 'SELECTED-SIGNED' },
      },
    });

    await service.generatePreSummary(CID, {} as never);

    expect(paramsOf(assemble).previousVisits).toBe(
      '2026-10-12 · Previous visit · status CLOSED_COMPLETE\nPARENT-SIGNED\n\n2026-09-01 · Previous visit · status CLOSED_COMPLETE\nSELECTED-SIGNED',
    );
  });

  it('AC-5: a first visit with nothing to summarise keeps no_case_notes', async () => {
    const { service } = buildService({ rows: [subject({ parentConsultationId: null })] });

    const failure = await service.generatePreSummary(CID, {} as never).catch((error: unknown) => error);

    expect(degradeCode(failure, PRE_SUMMARY_DEGRADE_FALLBACK)).toBe('no_case_notes');
  });
});

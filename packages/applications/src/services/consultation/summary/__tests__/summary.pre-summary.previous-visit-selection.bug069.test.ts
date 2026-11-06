/**
 * BUG-069 — every previous visit a clinician ticks reaches the pre-summary prompt.
 *
 * Composes the two real halves: `resolvePreviousVisitSelection` (what `ConsultationService.getOrCreate`
 * stamps at open) -> the `previousVisitRefs` marker on the new row -> `SummaryService.generatePreSummary`.
 * Assertions are on what reaches `PromptAssemblyService.assemble`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ContextItemType } from '@arcaai/domains';

import { degradeCode, PRE_SUMMARY_DEGRADE_FALLBACK } from '../../live-documentation/degrade-codes';
import { SummaryService } from '../summary.service';
import { withPreviousVisitRefs } from '../../consultation/previous-visit-refs';
import { resolvePreviousVisitSelection } from '../../consultation/previous-visit-selection';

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

const day = (n: number) => new Date(Date.UTC(2026, 8, n));
const visit = (id: string, n: number, extra: Partial<Row> = {}): Row =>
  parent({ id, appointmentDate: day(n), createdAt: day(n), parentConsultationId: null, ...extra });

/** The open step: resolve the selection against the same rows, then stamp the marker on the new row. */
async function openWith(rows: Row[], picked: string[]) {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const repo = { findById: async (id: string) => byId.get(id) ?? null };
  const selection = await resolvePreviousVisitSelection(repo, TENANT, PATIENT, { previousConsultationIds: picked });
  const metadata = selection.previousVisitRefs.length ? withPreviousVisitRefs({}, selection.previousVisitRefs) : null;
  return { ...subject({ parentConsultationId: selection.parentConsultationId }), metadata } as Row;
}

const noteFor = (id: string) => ({ [id]: { [ContextItemType.SIGNED_NOTE]: `NOTE-${id}` } });

describe('BUG-069 — selected previous visits feed the pre-summary', () => {
  it('three unlinked visits: all three notes reach the prompt, newest first', async () => {
    const rows = [visit('v1', 1), visit('v2', 10), visit('v3', 20)];
    const row = await openWith(rows, ['v1', 'v3', 'v2']);
    const { service, assemble } = buildService({ rows: [row, ...rows], notes: Object.assign({}, ...rows.map((r) => noteFor(r.id))) });

    await service.generatePreSummary(CID, {} as never);

    const text = paramsOf(assemble).previousVisits as string;
    expect(text.indexOf('NOTE-v3')).toBeGreaterThanOrEqual(0);
    expect(text.indexOf('NOTE-v3')).toBeLessThan(text.indexOf('NOTE-v2'));
    expect(text.indexOf('NOTE-v2')).toBeLessThan(text.indexOf('NOTE-v1'));
  });

  it('five selected visits, each with a deep ancestor chain: every selected visit is kept', async () => {
    const picked = ['s1', 's2', 's3', 's4', 's5'];
    const rows = [
      ...picked.map((id, i) => visit(id, 10 + i, { parentConsultationId: `${id}-anc` })),
      ...picked.map((id, i) => visit(`${id}-anc`, 1 + i)),
    ];
    const row = await openWith(rows, picked);
    const { service, assemble } = buildService({ rows: [row, ...rows], notes: Object.assign({}, ...rows.map((r) => noteFor(r.id))) });

    await service.generatePreSummary(CID, {} as never);

    const text = paramsOf(assemble).previousVisits as string;
    for (const id of picked) expect(text).toMatch(new RegExp(`NOTE-${id}(\\n|$)`));
  });

  it('a selected visit with no note does not hide the others', async () => {
    const rows = [visit('v1', 1), visit('v2', 10), visit('v3', 20)];
    const row = await openWith(rows, ['v1', 'v2', 'v3']);
    const { service, assemble } = buildService({ rows: [row, ...rows], notes: { ...noteFor('v1'), ...noteFor('v3') } });

    await service.generatePreSummary(CID, {} as never);

    const text = paramsOf(assemble).previousVisits as string;
    expect(text).toContain('NOTE-v3');
    expect(text).toContain('NOTE-v1');
  });
});

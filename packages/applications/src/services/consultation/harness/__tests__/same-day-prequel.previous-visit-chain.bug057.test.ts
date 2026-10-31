/**
 * BUG-057 (OD-1, 2026-10-31, Tap Huynh) — `resolvePreviousVisitChain`: the named parent's note and its
 * ancestors' notes, for a revisit's pre-summary, as `previous_case_notes_summary` records.
 */
import { describe, expect, it, vi } from 'vitest';
import { ContextItemType } from '@arcaai/domains';

import { resolvePreviousVisitChain, SAME_DAY_PREQUEL_MAX_DEPTH } from '../same-day-prequel';

const TENANT = 't-1';
const PATIENT = 'p-1';

interface Row {
  id: string;
  tenantId?: string;
  patientId?: string;
  appointmentDate?: Date | string;
  parentConsultationId?: string | null;
  status?: string;
}

const row = (id: string, parentConsultationId: string | null, day: string, overrides: Partial<Row> = {}): Row => ({
  id,
  tenantId: TENANT,
  patientId: PATIENT,
  appointmentDate: day,
  parentConsultationId,
  status: 'CLOSED_COMPLETE',
  ...overrides,
});

function readers(rows: Row[], notes: Record<string, string>) {
  const byId = new Map(rows.map((entry) => [entry.id, entry]));
  return {
    consultationRepository: {
      findById: vi.fn(async (id: string) => {
        const found = byId.get(id);
        if (!found) throw new Error('DataNotFound');
        return found;
      }),
    },
    contextItemRepository: {
      findByType: vi.fn(async (id: string, type: ContextItemType) =>
        type === ContextItemType.SIGNED_NOTE && notes[id] ? [{ content: notes[id], createdAt: new Date() }] : [],
      ),
    },
  };
}

const subject = row('c-0', 'c-1', '2026-10-20');

describe('BUG-057 — resolvePreviousVisitChain', () => {
  it('renders the parent then each ancestor, newest first, uncited, with a dated heading', async () => {
    const chain = await resolvePreviousVisitChain(
      readers([row('c-1', 'c-2', '2026-10-12'), row('c-2', null, '2026-09-01', { status: 'CLOSED_INCOMPLETE' })], {
        'c-1': 'Parent note [S3 E1]',
        'c-2': 'First note',
      }),
      subject,
    );

    expect(chain).toEqual({
      records: [
        '2026-10-12 · Previous visit · status CLOSED_COMPLETE\nParent note',
        '2026-09-01 · Earlier visit · status CLOSED_INCOMPLETE\nFirst note',
      ],
      namedParentHasNote: true,
    });
  });

  it('skips a same-day ancestor (the prequel carries it) but keeps walking past it', async () => {
    const chain = await resolvePreviousVisitChain(
      readers([row('c-1', 'c-2', '2026-10-20'), row('c-2', null, '2026-10-01')], { 'c-1': 'Morning note', 'c-2': 'Older note' }),
      subject,
    );

    expect(chain.records).toEqual(['2026-10-01 · Earlier visit · status CLOSED_COMPLETE\nOlder note']);
    expect(chain.namedParentHasNote).toBe(true);
  });

  it("stops at another patient's or another tenant's row", async () => {
    const otherPatient = await resolvePreviousVisitChain(
      readers([row('c-1', null, '2026-10-12', { patientId: 'p-2' })], { 'c-1': 'Foreign' }),
      subject,
    );
    const otherTenant = await resolvePreviousVisitChain(
      readers([row('c-1', null, '2026-10-12', { tenantId: 't-2' })], { 'c-1': 'Foreign' }),
      subject,
    );

    expect(otherPatient).toEqual({ records: [], namedParentHasNote: false });
    expect(otherTenant).toEqual({ records: [], namedParentHasNote: false });
  });

  it('is cycle-safe and capped at the depth limit', async () => {
    const rows = Array.from({ length: SAME_DAY_PREQUEL_MAX_DEPTH + 3 }, (_, index) =>
      row(`c-${index + 1}`, `c-${index + 2}`, `2026-09-${String(20 - index).padStart(2, '0')}`),
    );
    rows.push(row('c-cycle', 'c-0', '2026-08-01'));
    const notes = Object.fromEntries(rows.map((entry) => [entry.id, `note ${entry.id}`]));

    const chain = await resolvePreviousVisitChain(readers(rows, notes), subject);

    expect(chain.records).toHaveLength(SAME_DAY_PREQUEL_MAX_DEPTH);
  });

  it('reports a named parent with no note, and never throws on an unreadable row', async () => {
    const noNote = await resolvePreviousVisitChain(
      readers([row('c-1', 'c-2', '2026-10-12'), row('c-2', null, '2026-09-01')], { 'c-2': 'First' }),
      subject,
    );
    const missing = await resolvePreviousVisitChain(readers([], {}), subject);

    expect(noNote).toEqual({ records: ['2026-09-01 · Earlier visit · status CLOSED_COMPLETE\nFirst'], namedParentHasNote: false });
    expect(missing).toEqual({ records: [], namedParentHasNote: false });
  });

  it('answers nothing for a first visit', async () => {
    expect(await resolvePreviousVisitChain(readers([], {}), { ...subject, parentConsultationId: null })).toEqual({
      records: [],
      namedParentHasNote: false,
    });
  });
});

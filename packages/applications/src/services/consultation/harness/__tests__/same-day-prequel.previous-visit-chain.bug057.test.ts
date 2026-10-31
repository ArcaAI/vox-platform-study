/**
 * BUG-057 (OD-1, 2026-10-31, Tap Huynh) — `resolveRevisitHistory`: the named parent's note and its
 * ancestors' notes, for a revisit's pre-summary, as `previous_case_notes_summary` records, and the
 * same-day prequel, from ONE walk.
 */
import { describe, expect, it, vi } from 'vitest';
import { ContextItemType } from '@arcaai/domains';

import { resolveRevisitHistory, resolveSameDayPrequel, SAME_DAY_PREQUEL_MAX_DEPTH } from '../same-day-prequel';

const TENANT = 't-1';
const PATIENT = 'p-1';

interface Row {
  id: string;
  tenantId?: string;
  patientId?: string;
  appointmentDate?: Date | string;
  parentConsultationId?: string | null;
  status?: string;
  createdAt?: Date;
}

const row = (id: string, parentConsultationId: string | null, day: string, overrides: Partial<Row> = {}): Row => ({
  id,
  tenantId: TENANT,
  patientId: PATIENT,
  appointmentDate: day,
  parentConsultationId,
  status: 'CLOSED_COMPLETE',
  createdAt: new Date(`${day}T04:15:00.000Z`),
  ...overrides,
});

function readers(rows: Row[], notes: Record<string, string>) {
  const byId = new Map(rows.map((entry) => [entry.id, entry]));
  return {
    consultationRepository: {
      findById: vi.fn(async (id: string) => {
        const found = byId.get(id);
        if (!found) throw new Error('DataNotFound');
        // A fresh row per read, as a real repository returns.
        return { ...found };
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

describe('BUG-057 — resolveRevisitHistory', () => {
  it('renders the parent then each ancestor, newest first, uncited, with a dated heading', async () => {
    const history = await resolveRevisitHistory(
      readers([row('c-1', 'c-2', '2026-10-12'), row('c-2', null, '2026-09-01', { status: 'CLOSED_INCOMPLETE' })], {
        'c-1': 'Parent note [S3 E1]',
        'c-2': 'First note',
      }),
      subject,
    );

    expect(history.previousVisits).toEqual([
      '2026-10-12 · Previous visit · status CLOSED_COMPLETE\nParent note',
      '2026-09-01 · Earlier visit · status CLOSED_INCOMPLETE\nFirst note',
    ]);
    expect(history.prequel.hasSameDayPrequel).toBe(false);
  });

  it('puts a same-day ancestor in the prequel only, keeps walking past it, and walks once', async () => {
    const wired = readers([row('c-1', 'c-2', '2026-10-20'), row('c-2', null, '2026-10-01')], { 'c-1': 'Morning note', 'c-2': 'Older note' });

    const history = await resolveRevisitHistory(wired, subject, { timeZone: 'UTC' });

    expect(history.previousVisits).toEqual(['2026-10-01 · Earlier visit · status CLOSED_COMPLETE\nOlder note']);
    expect(history.prequel).toEqual(
      await resolveSameDayPrequel(readers([row('c-1', 'c-2', '2026-10-20')], { 'c-1': 'Morning note' }), subject, { timeZone: 'UTC' }),
    );
    expect(history.prequel.summary).toContain('Morning note');
    // One walk, one note read per ancestor.
    expect(wired.consultationRepository.findById).toHaveBeenCalledTimes(2);
    expect(new Set(wired.contextItemRepository.findByType.mock.calls.map(([id, type]) => `${id}:${type}`)).size).toBe(
      wired.contextItemRepository.findByType.mock.calls.length,
    );
  });

  it("stops at another patient's or another tenant's row", async () => {
    const otherPatient = await resolveRevisitHistory(readers([row('c-1', null, '2026-10-12', { patientId: 'p-2' })], { 'c-1': 'Foreign' }), subject);
    const otherTenant = await resolveRevisitHistory(readers([row('c-1', null, '2026-10-12', { tenantId: 't-2' })], { 'c-1': 'Foreign' }), subject);

    expect(otherPatient.previousVisits).toEqual([]);
    expect(otherTenant.previousVisits).toEqual([]);
  });

  it('is cycle-safe and capped at the depth limit', async () => {
    const rows = Array.from({ length: SAME_DAY_PREQUEL_MAX_DEPTH + 3 }, (_, index) =>
      row(`c-${index + 1}`, `c-${index + 2}`, `2026-09-${String(20 - index).padStart(2, '0')}`),
    );
    rows.push(row('c-cycle', 'c-0', '2026-08-01'));
    const notes = Object.fromEntries(rows.map((entry) => [entry.id, `note ${entry.id}`]));

    const history = await resolveRevisitHistory(readers(rows, notes), subject);

    expect(history.previousVisits).toHaveLength(SAME_DAY_PREQUEL_MAX_DEPTH);
  });

  it('skips a parent with no note, and never throws on an unreadable row or a failing note read', async () => {
    const noNote = await resolveRevisitHistory(
      readers([row('c-1', 'c-2', '2026-10-12'), row('c-2', null, '2026-09-01')], { 'c-2': 'First' }),
      subject,
    );
    const missing = await resolveRevisitHistory(readers([], {}), subject);
    const failing = readers([row('c-1', null, '2026-10-12')], {});
    failing.contextItemRepository.findByType.mockRejectedValue(new Error('store down'));

    expect(noNote.previousVisits).toEqual(['2026-09-01 · Earlier visit · status CLOSED_COMPLETE\nFirst']);
    expect(missing.previousVisits).toEqual([]);
    expect((await resolveRevisitHistory(failing, subject)).previousVisits).toEqual([]);
  });

  it('answers nothing for a first visit', async () => {
    const history = await resolveRevisitHistory(readers([], {}), { ...subject, parentConsultationId: null });

    expect(history.previousVisits).toEqual([]);
    expect(history.prequel.hasSameDayPrequel).toBe(false);
  });
});

describe('BUG-069 — resolveRevisitHistory reads the other selected visits too', () => {
  const selecting = (refs: string[]) => ({ ...subject, metadata: { previousVisitRefs: refs } });

  it('adds each selected visit (Previous visit) and its ancestors (Earlier visit), newest first', async () => {
    const history = await resolveRevisitHistory(
      readers([row('c-1', null, '2026-10-12'), row('x-1', 'x-2', '2026-09-15'), row('x-2', null, '2026-08-01')], {
        'c-1': 'Parent note',
        'x-1': 'Selected note',
        'x-2': 'Its earlier note',
      }),
      selecting(['x-1']),
    );

    expect(history.previousVisits).toEqual([
      '2026-10-12 · Previous visit · status CLOSED_COMPLETE\nParent note',
      '2026-09-15 · Previous visit · status CLOSED_COMPLETE\nSelected note',
      '2026-08-01 · Earlier visit · status CLOSED_COMPLETE\nIts earlier note',
    ]);
  });

  it('drops a selected visit of another patient or tenant, a deleted one, and the subject itself', async () => {
    const history = await resolveRevisitHistory(
      readers(
        [
          row('c-1', null, '2026-10-12'),
          row('x-other', null, '2026-09-01', { patientId: 'p-2' }),
          row('x-foreign', null, '2026-09-02', { tenantId: 't-2' }),
        ],
        { 'c-1': 'Parent note', 'x-other': 'Foreign', 'x-foreign': 'Foreign' },
      ),
      selecting(['x-other', 'x-foreign', 'x-deleted', 'c-0']),
    );

    expect(history.previousVisits).toEqual(['2026-10-12 · Previous visit · status CLOSED_COMPLETE\nParent note']);
  });

  it('counts each visit once when the chains meet, and keeps the selected visits within the cap (OD-3)', async () => {
    const parentChain = Array.from({ length: SAME_DAY_PREQUEL_MAX_DEPTH }, (_, index) =>
      row(`c-${index + 1}`, index + 1 < SAME_DAY_PREQUEL_MAX_DEPTH ? `c-${index + 2}` : null, `2026-09-${String(25 - index).padStart(2, '0')}`),
    );
    const notes = Object.fromEntries([...parentChain.map((entry) => [entry.id, `note ${entry.id}`]), ['x-1', 'note x-1']]);

    const history = await resolveRevisitHistory(readers([...parentChain, row('x-1', 'c-2', '2026-08-01')], notes), selecting(['x-1']));

    expect(history.previousVisits).toHaveLength(SAME_DAY_PREQUEL_MAX_DEPTH);
    expect(history.previousVisits.some((record) => record.endsWith('note x-1'))).toBe(true);
    expect(new Set(history.previousVisits).size).toBe(history.previousVisits.length);
  });

  it('review #1: a selected visit that is also a same-day ancestor appears once, in the prequel only', async () => {
    // P (the parent) and its parent G are both on the visit's day; the clinician ticked both.
    const history = await resolveRevisitHistory(
      readers([row('c-1', 'c-g', '2026-10-20'), row('c-g', null, '2026-10-20')], { 'c-1': 'P note', 'c-g': 'G note' }),
      selecting(['c-g']),
      { timeZone: 'UTC' },
    );

    expect(history.prequel.summary.match(/G note/g)).toHaveLength(1);
    expect(history.previousVisits.join('\n')).not.toContain('G note');
    expect(history.previousVisits.join('\n')).not.toContain('P note');
  });
});


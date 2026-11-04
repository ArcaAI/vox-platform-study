/** TASK-1149 AC-1, AC-3 — what the list shows and what it may count. */
import { describe, expect, it } from 'vitest';
import type { ConsultationLiveSession } from '@arcaai/types';
import type { Consultation } from '../../api/types';
import type { LiveRow } from '../../live/live-model';
import { buildConsultationsList, type ListFilters, type ListShow } from '../consultations-list-model';

const NOW = Date.parse('2026-11-04T10:00:00.000Z');

function liveRow(overrides: Partial<ConsultationLiveSession> = {}): LiveRow {
  return {
    id: 'live-1',
    patientId: 'pt-1',
    doctorId: 'd-1',
    doctor: null,
    departmentId: 'dep-1',
    department: null,
    status: 'RECORDING',
    processing: 'IDLE',
    processingReason: null,
    encounterCount: 1,
    currentEncounterSeq: 1,
    version: 1,
    stateSince: '2026-11-04T09:59:00.000Z',
    lastSegmentAt: '2026-11-04T09:59:50.000Z',
    governingRunStatus: null,
    autoCloseAt: null,
    lastChangeAt: '2026-11-04T09:59:00.000Z',
    ...overrides,
  };
}

function listed(id: string, status: Consultation['status'], overrides: Partial<Consultation> = {}): Consultation {
  return { id, patientId: 'pt-9', doctorId: 'd-9', appointmentDate: '2026-11-04', status, createdAt: '2026-11-04T08:00:00.000Z', updatedAt: '2026-11-04T09:00:00.000Z', ...overrides };
}

function build(options: { rows?: LiveRow[]; page?: Consultation[]; total?: number; filters?: ListFilters; show?: ListShow; truncated?: boolean; liveTotal?: number; noLive?: boolean } = {}) {
  const rows = options.rows ?? [liveRow()];
  return buildConsultationsList({
    pageRows: options.page ?? [],
    total: 'total' in options ? options.total : 10,
    filters: options.filters ?? {},
    show: options.show ?? 'all',
    live: options.noLive ? null : { rows, total: options.liveTotal ?? rows.length, truncated: options.truncated ?? false, silentAfterMs: 180_000, now: NOW },
  });
}

describe('rows', () => {
  it('orders the live groups, then Finished, whatever order they arrive in', () => {
    const model = build({
      rows: [liveRow({ id: 'after', status: 'STOPPED' }), liveRow({ id: 'in' }), liveRow({ id: 'bad', processing: 'FAILED' })],
      page: [listed('done', 'APPROVED')],
    });
    expect(model.rows.map((row) => [row.id, row.group])).toEqual([
      ['bad', 'attention'],
      ['in', 'session'],
      ['after', 'after'],
      ['done', 'done'],
    ]);
  });

  it.each(['OPEN', 'RECORDING', 'PAUSED', 'STOPPED'] as const)('keeps a listed %s row out of Finished', (status) => {
    expect(build({ rows: [], page: [listed('x', status)] }).rows).toEqual([]);
  });

  it.each(['APPROVED', 'CLOSED_COMPLETE', 'CLOSED_INCOMPLETE'] as const)('lists a %s row in Finished', (status) => {
    expect(build({ rows: [], page: [listed('x', status)] }).rows.map((row) => row.group)).toEqual(['done']);
  });

  it('never lists a session twice, even when the list still has it as finished: it was reopened', () => {
    const model = build({ rows: [liveRow({ id: 'x' })], page: [listed('x', 'APPROVED')] });
    expect(model.rows.map((row) => row.group)).toEqual(['session']);
  });

  it('takes the later of the last change and the last segment as the last activity', () => {
    expect(build().rows[0].lastActivityAt).toBe('2026-11-04T09:59:50.000Z');
    expect(build({ rows: [liveRow({ lastSegmentAt: null })] }).rows[0].lastActivityAt).toBe('2026-11-04T09:59:00.000Z');
  });

  it('with no live data shows every listed row, ungrouped', () => {
    const model = build({ noLive: true, page: [listed('a', 'RECORDING'), listed('b', 'APPROVED')], total: 2 });
    expect(model.rows.map((row) => [row.id, row.group])).toEqual([
      ['a', null],
      ['b', null],
    ]);
    expect(model.counts).toEqual({ all: 2, attention: null, session: null, after: null, done: null });
  });
});

describe('counts', () => {
  it('Finished is the list total minus the active sessions', () => {
    const { counts } = build({ rows: [liveRow({ id: 'a' }), liveRow({ id: 'b', status: 'STOPPED' })], total: 48 });
    expect(counts).toEqual({ all: 48, attention: 0, session: 1, after: 1, done: 46 });
  });

  it('never goes below zero while the two reads disagree', () => {
    expect(build({ rows: [liveRow({ id: 'a' }), liveRow({ id: 'b' })], total: 1 }).counts.done).toBe(0);
  });

  it('leaves Finished off when the live list is truncated, and reports the true active total', () => {
    const model = build({ truncated: true, liveTotal: 912, total: 2000 });
    expect(model.counts.done).toBeNull();
    expect(model.active).toBe(912);
  });

  it('counts only the filtered active sessions when a filter narrows a truncated list', () => {
    expect(build({ truncated: true, liveTotal: 912, filters: { doctorId: 'd-1' } }).active).toBe(1);
  });

  it('leaves Finished off under the Type filter, which only sees one page', () => {
    const { counts } = build({ filters: { type: 'revisit' }, page: [listed('x', 'APPROVED', { parentConsultationId: 'p' })], total: 50 });
    expect(counts.done).toBeNull();
    expect(counts.all).toBe(2);
  });

  it('leaves the list numbers off until the list has answered', () => {
    const { counts } = build({ total: undefined });
    expect(counts.all).toBeNull();
    expect(counts.done).toBeNull();
    expect(counts.session).toBe(1);
  });

  it('subtracts only sessions that pass the same filters as the list total', () => {
    const { counts } = build({ rows: [liveRow({ id: 'a', doctorId: 'd-1' }), liveRow({ id: 'b', doctorId: 'd-2' })], filters: { doctorId: 'd-1' }, total: 5 });
    expect(counts.done).toBe(4);
  });
});

describe('filters on live rows', () => {
  const rows = [liveRow({ id: 'a', patientId: 'p-a', doctorId: 'd-a', departmentId: 'x-a', status: 'PAUSED' }), liveRow({ id: 'b', patientId: 'p-b', doctorId: 'd-b', departmentId: 'x-b' })];
  it.each<[ListFilters, string[]]>([
    [{ patientId: 'p-a' }, ['a']],
    [{ doctorId: 'd-b' }, ['b']],
    [{ departmentId: 'x-a' }, ['a']],
    [{ status: 'PAUSED' }, ['a']],
    [{ status: 'APPROVED' }, []],
    [{ type: 'revisit' }, ['a', 'b']],
  ])('%j leaves %j', (filters, ids) => {
    expect(build({ rows, filters }).rows.map((row) => row.id).sort()).toEqual(ids);
  });
});

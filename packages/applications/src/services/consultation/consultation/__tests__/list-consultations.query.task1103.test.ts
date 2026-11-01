/**
 * TASK-1103 T3 — `ListConsultationsQuery` / `PatientHistoryQuery` are REAL class DTOs, so the
 * global pipe (transform + whitelist + forbidNonWhitelisted + forbidUnknownValues) validates them.
 * This test runs exactly that pipe configuration through class-transformer + class-validator.
 */
import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { ConsultationProcessing, ConsultationStatus } from '@arcaai/domains';
import { ListConsultationsQuery, PatientHistoryQuery, LIST_CONSULTATIONS_MAX_LIMIT } from '../dto/list-consultations.query';

const ID = '70000000-0000-0000-0000-000000000001'; // a SEEDED platform id: hex, hyphenated, not an RFC UUID

function check<T extends object>(cls: new () => T, raw: Record<string, unknown>) {
  const instance = plainToInstance(cls, raw);
  const errors = validateSync(instance, { whitelist: true, forbidNonWhitelisted: true, forbidUnknownValues: true });
  return { instance, errors, props: errors.map((e) => e.property) };
}

describe('ListConsultationsQuery — legacy SDK params (back-compat)', () => {
  it('still accepts doctorId and hasSummary sent by @arcaai/vox <= 4.x, and ignores them (no 400)', () => {
    const { errors } = check(ListConsultationsQuery, { doctorId: 'doctor-456', hasSummary: 'true', page: '1' });
    expect(errors).toEqual([]);
  });
});

describe('ListConsultationsQuery', () => {
  it('accepts every documented parameter (as query strings) and transforms them', () => {
    const { instance, errors } = check(ListConsultationsQuery, {
      clinicianUserId: ID,
      patientId: 'MRN-0001',
      from: '2026-01-01',
      to: '2026-10-26',
      departmentId: ID,
      status: ['STOPPED', 'APPROVED'],
      processing: 'IDLE',
      visitType: 'revisit',
      sort: 'appointmentDate:desc',
      q: 'card',
      page: '2',
      limit: '25',
    });
    expect(errors).toEqual([]);
    expect(instance.page).toBe(2);
    expect(instance.limit).toBe(25);
    expect(instance.status).toEqual([ConsultationStatus.STOPPED, ConsultationStatus.APPROVED]);
    expect(instance.processing).toBe(ConsultationProcessing.IDLE);
  });

  it('defaults: page 1, limit 10, nothing else set', () => {
    const { instance, errors } = check(ListConsultationsQuery, {});
    expect(errors).toEqual([]);
    expect(instance.page).toBe(1);
    expect(instance.limit).toBe(10);
  });

  it('a single status (one query value) becomes a one-element array; a comma list splits', () => {
    expect(check(ListConsultationsQuery, { status: 'STOPPED' }).instance.status).toEqual(['STOPPED']);
    expect(check(ListConsultationsQuery, { status: 'STOPPED,APPROVED' }).instance.status).toEqual(['STOPPED', 'APPROVED']);
  });

  it('seeded platform ids (not RFC UUIDs) are accepted for clinicianUserId and departmentId', () => {
    expect(check(ListConsultationsQuery, { clinicianUserId: ID, departmentId: ID }).errors).toEqual([]);
  });

  it.each([
    ['bad from date', { from: '2026-13-01' }, 'from'],
    ['datetime is not a date', { from: '2026-01-01T00:00:00Z' }, 'from'],
    ['bad to date', { to: 'yesterday' }, 'to'],
    ['from after to', { from: '2026-02-01', to: '2026-01-01' }, 'to'],
    ['unknown sort field', { sort: 'patientName:asc' }, 'sort'],
    ['visitType is NOT sortable (OD-4 b)', { sort: 'visitType:asc' }, 'sort'],
    ['malformed sort', { sort: 'appointmentDate' }, 'sort'],
    ['limit above the cap', { limit: String(LIST_CONSULTATIONS_MAX_LIMIT + 1) }, 'limit'],
    ['limit zero', { limit: '0' }, 'limit'],
    ['non-numeric page', { page: 'abc' }, 'page'],
    ['unknown status', { status: ['STOPPED', 'NOPE'] }, 'status'],
    ['unknown processing', { processing: 'SOMETIMES' }, 'processing'],
    ['visitType outside the catalogue', { visitType: 'pre-summary' }, 'visitType'],
    ['q shorter than 2', { q: 'a' }, 'q'],
    ['q longer than 64', { q: 'x'.repeat(65) }, 'q'],
    ['clinicianUserId not an id', { clinicianUserId: 'doctor-1' }, 'clinicianUserId'],
    ['departmentId not an id', { departmentId: 'cardiology' }, 'departmentId'],
    ['unknown param (forbidNonWhitelisted)', { notARealParam: ID }, 'notARealParam'],
  ])('rejects: %s', (_name, raw, prop) => {
    expect(check(ListConsultationsQuery, raw).props).toContain(prop);
  });

  it('the from > to refusal names DATE_RANGE_INVALID', () => {
    const { errors } = check(ListConsultationsQuery, { from: '2026-02-01', to: '2026-01-01' });
    expect(JSON.stringify(errors.map((e) => e.constraints))).toContain('DATE_RANGE_INVALID');
  });

  it('a limit of exactly the cap is fine', () => {
    expect(check(ListConsultationsQuery, { limit: String(LIST_CONSULTATIONS_MAX_LIMIT) }).errors).toEqual([]);
  });
});

describe('PatientHistoryQuery (the history subset)', () => {
  it('accepts clinicianUserId, from, to, departmentId, status, sort, page, limit', () => {
    const { errors } = check(PatientHistoryQuery, {
      clinicianUserId: ID,
      from: '2026-01-01',
      to: '2026-01-31',
      departmentId: ID,
      status: 'STOPPED',
      sort: 'departmentName:asc',
      page: '1',
      limit: '100',
    });
    expect(errors).toEqual([]);
  });

  it.each([['patientId'], ['visitType'], ['q'], ['processing']])('does not accept the list-only param %s', (prop) => {
    expect(check(PatientHistoryQuery, { [prop]: prop === 'q' ? 'abc' : 'revisit' }).props).toContain(prop);
  });
});

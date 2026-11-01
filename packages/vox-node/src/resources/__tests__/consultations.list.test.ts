import { describe, expect, it, vi } from 'vitest';

import { ClinicianRequiredError } from '../../core/errors';
import { Transport } from '../../core/transport';
import { ConsultationsResource } from '../consultations';

const BASE = 'http://localhost:8868/api/v1/consultations';
const CLINICIAN = '0192f3a1-7c4b-7d2e-9f01-2b3c4d5e6f70';

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
}

function row(id: string) {
  return { id, patientId: 'p1', doctorId: 'd1', appointmentDate: '2026-01-01', noteSync: null };
}

function setup(pages: Array<{ data: unknown[]; count: number; page: number; limit: number }>, isServiceAccount = true) {
  let call = 0;
  const fetchImpl = vi.fn<typeof fetch>(async () => json(pages[Math.min(call++, pages.length - 1)]));
  const transport = new Transport({ baseUrl: 'http://localhost:8868', fetch: fetchImpl });
  return { fetchImpl, resource: new ConsultationsResource(transport, isServiceAccount) };
}

const urlOf = (fetchImpl: ReturnType<typeof setup>['fetchImpl'], n = 0) => new URL(String(fetchImpl.mock.calls[n]?.[0]));
const headersOf = (fetchImpl: ReturnType<typeof setup>['fetchImpl'], n = 0) =>
  new Headers((fetchImpl.mock.calls[n]?.[1] as RequestInit | undefined)?.headers);

describe('ConsultationsResource#list (TASK-1103)', () => {
  it('encodes the filters, repeats status, and sends the lifecycle header with no tenant header', async () => {
    const { fetchImpl, resource } = setup([{ data: [row('c1')], count: 1, page: 1, limit: 25 }]);
    const page = await resource.list({
      clinicianUserId: CLINICIAN,
      from: '2026-01-01',
      to: '2026-01-31',
      departmentId: 'dep1',
      status: ['STOPPED', 'APPROVED'],
      visitType: 'follow_up',
      q: 'card',
      sort: 'appointmentDate:desc',
      page: 2,
      limit: 25,
      patientId: 'MRN-1',
    });
    const url = urlOf(fetchImpl);
    expect(`${url.origin}${url.pathname}`).toBe(BASE);
    expect(url.searchParams.get('clinicianUserId')).toBe(CLINICIAN);
    expect(url.searchParams.getAll('status')).toEqual(['STOPPED', 'APPROVED']);
    expect(url.searchParams.get('from')).toBe('2026-01-01');
    expect(url.searchParams.get('to')).toBe('2026-01-31');
    expect(url.searchParams.get('departmentId')).toBe('dep1');
    expect(url.searchParams.get('visitType')).toBe('follow_up');
    expect(url.searchParams.get('q')).toBe('card');
    expect(url.searchParams.get('sort')).toBe('appointmentDate:desc');
    expect(url.searchParams.get('page')).toBe('2');
    expect(url.searchParams.get('limit')).toBe('25');
    expect(url.searchParams.get('patientId')).toBe('MRN-1');
    expect(headersOf(fetchImpl).get('X-Hope-Lifecycle')).toBe('2');
    expect(headersOf(fetchImpl).has('X-Tenant-Id')).toBe(false);
    expect(page.count).toBe(1);
    expect(page.data[0]?.noteSync).toBeNull();
  });

  it('refuses locally when a service account names no clinician', async () => {
    const { fetchImpl, resource } = setup([{ data: [], count: 0, page: 1, limit: 10 }]);
    await expect(resource.list({})).rejects.toBeInstanceOf(ClinicianRequiredError);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('does not require clinicianUserId for a bearer client and omits it', async () => {
    const { fetchImpl, resource } = setup([{ data: [], count: 0, page: 1, limit: 10 }], false);
    await resource.list();
    expect(urlOf(fetchImpl).searchParams.has('clinicianUserId')).toBe(false);
  });

  it('iterate walks the pages until count is exhausted', async () => {
    const { fetchImpl, resource } = setup([
      { data: [row('a'), row('b')], count: 3, page: 1, limit: 2 },
      { data: [row('c')], count: 3, page: 2, limit: 2 },
    ]);
    const ids: string[] = [];
    for await (const item of resource.iterate({ clinicianUserId: CLINICIAN, limit: 2 })) ids.push(item.id);
    expect(ids).toEqual(['a', 'b', 'c']);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(urlOf(fetchImpl, 1).searchParams.get('page')).toBe('2');
  });
});

describe('ConsultationsResource#patientHistory (TASK-1103)', () => {
  it('GETs patient/:patientId/history with the filters and clinicianUserId', async () => {
    const { fetchImpl, resource } = setup([{ data: [row('c1')], count: 1, page: 1, limit: 10 }]);
    await resource.patientHistory('p/1', { clinicianUserId: CLINICIAN, status: ['APPROVED'], from: '2026-01-01', limit: 10 });
    const url = urlOf(fetchImpl);
    expect(`${url.origin}${url.pathname}`).toBe(`${BASE}/patient/p%2F1/history`);
    expect(url.searchParams.get('clinicianUserId')).toBe(CLINICIAN);
    expect(url.searchParams.getAll('status')).toEqual(['APPROVED']);
    expect(headersOf(fetchImpl).get('X-Hope-Lifecycle')).toBe('2');
  });

  it('refuses locally when a service account names no clinician', async () => {
    const { resource } = setup([{ data: [], count: 0, page: 1, limit: 10 }]);
    await expect(resource.patientHistory('p1')).rejects.toBeInstanceOf(ClinicianRequiredError);
  });
});

describe('ConsultationsResource#contextVersions (TASK-1103)', () => {
  it('GETs the list and one version of a context item', async () => {
    const { fetchImpl, resource } = setup([{ data: [], count: 0, page: 1, limit: 1 }]);
    fetchImpl.mockImplementation(async () => json([]));
    await resource.contextVersions('c1', 'x/1');
    await resource.contextVersion('c1', 'x/1', 3);
    expect(String(fetchImpl.mock.calls[0]?.[0])).toBe(`${BASE}/c1/context/x%2F1/versions`);
    expect(String(fetchImpl.mock.calls[1]?.[0])).toBe(`${BASE}/c1/context/x%2F1/versions/3`);
  });
});

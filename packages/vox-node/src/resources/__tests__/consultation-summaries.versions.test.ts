import { describe, expect, it, vi } from 'vitest';

import { Transport } from '../../core/transport';
import { ConsultationSummariesResource } from '../consultation-summaries';

const BASE = 'http://localhost:8868/api/v1/consultations/c1/summary/s1';

function setup(body: unknown) {
  const fetchImpl = vi.fn<typeof fetch>(
    async () => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } }),
  );
  const transport = new Transport({ baseUrl: 'http://localhost:8868', fetch: fetchImpl });
  return { fetchImpl, resource: new ConsultationSummariesResource(transport) };
}

describe('ConsultationSummariesResource versions (TASK-1103)', () => {
  it('versions GETs the list and returns externalSync', async () => {
    const version = {
      id: 'v',
      contextItemId: 's1',
      versionNumber: 2,
      createdAt: 't',
      externalSync: [{ target: 'behive', status: 'COMMITTED', syncedAt: 't', externalRef: null }],
    };
    const { fetchImpl, resource } = setup([version]);
    const result = await resource.versions('c1', 's1');
    expect(String(fetchImpl.mock.calls[0]?.[0])).toBe(`${BASE}/versions`);
    expect(result[0]?.externalSync[0]?.target).toBe('behive');
  });

  it('version(n) GETs the context-item version route', async () => {
    const { fetchImpl, resource } = setup({ id: 'v', versionNumber: 3, externalSync: [] });
    await resource.version('c1', 's1', 3);
    expect(String(fetchImpl.mock.calls[0]?.[0])).toBe('http://localhost:8868/api/v1/consultations/c1/context/s1/versions/3');
  });

  it('diff GETs summary/:id/diff?from&to', async () => {
    const { fetchImpl, resource } = setup({ contextItemId: 's1', from: {}, to: {} });
    await resource.diff('c1', 's1', 1, 2);
    const url = new URL(String(fetchImpl.mock.calls[0]?.[0]));
    expect(url.pathname).toBe('/api/v1/consultations/c1/summary/s1/diff');
    expect(url.searchParams.get('from')).toBe('1');
    expect(url.searchParams.get('to')).toBe('2');
  });

  it('setExternalSync PUTs the body to versions/:n/external-sync', async () => {
    const { fetchImpl, resource } = setup({ target: 'behive', status: 'COMMITTED', syncedAt: 't', externalRef: 'CN-1', versionNumber: 2 });
    const result = await resource.setExternalSync('c1', 's1', 2, {
      target: 'behive',
      status: 'COMMITTED',
      syncedAt: '2026-10-26T09:12:00Z',
      externalRef: 'CN-1',
    });
    const [url, init] = fetchImpl.mock.calls[0] ?? [];
    expect(String(url)).toBe(`${BASE}/versions/2/external-sync`);
    expect((init as RequestInit).method).toBe('PUT');
    expect(JSON.parse(String((init as RequestInit).body))).toEqual({
      target: 'behive',
      status: 'COMMITTED',
      syncedAt: '2026-10-26T09:12:00Z',
      externalRef: 'CN-1',
    });
    expect(result.versionNumber).toBe(2);
  });
});

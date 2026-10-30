/**
 * TASK-1102 (AC-8, AC-13) — house-style client: list (metadata only), read WITH content only when
 * asked, create, OCC patch / activate / delete. Exact "METHOD /api/hope/<path>" assertions against
 * DnaHouseStyleController (`admin/dna-writing-styles/house-styles`).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { activateHouseStyle, createHouseStyle, deleteHouseStyle, getHouseStyleContent, listHouseStyles, updateHouseStyle } from '../client';
import { dnaKeys } from '../keys';

interface RecordedCall {
  url: string;
  method: string;
  headers: Headers;
  body: unknown;
}

function installFetchMock(): RecordedCall[] {
  const calls: RecordedCall[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({
        url: String(input),
        method: init?.method ?? 'GET',
        headers: new Headers(init?.headers),
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      });
      return Response.json({ id: 'hs-1', version: 2 }, { headers: { etag: '"2"' } });
    }),
  );
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

const BASE = '/api/hope/admin/dna-writing-styles/house-styles';

describe('house-style client', () => {
  it('lists metadata with a plain GET (no content include)', async () => {
    const calls = installFetchMock();
    await listHouseStyles();
    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([`GET ${BASE}`]);
  });

  it('loads the decrypted content only through ?include=content, keeping the ETag', async () => {
    const calls = installFetchMock();
    const result = await getHouseStyleContent('hs-1');
    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([`GET ${BASE}/hs-1?include=content`]);
    expect(result.etag).toBe('"2"');
  });

  it('creates with POST and no If-Match', async () => {
    const calls = installFetchMock();
    await createHouseStyle({ scope: 'DEPARTMENT', departmentId: 'dept-1', name: 'Surgery', styleText: 'Terse.' });
    expect(calls[0].method).toBe('POST');
    expect(calls[0].url).toBe(BASE);
    expect(calls[0].headers.get('if-match')).toBeNull();
    expect(calls[0].body).toEqual({ scope: 'DEPARTMENT', departmentId: 'dept-1', name: 'Surgery', styleText: 'Terse.' });
  });

  it('patches with If-Match plus the ETag-derived expectedVersion', async () => {
    const calls = installFetchMock();
    await updateHouseStyle('hs-1', { name: 'Renamed', styleText: null }, '"4"');
    expect(calls[0].method).toBe('PATCH');
    expect(calls[0].url).toBe(`${BASE}/hs-1`);
    expect(calls[0].headers.get('if-match')).toBe('"4"');
    expect(calls[0].body).toEqual({ name: 'Renamed', styleText: null, expectedVersion: 4 });
  });

  it('activates with POST :id/activate and If-Match', async () => {
    const calls = installFetchMock();
    await activateHouseStyle('hs-1', '"4"');
    expect(`${calls[0].method} ${calls[0].url}`).toBe(`POST ${BASE}/hs-1/activate`);
    expect(calls[0].headers.get('if-match')).toBe('"4"');
  });

  it('soft-deletes with DELETE :id and If-Match', async () => {
    const calls = installFetchMock();
    await deleteHouseStyle('hs-1', '"4"');
    expect(`${calls[0].method} ${calls[0].url}`).toBe(`DELETE ${BASE}/hs-1`);
    expect(calls[0].headers.get('if-match')).toBe('"4"');
  });

  it('keys the list and the content separately under the DNA root', () => {
    expect(dnaKeys.houseStyles()).toEqual([...dnaKeys.root, 'house-styles', 'list']);
    expect(dnaKeys.houseStyleContent('hs-1')).toEqual([...dnaKeys.root, 'house-styles', 'content', 'hs-1']);
  });
});

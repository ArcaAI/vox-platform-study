import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkLogLine } from '../../../../../tests/contracts/log-line.contract';

const { cookieJar } = vi.hoisted(() => ({ cookieJar: new Map<string, { name: string; value: string; [key: string]: unknown }>() }));

vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => cookieJar.get(name),
    set: (name: string, value: string, options?: Record<string, unknown>) => {
      cookieJar.set(name, { name, value, ...(options ?? {}) });
    },
    delete: (name: string) => {
      cookieJar.delete(name);
    },
    has: (name: string) => cookieJar.has(name),
  }),
}));

import { handleProxy } from '../hope-proxy';
import { setLogSink } from '../logger';
import { SESSION_COOKIE_NAME, sealSession, type SessionPayload } from '../session';

const session: SessionPayload = {
  accessToken: 'access-1',
  refreshToken: 'refresh-log',
  user: { id: 'user-1', username: 'root', email: 'root@example.com', roles: ['SUPER_ADMIN'] },
};
const ID = '123e4567-e89b-12d3-a456-426614174000';
const lines: string[] = [];

beforeEach(async () => {
  cookieJar.clear();
  lines.length = 0;
  setLogSink((line) => lines.push(line));
  cookieJar.set(SESSION_COOKIE_NAME, { name: SESSION_COOKIE_NAME, value: await sealSession(session) });
});
afterEach(() => {
  setLogSink(null);
  vi.unstubAllGlobals();
});

const get = (path: string[]) => handleProxy(new Request(`http://console.test/api/hope/${path.join('/')}`, { headers: { 'x-request-id': 'req-77' } }), path);

describe('hope-proxy failure logging (TASK-1180 FE-2)', () => {
  it('logs nothing for successful and 4xx responses', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ok: true })));
    await get(['admin', 'agents']);
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ message: 'nope' }, { status: 404 })));
    await get(['admin', 'agents', ID]);
    expect(lines).toEqual([]);
  });

  it('logs one warn line for an upstream 5xx with a route template, never the id', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ message: 'boom' }, { status: 503 })));
    const response = await get(['admin', 'agents', ID]);
    expect(response.status).toBe(503);
    expect(lines).toHaveLength(1);
    expect(checkLogLine(lines[0]!)).toEqual([]);
    const line = JSON.parse(lines[0]!);
    expect(line).toMatchObject({ level: 'warn', method: 'GET', route: '/api/hope/admin/agents/:id', status: 503, requestId: 'req-77' });
    expect(typeof line.durationMs).toBe('number');
    expect(lines[0]).not.toContain(ID);
  });

  it('turns a gateway timeout into a 504 and logs one error line without the error message', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw Object.assign(new Error('secret patient text'), { name: 'TimeoutError' });
      }),
    );
    const response = await get(['admin', 'agents']);
    expect(response.status).toBe(504);
    expect(response.headers.get('x-request-id')).toBe('req-77');
    expect(lines).toHaveLength(1);
    expect(checkLogLine(lines[0]!)).toEqual([]);
    expect(JSON.parse(lines[0]!)).toMatchObject({ level: 'error', error: { type: 'TimeoutError' }, requestId: 'req-77' });
    expect(lines[0]).not.toContain('secret patient text');
  });

  it('turns a network failure into a 502', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('fetch failed');
      }),
    );
    const response = await get(['admin', 'agents']);
    expect(response.status).toBe(502);
    expect(lines).toHaveLength(1);
  });
});

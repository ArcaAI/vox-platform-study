import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkLogLine } from '../../../../../../../../tests/contracts/log-line.contract';

vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => undefined, set: () => undefined, delete: () => undefined, has: () => false }),
}));

import { setLogSink } from '@/server/logger';
import { POST } from '../route';

const lines: string[] = [];
beforeEach(() => setLogSink((line) => lines.push(line)));
afterEach(() => {
  setLogSink(null);
  lines.length = 0;
  vi.unstubAllGlobals();
});

const login = () =>
  POST(
    new Request('http://console.test/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-request-id': 'req-login' },
      body: JSON.stringify({ username: 'root', password: 'hunter2-secret' }),
    }),
  );

describe('login route failure logging (TASK-1180 FE-2)', () => {
  it('a wrong password (401) writes no log line', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ message: 'Invalid credentials' }, { status: 401 })));
    const response = await login();
    expect(response.status).toBe(401);
    expect(lines).toEqual([]);
  });

  it('an unreachable gateway is one error line (never the credentials) and a 502', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('fetch failed');
      }),
    );
    const response = await login();
    expect(response.status).toBe(502);
    expect(lines).toHaveLength(1);
    expect(checkLogLine(lines[0]!)).toEqual([]);
    expect(JSON.parse(lines[0]!)).toMatchObject({ level: 'error', route: '/api/auth/login', method: 'POST', requestId: 'req-login' });
    expect(lines[0]).not.toContain('hunter2-secret');
  });

  it('forwards the request id to the gateway', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ message: 'x' }, { status: 503 }));
    vi.stubGlobal('fetch', fetchMock);
    await login();
    const init = fetchMock.mock.calls[0]![1];
    expect(new Headers(init?.headers).get('x-request-id')).toBe('req-login');
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!)).toMatchObject({ level: 'warn', status: 503 });
  });
});

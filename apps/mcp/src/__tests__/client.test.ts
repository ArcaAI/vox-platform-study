import { describe, expect, it, vi } from 'vitest';

import { apiKeyAuthorizer, GatewayError, HopeGateway, ServiceAccountSession } from '../hope/client.js';
import { REDACTED, redact, redactText } from '../hope/redact.js';

const TENANT = '01900000-0000-7000-8000-000000000001';
const OTHER_TENANT = '01900000-0000-7000-8000-000000000002';
const SYSTEM = '00000000-0000-0000-0000-000000000000';
const CREDENTIALS = { clientId: 'hope_svc_abc', clientSecret: 'super-secret' };

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function tokenBody(accessToken: string, tenantId = TENANT, expiresIn = 900) {
  return { accessToken, expiresIn, scopes: ['svc:admin:department:manage'], tenantId };
}

const GET = { method: 'GET', path: '/api/v1/admin/departments' } as const;

describe('AC-7 redaction', () => {
  it('replaces secret-named fields at any depth and leaves the rest', () => {
    const input = {
      id: 'k-1',
      secret: 'a',
      clientSecret: 'b',
      apiKey: 'c',
      token: 'd',
      accessToken: 'e',
      password: 'f',
      privateKey: { kty: 'RSA', d: 'x' },
      nested: [{ client_secret: 'g', refresh_token: 'h', temporaryPassword: 'i', name: 'keep' }],
      hasSecret: true,
      maxTokens: 512,
      apiKeyScopes: ['a:b'],
    };
    expect(redact(input)).toEqual({
      id: 'k-1',
      secret: REDACTED,
      clientSecret: REDACTED,
      apiKey: REDACTED,
      token: REDACTED,
      accessToken: REDACTED,
      password: REDACTED,
      privateKey: REDACTED,
      nested: [{ client_secret: REDACTED, refresh_token: REDACTED, temporaryPassword: REDACTED, name: 'keep' }],
      hasSecret: true,
      maxTokens: 512,
      apiKeyScopes: ['a:b'],
    });
    expect(REDACTED).toBe('[redacted]');
  });

  it('strips presigned URL signature params from string values', () => {
    const url =
      'https://silo.example/b/o.wav?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIA%2F20261121&X-Amz-Signature=abc123&X-Amz-Security-Token=tok&keep=1';
    const out = redact({ url }) as { url: string };
    expect(out.url).not.toContain('abc123');
    expect(out.url).not.toContain('AKIA');
    expect(out.url).not.toContain('=tok');
    expect(out.url).toContain('X-Amz-Algorithm=AWS4-HMAC-SHA256');
    expect(out.url).toContain('keep=1');
  });

  it('redacts truncated JSON text, including a value cut off mid-string', () => {
    const text = '{"id":"1","clientSecret":"abc","nested":{"password" : "p\\"w"},"token":"unterminat';
    const out = redactText(text);
    expect(out).not.toContain('abc');
    expect(out).not.toContain('p\\"w');
    expect(out).not.toContain('unterminat');
    expect(out).toContain('"id":"1"');
  });

  it('applies to gateway results', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse(201, { id: 'key-1', secret: 'hope_live_xyz' }));
    const gateway = new HopeGateway('http://gateway.test', fetchImpl, apiKeyAuthorizer({ 'X-API-Key': 'k' }));
    const result = await gateway.request(GET);
    expect(result.body).toEqual({ id: 'key-1', secret: REDACTED });
    expect(JSON.stringify(result)).not.toContain('hope_live_xyz');
  });
});

describe('AC-7 redaction, review findings', () => {
  it('redacts any name containing a secret word, normalised', () => {
    const input = {
      rawKey: 'hope_live_1',
      rawSecret: 'r',
      secrets: ['a', 'b'],
      refreshTokens: ['t1'],
      privateKeyPem: '-----BEGIN',
      signingKey: 'sk',
      authorization: 'Bearer x',
      credentials: { user: 'u', pass: 'p' },
      'x-api-key': 'k',
      SIGNING_KEY: 'k2',
      tokenType: 'Bearer',
      expiresIn: 900,
      tokenCount: 12,
      apiKeyScopes: ['a:b'],
      keyPrefix: 'hope_live',
      name: 'keep',
    };
    expect(redact(input)).toEqual({
      rawKey: REDACTED,
      rawSecret: REDACTED,
      secrets: REDACTED,
      refreshTokens: REDACTED,
      privateKeyPem: REDACTED,
      signingKey: REDACTED,
      authorization: REDACTED,
      credentials: REDACTED,
      'x-api-key': REDACTED,
      SIGNING_KEY: REDACTED,
      tokenType: 'Bearer',
      expiresIn: 900,
      tokenCount: 12,
      apiKeyScopes: ['a:b'],
      keyPrefix: 'hope_live',
      name: 'keep',
    });
  });

  it('blanks object and array values of secret-named keys in truncated text', () => {
    const text =
      '{"id":"1","credentials":{"user":"u","pass":"p}w{"},"secrets":["s1",{"x":"s2"}],"name":"keep","privateKey":{"d":"cut-off';
    const out = redactText(text);
    for (const leaked of ['"u"', 'p}w{', 's1', 's2', 'cut-off']) expect(out).not.toContain(leaked);
    expect(out).toContain('"name":"keep"');
    expect(out).toContain('"id":"1"');
  });

  it('redacts a non-JSON body', async () => {
    const body = 'error: password=hunter2 token: abc123 for https://s.example/o?X-Amz-Signature=sig1';
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(body, { status: 500 }));
    const gateway = new HopeGateway('http://gateway.test', fetchImpl, apiKeyAuthorizer({}));
    const result = await gateway.request(GET);
    expect(typeof result.body).toBe('string');
    for (const leaked of ['hunter2', 'abc123', 'sig1']) expect(String(result.body)).not.toContain(leaked);
    expect(String(result.body)).toContain('error:');
  });
});

describe('AC-10 streaming response cap', () => {
  it('stops reading past the cap and returns truncated', async () => {
    let pulls = 0;
    let cancelled = false;
    const chunk = new TextEncoder().encode(`{"items":[${'"x",'.repeat(256)}`);
    const fetchImpl = vi.fn<typeof fetch>(
      async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            pull(controller) {
              pulls += 1;
              controller.enqueue(chunk);
            },
            cancel() {
              cancelled = true;
            },
          }),
          { status: 200 },
        ),
    );
    const gateway = new HopeGateway('http://gateway.test', fetchImpl, apiKeyAuthorizer({}), { maxResponseBytes: 4096 });
    const result = await gateway.request(GET);
    expect(result.truncated).toBe(true);
    expect(typeof result.body).toBe('string');
    expect(cancelled).toBe(true);
    expect(pulls).toBeLessThan(10);
  });
});

describe('AC-11 single-flight token exchange', () => {
  it('runs exactly one exchange for N concurrent callers', async () => {
    let exchanges = 0;
    const fetchImpl = vi.fn<typeof fetch>(async () => {
      exchanges += 1;
      await new Promise((resolve) => setTimeout(resolve, 5));
      return jsonResponse(200, tokenBody(`token-${exchanges}`));
    });
    const session = new ServiceAccountSession('http://gateway.test', CREDENTIALS, fetchImpl);
    const results = await Promise.all(Array.from({ length: 8 }, () => session.headers()));
    expect(exchanges).toBe(1);
    expect(new Set(results.map((result) => result.credential))).toEqual(new Set(['token-1']));
  });

  it('runs one forced refresh when N callers report the same rejected token', async () => {
    let exchanges = 0;
    const fetchImpl = vi.fn<typeof fetch>(async () => {
      exchanges += 1;
      await new Promise((resolve) => setTimeout(resolve, 5));
      return jsonResponse(200, tokenBody(`token-${exchanges}`));
    });
    const session = new ServiceAccountSession('http://gateway.test', CREDENTIALS, fetchImpl);
    await session.authenticate();
    await Promise.all(Array.from({ length: 5 }, () => session.headers('token-1')));
    await session.headers('token-1');
    expect(exchanges).toBe(2);
  });
});

describe('AC-12 401 retry', () => {
  it('never retries in API-key mode', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse(401, { message: 'no' }));
    const gateway = new HopeGateway('http://gateway.test', fetchImpl, apiKeyAuthorizer({ 'X-API-Key': 'k' }));
    const result = await gateway.request(GET);
    expect(result.status).toBe(401);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('retries once in service-account mode, after a forced refresh', async () => {
    const calls: string[] = [];
    let exchanges = 0;
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      if (String(input).endsWith('/auth/service-token')) {
        exchanges += 1;
        calls.push('exchange');
        return jsonResponse(200, tokenBody(`token-${exchanges}`));
      }
      calls.push(`data:${new Headers(init?.headers).get('x-service-account-token')}`);
      return jsonResponse(401, { message: 'no' });
    });
    const session = new ServiceAccountSession('http://gateway.test', CREDENTIALS, fetchImpl);
    const gateway = new HopeGateway('http://gateway.test', fetchImpl, session);
    const result = await gateway.request(GET);
    expect(result.status).toBe(401);
    expect(calls).toEqual(['exchange', 'data:token-1', 'exchange', 'data:token-2']);
  });
});

describe('AC-13 tenant re-check after refresh', () => {
  it('fails closed when a refresh changes the tenant, and refuses every later call', async () => {
    let exchanges = 0;
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      if (String(input).endsWith('/auth/service-token')) {
        exchanges += 1;
        return jsonResponse(200, tokenBody(`token-${exchanges}`, exchanges === 1 ? TENANT : OTHER_TENANT));
      }
      return jsonResponse(401, {});
    });
    const session = new ServiceAccountSession('http://gateway.test', CREDENTIALS, fetchImpl, { actorTier: 'tenant-admin' });
    const gateway = new HopeGateway('http://gateway.test', fetchImpl, session);
    await session.authenticate();
    await expect(gateway.request(GET)).rejects.toThrow(GatewayError);
    const before = fetchImpl.mock.calls.length;
    await expect(gateway.request(GET)).rejects.toThrow(/refus/);
    expect(fetchImpl.mock.calls.length).toBe(before);
  });

  it('fails closed when a tenant-admin token is bound to SYSTEM', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse(200, tokenBody('t', SYSTEM)));
    const session = new ServiceAccountSession('http://gateway.test', CREDENTIALS, fetchImpl, { actorTier: 'tenant-admin' });
    await expect(session.authenticate()).rejects.toThrow(/HOPE_WORKING_TENANT_ID/);
    await expect(session.headers()).rejects.toThrow(GatewayError);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('fails closed when the first exchange returns a tenant other than the working tenant', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse(200, tokenBody('t', OTHER_TENANT)));
    const session = new ServiceAccountSession('http://gateway.test', { ...CREDENTIALS, workingTenantId: TENANT }, fetchImpl);
    await expect(session.authenticate()).rejects.toThrow(/working tenant/);
    await expect(session.headers()).rejects.toThrow(GatewayError);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('keeps a platform-admin session on SYSTEM working across refreshes', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse(200, tokenBody('t', SYSTEM, 1)));
    const session = new ServiceAccountSession('http://gateway.test', CREDENTIALS, fetchImpl, { actorTier: 'platform-admin' });
    await session.authenticate();
    await expect(session.headers()).resolves.toMatchObject({ credential: 't' });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});

function hangingFetch(): typeof fetch {
  return vi.fn<typeof fetch>(
    (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        if (!signal) return;
        if (signal.aborted) {
          reject(signal.reason as Error);
          return;
        }
        signal.addEventListener('abort', () => reject(signal.reason as Error), { once: true });
      }),
  );
}

describe('AC-14 timeouts and cancellation', () => {
  it('times out a gateway call', async () => {
    const gateway = new HopeGateway('http://gateway.test', hangingFetch(), apiKeyAuthorizer({}), { timeoutMs: 20 });
    await expect(gateway.request(GET)).rejects.toThrow(/timed out after 20ms/);
  });

  it('honours the MCP request abort signal', async () => {
    const gateway = new HopeGateway('http://gateway.test', hangingFetch(), apiKeyAuthorizer({}), { timeoutMs: 10_000 });
    const controller = new AbortController();
    const pending = gateway.request(GET, controller.signal);
    controller.abort();
    await expect(pending).rejects.toThrow(/cancelled/);
  });

  it('times out the token exchange', async () => {
    const session = new ServiceAccountSession('http://gateway.test', CREDENTIALS, hangingFetch(), { timeoutMs: 20 });
    await expect(session.authenticate()).rejects.toThrow(/timed out/);
  });
});

describe('AC-4 final URL check', () => {
  it('refuses a path whose resolved pathname differs from the filled template', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse(200, {}));
    const gateway = new HopeGateway('http://gateway.test', fetchImpl, apiKeyAuthorizer({}));
    await expect(gateway.request({ method: 'GET', path: '/api/v1/admin/x/../../auth' })).rejects.toThrow(GatewayError);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('AC-15 request id', () => {
  it('sends and returns the request id', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse(200, {}));
    const gateway = new HopeGateway('http://gateway.test', fetchImpl, apiKeyAuthorizer({}));
    const result = await gateway.request({ ...GET, requestId: 'req-1' });
    expect(result.requestId).toBe('req-1');
    expect(new Headers(fetchImpl.mock.calls[0]?.[1]?.headers).get('x-request-id')).toBe('req-1');
  });
});

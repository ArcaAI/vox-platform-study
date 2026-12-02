import { request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_TIMEOUT_MS, type Config } from '../config.js';
import { listenHttp, MAX_BODY_BYTES } from '../http.js';
import type { Runtime } from '../runtime.js';

const TOKEN = 'b'.repeat(40);

const INITIALIZE = JSON.stringify({
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0.0.0' } },
});

function config(port = 0): Config {
  return {
    baseUrl: 'http://127.0.0.1:8868',
    actorTier: 'platform-admin',
    credential: 'service-account',
    serviceAccount: { clientId: 'hope_svc_abc', clientSecret: 's'.repeat(32) },
    transport: 'http',
    host: '127.0.0.1',
    port,
    httpToken: TOKEN,
    allowedHosts: [],
    allowedOrigins: [],
    readOnly: false,
    allowActions: [],
    denyActions: [],
    timeoutMs: DEFAULT_TIMEOUT_MS,
  };
}

function stubRuntime(): Runtime {
  return {
    actor: { tier: 'platform-admin', credential: 'service-account', scopes: [], tenantId: null },
    actions: [],
    gateway: { request: vi.fn() },
    readOnly: false,
    audit: () => undefined,
  };
}

interface Reply {
  status: number;
  body: string;
  headers: Record<string, string | string[] | undefined>;
}

function send(port: number, headers: Record<string, string>, body: string | Buffer = INITIALIZE, path = '/mcp'): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port,
        path,
        method: 'POST',
        headers: {
          host: `127.0.0.1:${port}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          ...headers,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8'), headers: res.headers }));
      },
    );
    req.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'EPIPE' || error.code === 'ECONNRESET') return;
      reject(error);
    });
    req.end(body);
  });
}

let server: Server | undefined;

afterEach(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = undefined;
});

async function start(runtime: Runtime = stubRuntime(), log: (line: string) => void = () => undefined): Promise<number> {
  // Port 0 picks a free port; the allowed Host list must name the real one.
  server = await listenHttp(config(), runtime, { log });
  const port = (server.address() as AddressInfo).port;
  server.close();
  server = await listenHttp(
    { ...config(port), allowedHosts: [`127.0.0.1:${port}`], allowedOrigins: [`http://127.0.0.1:${port}`] },
    runtime,
    { log },
  );
  return port;
}

describe('HTTP transport', () => {
  it('AC-1: answers 401 without a valid bearer and runs nothing', async () => {
    const runtime = stubRuntime();
    const port = await start(runtime);
    const none = await send(port, {});
    expect(none.status).toBe(401);
    expect(none.headers['www-authenticate']).toMatch(/^Bearer/);
    expect((await send(port, { authorization: `Bearer ${'x'.repeat(40)}` })).status).toBe(401);
    expect((await send(port, { authorization: `Bearer ${TOKEN}x` })).status).toBe(401);
    expect((await send(port, { authorization: TOKEN })).status).toBe(401);
    expect(runtime.gateway.request).not.toHaveBeenCalled();

    const ok = await send(port, { authorization: `Bearer ${TOKEN}` });
    expect(ok.status).toBe(200);
    expect(ok.body).toContain('hope-platform');
  });

  it('AC-2: rejects a Host or Origin outside the allowed list', async () => {
    const port = await start();
    const auth = { authorization: `Bearer ${TOKEN}` };
    expect((await send(port, { ...auth, host: `evil.example:${port}` })).status).toBe(403);
    expect((await send(port, { ...auth, origin: 'http://evil.example' })).status).toBe(403);
    expect((await send(port, { ...auth, origin: `http://127.0.0.1:${port}` })).status).toBe(200);
  });

  it('AC-10: answers 413 to a body over 1 MiB', async () => {
    expect(MAX_BODY_BYTES).toBe(1024 * 1024);
    const port = await start();
    const big = Buffer.alloc(MAX_BODY_BYTES + 10, 0x20);
    const reply = await send(port, { authorization: `Bearer ${TOKEN}` }, big);
    expect(reply.status).toBe(413);
  });

  it('AC-15: logs a handler error instead of swallowing it', async () => {
    const lines: string[] = [];
    const runtime = stubRuntime();
    Object.defineProperty(runtime, 'readOnly', {
      get() {
        throw new Error('boom in handler');
      },
    });
    const port = await start(runtime, (line) => lines.push(line));
    const reply = await send(port, { authorization: `Bearer ${TOKEN}` });
    expect(reply.status).toBe(500);
    expect(lines.join('\n')).toContain('boom in handler');
  });

  it('keeps /health open', async () => {
    const port = await start();
    const reply = await new Promise<number>((resolve, reject) => {
      httpRequest({ host: '127.0.0.1', port, path: '/health', method: 'GET' }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      })
        .on('error', reject)
        .end();
    });
    expect(reply).toBe(200);
  });
});

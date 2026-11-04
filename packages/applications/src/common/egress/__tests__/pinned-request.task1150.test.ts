// TASK-1150 — the request that connects only to addresses the guard validated.
//
// Run against a real local server with a hostname that does not exist: a request that reached
// the server can only have got there through the pinned address, not through DNS.

import { createServer, type Server } from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pinnedRequest } from '../pinned-request';

const NO_SUCH_HOST = 'probe-target.invalid';
const TIMEOUT_MS = 2_000;

let server: Server | null = null;

async function listen(handler: Parameters<typeof createServer>[1]): Promise<number> {
  server = createServer(handler);
  await new Promise<void>((done) => server!.listen(0, '127.0.0.1', done));
  return (server.address() as AddressInfo).port;
}

afterEach(async () => {
  vi.restoreAllMocks();
  if (server) await new Promise((done) => server!.close(done));
  server = null;
});

describe('pinnedRequest', () => {
  it('sends a body when it is given one', async () => {
    let received = '';
    const port = await listen((req, res) => {
      req.on('data', (chunk) => (received += String(chunk)));
      req.on('end', () => {
        res.writeHead(200);
        res.end('{}');
      });
    });
    const body = JSON.stringify({ model: 'm' });
    await pinnedRequest(new URL(`http://${NO_SUCH_HOST}:${port}/api/show`), { method: 'POST', body, timeoutMs: TIMEOUT_MS }, ['127.0.0.1']);
    expect(received).toBe(body);
  });

  it('reaches the pinned address, presenting the hostname and the given headers', async () => {
    const seen: Record<string, unknown> = {};
    const port = await listen((req, res) => {
      seen.host = req.headers.host;
      seen.auth = req.headers.authorization;
      seen.url = req.url;
      seen.method = req.method;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'm' }] }));
    });

    const response = await pinnedRequest(
      new URL(`http://${NO_SUCH_HOST}:${port}/v1/models?x=1`),
      { headers: { Authorization: 'Bearer k' }, timeoutMs: TIMEOUT_MS },
      ['127.0.0.1'],
    );

    expect(response.ok).toBe(true);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: [{ id: 'm' }] });
    expect(seen).toEqual({ host: `${NO_SUCH_HOST}:${port}`, auth: 'Bearer k', url: '/v1/models?x=1', method: 'GET' });
  });

  it('falls through to the next validated address when the first refuses the connection', async () => {
    const port = await listen((_req, res) => res.writeHead(204).end());
    const response = await pinnedRequest(new URL(`http://${NO_SUCH_HOST}:${port}/`), { timeoutMs: TIMEOUT_MS }, ['127.0.0.2', '127.0.0.1']);
    expect(response.status).toBe(204);
  });

  it('does not follow a redirect: the 302 comes back, and the target is never asked', async () => {
    const hits: Array<string | undefined> = [];
    const port = await listen((req, res) => {
      hits.push(req.url);
      res.writeHead(302, { location: '/elsewhere' }).end();
    });

    const response = await pinnedRequest(new URL(`http://${NO_SUCH_HOST}:${port}/v1`), { timeoutMs: TIMEOUT_MS }, ['127.0.0.1']);

    expect(response.status).toBe(302);
    expect(response.ok).toBe(false);
    expect(hits).toEqual(['/v1']);
  });

  it('sends the method and an empty body for POST and HEAD', async () => {
    const methods: Array<string | undefined> = [];
    const port = await listen((req, res) => {
      methods.push(req.method);
      res.writeHead(200).end();
    });
    await pinnedRequest(new URL(`http://${NO_SUCH_HOST}:${port}/`), { method: 'HEAD', timeoutMs: TIMEOUT_MS }, ['127.0.0.1']);
    await pinnedRequest(new URL(`http://${NO_SUCH_HOST}:${port}/`), { method: 'POST', headers: { 'Content-Length': '0' }, timeoutMs: TIMEOUT_MS }, [
      '127.0.0.1',
    ]);
    expect(methods).toEqual(['HEAD', 'POST']);
  });

  it('rejects when the connection is refused', async () => {
    const port = await listen((_req, res) => res.end());
    await new Promise((done) => server!.close(done));
    server = null;
    await expect(pinnedRequest(new URL(`http://${NO_SUCH_HOST}:${port}/`), { timeoutMs: TIMEOUT_MS }, ['127.0.0.1'])).rejects.toThrow();
  });

  it('rejects on the timeout', async () => {
    const port = await listen(() => {
      /* never answers */
    });
    const pending = pinnedRequest(new URL(`http://${NO_SUCH_HOST}:${port}/`), { timeoutMs: 50 }, ['127.0.0.1']);
    await expect(pending).rejects.toThrow();
    server!.closeAllConnections();
  });

  it('a body past the cap rejects instead of being held in memory', async () => {
    const port = await listen((_req, res) => {
      res.writeHead(200);
      res.write(Buffer.alloc(64 * 1024));
      res.write(Buffer.alloc(64 * 1024));
      res.end();
    });
    const pending = pinnedRequest(new URL(`http://${NO_SUCH_HOST}:${port}/`), { timeoutMs: TIMEOUT_MS, maxBodyBytes: 1024 }, ['127.0.0.1']);
    await expect(pending).rejects.toThrow(/too large/i);
  });

  it('an unparseable body reads as null, as the probes expect', async () => {
    const port = await listen((_req, res) => res.writeHead(200).end('not json'));
    const response = await pinnedRequest(new URL(`http://${NO_SUCH_HOST}:${port}/`), { timeoutMs: TIMEOUT_MS }, ['127.0.0.1']);
    expect(await response.json()).toBeNull();
  });

  it('over TLS the hostname stays the connection target, so SNI and the certificate check use it', () => {
    const request = vi.spyOn(https, 'request').mockImplementation(() => {
      throw new Error('captured');
    });

    void pinnedRequest(new URL('https://api.tenant.example.com/v1/models'), { timeoutMs: TIMEOUT_MS }, ['203.0.113.30']).catch(() => undefined);

    const [target, options] = request.mock.calls[0] as unknown as [URL, Record<string, unknown>];
    expect(target.hostname).toBe('api.tenant.example.com');
    expect(typeof options.lookup).toBe('function');
    expect(options).not.toHaveProperty('servername');
    expect(options).not.toHaveProperty('rejectUnauthorized');
    expect(options.agent).toBe(false);
  });

  it('the lookup answers only with the validated addresses, in both shapes Node asks for', () => {
    const request = vi.spyOn(https, 'request').mockImplementation(() => {
      throw new Error('captured');
    });
    void pinnedRequest(new URL('https://api.tenant.example.com/'), { timeoutMs: TIMEOUT_MS }, ['203.0.113.30', '2606:4700::1111']).catch(
      () => undefined,
    );
    const lookup = (request.mock.calls[0] as unknown as [URL, { lookup: (...a: unknown[]) => void }])[1].lookup;

    const all = vi.fn();
    lookup('anything.example.com', { all: true }, all);
    expect(all).toHaveBeenCalledWith(null, [
      { address: '203.0.113.30', family: 4 },
      { address: '2606:4700::1111', family: 6 },
    ]);

    const one = vi.fn();
    lookup('anything.example.com', {}, one);
    expect(one).toHaveBeenCalledWith(null, '203.0.113.30', 4);
  });
});

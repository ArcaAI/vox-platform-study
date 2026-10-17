/**
 * TASK-1071 — request ids, hooks and the logger on the transport. No OTel here (`otel: null`):
 * these signals must work for an integrator who never installs `@opentelemetry/api`.
 */

import { describe, expect, it, vi } from 'vitest';

import { APIConnectionError, HopeAPIError } from '../errors';
import { Telemetry, loggerFromEnv } from '../telemetry';
import type { HopeHooks, HopeLogger, HopeRequestHookContext } from '../telemetry';
import { Transport } from '../transport';

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}

function sentRequestIds(fetchImpl: ReturnType<typeof vi.fn<typeof fetch>>): (string | null)[] {
  return fetchImpl.mock.calls.map((call) => (call[1]?.headers as Headers).get('x-request-id'));
}

function transportWith(responses: (Response | Error)[], extra: { hooks?: HopeHooks; logger?: HopeLogger } = {}) {
  const fetchImpl = vi.fn<typeof fetch>(async () => {
    const next = responses.shift();
    if (next instanceof Error) throw next;
    return next ?? json(200, {});
  });
  const telemetry = new Telemetry({ otel: null, ...extra });
  const transport = new Transport({ baseUrl: 'http://localhost:8868', fetch: fetchImpl, telemetry, sleep: async () => {} });
  return { fetchImpl, transport, telemetry };
}

describe('X-Request-Id', () => {
  it('sends a fresh UUIDv7 per logical call', async () => {
    const { fetchImpl, transport } = transportWith([]);
    await transport.request({ path: 'agents' });
    await transport.request({ path: 'agents' });

    const [first, second] = sentRequestIds(fetchImpl);
    expect(first).toMatch(UUID_V7);
    expect(second).toMatch(UUID_V7);
    expect(first).not.toBe(second);
  });

  it('reuses the same id on every retry of one call', async () => {
    const { fetchImpl, transport } = transportWith([json(503, {}), json(502, {}), json(200, {})]);
    await transport.request({ path: 'agents' });

    const ids = sentRequestIds(fetchImpl);
    expect(ids).toHaveLength(3);
    expect(new Set(ids).size).toBe(1);
  });

  it('is sent without a Telemetry instance too', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => json(200, {}));
    await new Transport({ baseUrl: 'http://localhost:8868', fetch: fetchImpl }).request({ path: 'agents' });
    expect(sentRequestIds(fetchImpl)[0]).toMatch(UUID_V7);
  });

  it('keeps a caller-supplied X-Request-Id', async () => {
    const { fetchImpl, transport } = transportWith([]);
    await transport.request({ path: 'agents', headers: { 'X-Request-Id': 'caller-id' } });
    expect(sentRequestIds(fetchImpl)[0]).toBe('caller-id');
  });

  it('HopeAPIError carries the gateway-echoed id when present', async () => {
    const { transport } = transportWith([json(404, { message: 'nope' }, { 'x-request-id': 'gw-echo-1' })]);
    const err = await transport.request({ path: 'agents' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HopeAPIError);
    expect((err as HopeAPIError).requestId).toBe('gw-echo-1');
  });

  it('HopeAPIError falls back to the minted id when the gateway echoed none', async () => {
    const { fetchImpl, transport } = transportWith([json(400, { message: 'bad' })]);
    const err = (await transport.request({ path: 'agents' }).catch((e: unknown) => e)) as HopeAPIError;
    expect(err.requestId).toBe(sentRequestIds(fetchImpl)[0]);
  });

  it('a connection error carries the minted id', async () => {
    const { fetchImpl, transport } = transportWith([new TypeError('fetch failed')]);
    const err = (await transport.request({ method: 'POST', path: 'agents' }).catch((e: unknown) => e)) as APIConnectionError;
    expect(err).toBeInstanceOf(APIConnectionError);
    expect(err.requestId).toBe(sentRequestIds(fetchImpl)[0]);
  });

  it('stream() mints and falls back the same way', async () => {
    const { fetchImpl, transport } = transportWith([json(500, {})]);
    const err = (await transport.stream({ method: 'POST', path: 'x/stream' }).catch((e: unknown) => e)) as HopeAPIError;
    expect(err.requestId).toBe(sentRequestIds(fetchImpl)[0]);
    expect(err.requestId).toMatch(UUID_V7);
  });
});

describe('hooks', () => {
  function recordingHooks() {
    const events: [string, HopeRequestHookContext][] = [];
    const hooks: HopeHooks = {
      onRequest: (ctx) => events.push(['request', ctx]),
      onResponse: (ctx) => events.push(['response', ctx]),
      onRetry: (ctx) => events.push(['retry', ctx]),
      onError: (ctx) => events.push(['error', ctx]),
    };
    return { events, hooks };
  }

  it('fire in order across a retry, with the contract context and no bodies', async () => {
    const { events, hooks } = recordingHooks();
    const { transport } = transportWith([json(503, { message: 'secret transcript' }), json(200, { note: 'PHI' })], { hooks });

    await transport.request({ path: 'consultations/0192f0c4-1111-7aaa-8bbb-123456789abc' });

    expect(events.map(([name, ctx]) => [name, ctx.attempt, ctx.status])).toEqual([
      ['request', 0, undefined],
      ['response', 0, 503],
      ['retry', 0, 503],
      ['request', 1, undefined],
      ['response', 1, 200],
    ]);
    const requestId = events[0]?.[1].requestId;
    for (const [, ctx] of events) {
      expect(ctx).toMatchObject({ method: 'GET', urlTemplate: '/api/v1/consultations/:id', requestId, operation: 'GET /api/v1/consultations/:id' });
      expect(Object.keys(ctx).sort()).toEqual(expect.arrayContaining(['attempt', 'method', 'operation', 'requestId', 'urlTemplate']));
      expect(JSON.stringify(ctx)).not.toContain('transcript');
      expect(JSON.stringify(ctx)).not.toContain('PHI');
    }
    expect(events[1]?.[1].durationMs).toEqual(expect.any(Number));
  });

  it('onError fires once with the final error', async () => {
    const { events, hooks } = recordingHooks();
    const { transport } = transportWith([json(400, { message: 'bad' })], { hooks });

    await expect(transport.request({ path: 'agents' })).rejects.toThrow(HopeAPIError);

    expect(events.map(([name]) => name)).toEqual(['request', 'response', 'error']);
    expect(events[2]?.[1]).toMatchObject({ status: 400, error: expect.any(HopeAPIError) });
  });

  it('onError fires for a connection failure without an onResponse', async () => {
    const { events, hooks } = recordingHooks();
    const { transport } = transportWith([new TypeError('fetch failed')], { hooks });

    await expect(transport.request({ method: 'POST', path: 'agents' })).rejects.toThrow(APIConnectionError);
    expect(events.map(([name]) => name)).toEqual(['request', 'error']);
  });

  it('carries the logical operation name when one is active', async () => {
    const { events, hooks } = recordingHooks();
    const { transport, telemetry } = transportWith([], { hooks });

    await telemetry.runOperation('hope.agents.list', () => transport.request({ path: 'agents' }));
    expect(events[0]?.[1].operation).toBe('hope.agents.list');
  });

  it('a throwing hook never breaks the request', async () => {
    const warn = vi.fn();
    const { transport } = transportWith([], {
      logger: { warn },
      hooks: {
        onRequest: () => {
          throw new Error('hook bug');
        },
      },
    });
    await expect(transport.request({ path: 'agents' })).resolves.toEqual({});
    expect(warn).toHaveBeenCalledWith('hope.hook_failed', expect.objectContaining({ hook: 'onRequest' }));
  });
});

describe('logger', () => {
  it('logs request/response at debug and the final error at warn, without bodies', async () => {
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const { transport } = transportWith([json(503, { message: 'transcript text' }), json(422, { message: 'more PHI' })], { logger });

    await expect(transport.request({ path: 'agents' })).rejects.toThrow();

    expect(logger.debug).toHaveBeenCalledWith('hope.request', expect.objectContaining({ method: 'GET', urlTemplate: '/api/v1/agents', attempt: 0 }));
    expect(logger.debug).toHaveBeenCalledWith('hope.response', expect.objectContaining({ status: 503 }));
    expect(logger.warn).toHaveBeenCalledWith('hope.retry', expect.objectContaining({ status: 503, attempt: 0 }));
    expect(logger.warn).toHaveBeenCalledWith('hope.error', expect.objectContaining({ status: 422, errorType: 'HopeAPIError' }));
    const everything = JSON.stringify([logger.debug.mock.calls, logger.warn.mock.calls, logger.error.mock.calls]);
    expect(everything).not.toContain('transcript');
    expect(everything).not.toContain('PHI');
  });

  it('is silent by default (no HOPE_LOG)', () => {
    expect(loggerFromEnv({})).toBeUndefined();
    expect(loggerFromEnv({ HOPE_LOG: 'nonsense' })).toBeUndefined();
  });

  it('HOPE_LOG=<level> opts into a console logger at that threshold', () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const logger = loggerFromEnv({ HOPE_LOG: 'warn' });
      expect(logger).toBeDefined();
      logger?.debug?.('hope.request', { a: 1 });
      logger?.warn?.('hope.retry', { b: 2 });
      expect(debug).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith('[@arcaai/vox-node] hope.retry', { b: 2 });
    } finally {
      debug.mockRestore();
      warn.mockRestore();
    }
  });
});

/**
 * TASK-1071 — without a usable `@opentelemetry/api` the client is a silent no-op tracer.
 *
 * The peer is OPTIONAL: when it is not installed (the import rejects) or is a shape the SDK
 * cannot use, requests must go out exactly as before — no `traceparent` at all (a header
 * derived from the correlation id is a trace nobody started), `X-Correlation-ID` unchanged,
 * and nothing throws.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const mockFetch = vi.fn();
globalThis.fetch = mockFetch as unknown as typeof fetch;

const logger = {
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  http: vi.fn(),
  getCorrelationId: () => '4bf92f35-77b3-4da6-a3ce-929d0e0e4736',
};

async function loadClient() {
  const { AgenticClient } = await import('../AgenticClient.js');
  return new AgenticClient({ baseUrl: 'http://gw.test/api/v1', apiKey: 'k' }, logger as never);
}

beforeEach(() => {
  vi.resetModules();
  mockFetch.mockReset();
  mockFetch.mockImplementation(() => Promise.resolve(new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })));
});

afterEach(() => {
  vi.doUnmock('@opentelemetry/api');
});

describe('TASK-1071 — @opentelemetry/api absent', () => {
  it('sends no traceparent, keeps X-Correlation-ID and a UUIDv7 request id', async () => {
    vi.doMock('@opentelemetry/api', () => {
      throw new Error("Cannot find package '@opentelemetry/api'");
    });
    const client = await loadClient();
    await expect(client.get('/consultations/0190f3a1-7b2c-7d4e-8f00-123456789abc')).resolves.toEqual({});

    const headers = mockFetch.mock.calls[0][1].headers as Record<string, string>;
    expect(headers['traceparent']).toBeUndefined();
    expect(headers['X-Correlation-ID']).toBe('4bf92f35-77b3-4da6-a3ce-929d0e0e4736');
    expect(headers['X-Request-ID']).toMatch(UUID_V7);
  });

  it('treats an unusable API shape (no propagation, startSpan → undefined) as absent', async () => {
    vi.doMock('@opentelemetry/api', () => ({
      context: { active: () => ({}) },
      trace: { getTracer: () => ({ startSpan: () => undefined }) },
    }));
    const client = await loadClient();
    await client.post('/consultations/open', {});
    await client.postFormData('/voice-profiles', new FormData());
    for (const call of mockFetch.mock.calls) {
      expect((call[1].headers as Record<string, string>)['traceparent']).toBeUndefined();
    }
  });

  it('survives an API whose tracer throws', async () => {
    vi.doMock('@opentelemetry/api', () => ({
      SpanKind: { INTERNAL: 0, CLIENT: 2 },
      SpanStatusCode: { ERROR: 2 },
      context: { active: () => ({}), with: (_c: unknown, fn: () => unknown) => fn() },
      trace: {
        getTracer: () => ({
          startSpan: () => {
            throw new Error('tracer exploded');
          },
        }),
        setSpan: (c: unknown) => c,
      },
      propagation: { inject: () => undefined },
    }));
    const client = await loadClient();
    await expect(client.get('/auth/me')).resolves.toEqual({});
  });
});

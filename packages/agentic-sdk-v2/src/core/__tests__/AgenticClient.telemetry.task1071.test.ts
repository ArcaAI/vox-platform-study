/**
 * TASK-1071 — AgenticClient telemetry (real OTel API spans, W3C propagation, UUIDv7 request ids).
 *
 * `@opentelemetry/api` is an OPTIONAL peer, loaded lazily. This file stands a small recording
 * fake in for it (the API surface the SDK touches: trace / context / propagation / SpanKind /
 * SpanStatusCode) so the assertions are about what the SDK DOES with a host-registered API:
 * a logical INTERNAL span `hope.<resource>.<op>` parenting a CLIENT span `{METHOD} {template}`,
 * `traceparent` written by `propagation.inject`, and no id ever in a span name or attribute.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

interface FakeSpan {
  name: string;
  kind: number;
  attributes: Record<string, unknown>;
  parentSpanId?: string;
  spanId: string;
  traceId: string;
  ended: boolean;
  status?: { code: number; message?: string };
  exceptions: unknown[];
}

const otel = vi.hoisted(() => {
  const spans: FakeSpan[] = [];
  const tracers: Array<{ name: string; version?: string }> = [];
  const ROOT: Record<string, unknown> = {};
  let active: Record<string, unknown> = ROOT;
  let seq = 0;
  const hex = (n: number, width: number) => n.toString(16).padStart(width, '0');
  const api = {
    SpanKind: { INTERNAL: 0, SERVER: 1, CLIENT: 2, PRODUCER: 3, CONSUMER: 4 },
    SpanStatusCode: { UNSET: 0, OK: 1, ERROR: 2 },
    context: {
      active: () => active,
      with: <T>(ctx: Record<string, unknown>, fn: () => T): T => {
        const prev = active;
        active = ctx;
        try {
          return fn();
        } finally {
          active = prev;
        }
      },
    },
    trace: {
      getTracer: (name: string, version?: string) => {
        tracers.push({ name, version });
        return {
          startSpan: (name: string, options: { kind?: number; attributes?: Record<string, unknown> } = {}, ctx?: Record<string, unknown>) => {
            const parent = (ctx ?? active).span as FakeSpan | undefined;
            const record: FakeSpan = {
              name,
              kind: options.kind ?? 0,
              attributes: { ...(options.attributes ?? {}) },
              parentSpanId: parent?.spanId,
              spanId: hex(++seq, 16),
              traceId: parent?.traceId ?? hex(seq, 32),
              ended: false,
              exceptions: [],
            };
            spans.push(record);
            return {
              setAttribute: (k: string, v: unknown) => {
                record.attributes[k] = v;
              },
              setAttributes: (a: Record<string, unknown>) => Object.assign(record.attributes, a),
              setStatus: (s: { code: number; message?: string }) => {
                record.status = s;
              },
              recordException: (e: unknown) => record.exceptions.push(e),
              end: () => {
                record.ended = true;
              },
              spanContext: () => ({ traceId: record.traceId, spanId: record.spanId, traceFlags: 1 }),
              isRecording: () => true,
              __record: record,
            };
          },
        };
      },
      setSpan: (ctx: Record<string, unknown>, span: { __record: FakeSpan }) => ({ ...ctx, span: span.__record }),
      getSpan: (ctx: Record<string, unknown>) => ctx.span,
    },
    propagation: {
      inject: (ctx: Record<string, unknown>, carrier: Record<string, string>) => {
        const span = ctx.span as FakeSpan | undefined;
        if (span) carrier['traceparent'] = `00-${span.traceId}-${span.spanId}-01`;
      },
    },
  };
  return { api, spans, tracers, reset: () => ((spans.length = 0), (tracers.length = 0)) };
});

vi.mock('@opentelemetry/api', () => otel.api);

import { AgenticClient } from '../AgenticClient';
import { AgenticError } from '../../types';

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const CONSULTATION_ID = '0190f3a1-7b2c-7d4e-8f00-123456789abc';

function response(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(status === 204 ? null : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

const mockFetch = vi.fn();
globalThis.fetch = mockFetch as unknown as typeof fetch;

function headersOf(call: number): Record<string, string> {
  return mockFetch.mock.calls[call][1].headers as Record<string, string>;
}

function makeClient(extra: Partial<ConstructorParameters<typeof AgenticClient>[0]> = {}, logger?: unknown) {
  return new AgenticClient(
    { baseUrl: 'http://gw.test/api/v1', apiKey: 'k', tenantId: 't', ...extra },
    logger as ConstructorParameters<typeof AgenticClient>[1],
  );
}

beforeEach(() => {
  mockFetch.mockReset();
  otel.reset();
});

describe('TASK-1071 AgenticClient — logical + HTTP spans', () => {
  it('starts a logical INTERNAL span parenting a CLIENT span named by route template', async () => {
    mockFetch.mockResolvedValueOnce(response(200, { ok: true }));
    await makeClient().get(`/consultations/${CONSULTATION_ID}/summary`);

    expect(otel.tracers[0]).toMatchObject({ name: '@arcaai/vox' });
    const logical = otel.spans.find((s) => s.kind === otel.api.SpanKind.INTERNAL)!;
    const http = otel.spans.find((s) => s.kind === otel.api.SpanKind.CLIENT)!;
    expect(logical.name).toBe('hope.consultations.summary');
    expect(http.name).toBe('GET /consultations/:id/summary');
    expect(http.parentSpanId).toBe(logical.spanId);
    expect(logical.ended && http.ended).toBe(true);

    expect(http.attributes).toMatchObject({
      'http.request.method': 'GET',
      'http.response.status_code': 200,
      'url.template': '/consultations/:id/summary',
      'server.address': 'gw.test',
      'hope.sdk.name': '@arcaai/vox',
    });
    expect(logical.attributes['hope.operation']).toBe('hope.consultations.summary');
    expect(typeof logical.attributes['hope.sdk.version']).toBe('string');
  });

  it('never puts an id in a span name or attribute', async () => {
    mockFetch.mockResolvedValueOnce(response(200, {}));
    await makeClient().post(`/consultations/${CONSULTATION_ID}/attachments/42/complete?token=abc`, { x: 1 });

    const dump = JSON.stringify(otel.spans.map((s) => ({ name: s.name, attributes: s.attributes })));
    expect(dump).not.toContain(CONSULTATION_ID);
    expect(dump).not.toContain('/42/');
    expect(dump).not.toContain('token=abc');
    expect(otel.spans.find((s) => s.kind === otel.api.SpanKind.CLIENT)!.name).toBe('POST /consultations/:id/attachments/:id/complete');
  });

  it('derives list / get / create / update / delete ops for a bare resource', async () => {
    mockFetch.mockImplementation(() => Promise.resolve(response(200, {})));
    const client = makeClient();
    await client.get('/agents?task=SPEECH_TO_TEXT');
    await client.get(`/agents/${CONSULTATION_ID}`);
    await client.post('/agents', {});
    await client.patch(`/agents/${CONSULTATION_ID}`, {});
    await client.delete(`/agents/${CONSULTATION_ID}`);
    await client.post('/consultations/open', {});
    const names = otel.spans.filter((s) => s.kind === otel.api.SpanKind.INTERNAL).map((s) => s.name);
    expect(names).toEqual([
      'hope.agents.list',
      'hope.agents.get',
      'hope.agents.create',
      'hope.agents.update',
      'hope.agents.delete',
      'hope.consultations.open',
    ]);
  });

  it('writes traceparent through propagation.inject from the HTTP span, not from the correlation id', async () => {
    const logger = {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      http: vi.fn(),
      getCorrelationId: () => '4bf92f35-77b3-4da6-a3ce-929d0e0e4736',
    };
    mockFetch.mockResolvedValueOnce(response(200, {}));
    await makeClient({}, logger).get('/auth/me');

    const http = otel.spans.find((s) => s.kind === otel.api.SpanKind.CLIENT)!;
    const headers = headersOf(0);
    expect(headers['traceparent']).toBe(`00-${http.traceId}-${http.spanId}-01`);
    expect(headers['traceparent']).not.toContain('4bf92f3577b34da6a3ce929d0e0e4736');
    expect(headers['X-Correlation-ID']).toBe('4bf92f35-77b3-4da6-a3ce-929d0e0e4736');
  });

  it('with instrumentHttp: false emits only the logical span and propagates it', async () => {
    mockFetch.mockResolvedValueOnce(response(200, {}));
    await makeClient({ telemetry: { instrumentHttp: false } }).get('/auth/me');

    expect(otel.spans).toHaveLength(1);
    expect(otel.spans[0].kind).toBe(otel.api.SpanKind.INTERNAL);
    expect(headersOf(0)['traceparent']).toBe(`00-${otel.spans[0].traceId}-${otel.spans[0].spanId}-01`);
  });

  it('marks 4xx/5xx spans as ERROR with error.type and the gateway code', async () => {
    mockFetch.mockResolvedValueOnce(response(409, { message: 'nope', code: 'CONSULTATION_APPROVED' }));
    await expect(makeClient().post(`/consultations/${CONSULTATION_ID}/stop`, {})).rejects.toBeInstanceOf(AgenticError);

    const http = otel.spans.find((s) => s.kind === otel.api.SpanKind.CLIENT)!;
    const logical = otel.spans.find((s) => s.kind === otel.api.SpanKind.INTERNAL)!;
    expect(http.status?.code).toBe(otel.api.SpanStatusCode.ERROR);
    expect(http.attributes).toMatchObject({ 'http.response.status_code': 409, 'error.type': '409', 'hope.error.code': 'CONSULTATION_APPROVED' });
    expect(logical.status?.code).toBe(otel.api.SpanStatusCode.ERROR);
    expect(logical.ended).toBe(true);
  });
});

describe('TASK-1071 AgenticClient — X-Request-Id', () => {
  it('mints a fresh UUIDv7 per logical call', async () => {
    mockFetch.mockImplementation(() => Promise.resolve(response(200, {})));
    const client = makeClient();
    await client.get('/auth/me');
    await client.get('/auth/me');
    const a = headersOf(0)['X-Request-ID'];
    const b = headersOf(1)['X-Request-ID'];
    expect(a).toMatch(UUID_V7);
    expect(b).toMatch(UUID_V7);
    expect(a).not.toBe(b);
  });

  it('reuses the request id on the 401 → refresh retry (one logical span, two HTTP spans)', async () => {
    mockFetch.mockResolvedValueOnce(response(401, { message: 'expired' })).mockResolvedValueOnce(response(200, { ok: 1 }));
    const client = makeClient();
    client.setOnUnauthorized(async () => true);
    await client.get('/consultations');

    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(headersOf(1)['X-Request-ID']).toBe(headersOf(0)['X-Request-ID']);
    expect(otel.spans.filter((s) => s.kind === otel.api.SpanKind.INTERNAL)).toHaveLength(1);
    const httpSpans = otel.spans.filter((s) => s.kind === otel.api.SpanKind.CLIENT);
    expect(httpSpans).toHaveLength(2);
    expect(httpSpans.every((s) => s.attributes['hope.request_id'] === headersOf(0)['X-Request-ID'])).toBe(true);
  });

  it('puts the gateway-echoed X-Request-Id on AgenticError.context.requestId', async () => {
    mockFetch.mockResolvedValueOnce(response(500, { message: 'boom' }, { 'x-request-id': '0190f3a1-0000-7000-8000-gateway00001' }));
    const err = await makeClient()
      .get('/auth/me')
      .catch((e: unknown) => e as AgenticError);
    expect(err).toBeInstanceOf(AgenticError);
    expect((err as AgenticError).context?.requestId).toBe('0190f3a1-0000-7000-8000-gateway00001');
  });

  it('falls back to the minted id when the gateway echoes none', async () => {
    mockFetch.mockResolvedValueOnce(response(404, { message: 'gone' }));
    const err = (await makeClient()
      .get('/auth/me')
      .catch((e: unknown) => e)) as AgenticError;
    expect(err.context?.requestId).toBe(headersOf(0)['X-Request-ID']);
    expect(err.context?.requestId).toMatch(UUID_V7);
  });

  it('carries the minted id on a network error', async () => {
    mockFetch.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const err = (await makeClient()
      .get('/auth/me')
      .catch((e: unknown) => e)) as AgenticError;
    expect(err.code).toBe('NETWORK_ERROR');
    expect(err.context?.requestId).toBe(headersOf(0)['X-Request-ID']);
  });

  it('uses UUIDv7 request ids on the raw and multipart paths too', async () => {
    mockFetch.mockImplementation(() => Promise.resolve(response(200, {})));
    const client = makeClient();
    await client.requestRaw('/workflows/soap/runs/r1/result');
    await client.postFormData('/voice-profiles', new FormData());
    expect(headersOf(0)['X-Request-ID']).toMatch(UUID_V7);
    expect(headersOf(1)['X-Request-ID']).toMatch(UUID_V7);
  });
});

describe('TASK-1071 AgenticClient.sendTelemetry — gateway ingest', () => {
  it('POSTs OTLP JSON to /telemetry/v1/<signal> with the client credentials and no spans', async () => {
    mockFetch.mockResolvedValueOnce(response(202, {}));
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), http: vi.fn(), getCorrelationId: () => undefined };
    const client = makeClient({ accessToken: 'jwt-1' }, logger);
    logger.debug.mockClear(); // the constructor's own "initialized" line
    await client.sendTelemetry('logs', '{"resourceLogs":[]}');

    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toBe('http://gw.test/api/v1/telemetry/v1/logs');
    expect(init.method).toBe('POST');
    expect(init.body).toBe('{"resourceLogs":[]}');
    expect(init.keepalive).toBe(true);
    expect(init.headers).toMatchObject({
      'Content-Type': 'application/json',
      Authorization: 'Bearer jwt-1',
      'X-API-Key': 'k',
      'X-Tenant-ID': 't',
    });
    expect(otel.spans).toHaveLength(0);
    // A log flush that logs would feed itself.
    expect(logger.debug).not.toHaveBeenCalled();
    expect(logger.http).not.toHaveBeenCalled();
  });

  it('rejects on a non-2xx so the transport can keep its buffer', async () => {
    mockFetch.mockResolvedValueOnce(response(413, {}));
    await expect(makeClient().sendTelemetry('logs', '{}')).rejects.toThrow(/413/);
  });
});

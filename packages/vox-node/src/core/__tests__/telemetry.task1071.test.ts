/**
 * TASK-1071 — vox-node tracing: optional `@opentelemetry/api`, logical + HTTP spans, the attribute
 * allow-list, and W3C propagation. Frozen contract: docs/implementation/TASK-1071-SDK-Observability §5.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Transport } from '../transport';
import { Telemetry, loadOtelApi, loadOtelApiSync, toUrlTemplate } from '../telemetry';
import type { OtelApiLike } from '../telemetry';
import { api, installFakeOtel } from './support/fake-otel';
import type { FakeOtel } from './support/fake-otel';

const PACKAGE_VERSION = (JSON.parse(readFileSync(join(__dirname, '..', '..', '..', 'package.json'), 'utf8')) as { version: string }).version;

const ALLOWED_ATTRIBUTES = new Set([
  'hope.sdk.name',
  'hope.sdk.version',
  'hope.operation',
  'hope.request_id',
  'hope.error.code',
  'hope.credential_class',
  'http.request.method',
  'http.response.status_code',
  'url.template',
  'server.address',
  'error.type',
  'exception.type',
]);

const CONSULTATION_ID = '0192f0c4-1111-7aaa-8bbb-123456789abc';

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}

const otelApi = api as unknown as OtelApiLike;

describe('toUrlTemplate', () => {
  it.each([
    [`consultations/${CONSULTATION_ID}`, '/api/v1/consultations/:id'],
    [`/consultations/${CONSULTATION_ID}/recording/start`, '/api/v1/consultations/:id/recording/start'],
    ['consultations/open', '/api/v1/consultations/open'],
    ['workflows/soap-v2/runs/abc123/stream-ticket', '/api/v1/workflows/:id/runs/:id/stream-ticket'],
    ['admin/users/12345', '/api/v1/admin/users/:id'],
    ['consultations/by-ref/MRN%2F0042', '/api/v1/consultations/by-ref/:id'],
    ['dna-writing-styles/ingest/jobs/J-77', '/api/v1/dna-writing-styles/ingest/jobs/:id'],
    ['tenants/me/context-schema?x=1', '/api/v1/tenants/me/context-schema'],
  ])('%s → %s', (path, expected) => {
    expect(toUrlTemplate(path)).toBe(expected);
  });
});

describe('loading @opentelemetry/api', () => {
  it('resolves to null — never throws — when the module is absent', async () => {
    await expect(loadOtelApi(() => import('@opentelemetry/this-package-does-not-exist' as string))).resolves.toBeNull();
  });

  it('resolves the real API when it is installed', async () => {
    const loaded = await loadOtelApi();
    expect(loaded?.trace).toBeDefined();
    expect(typeof loaded?.propagation.inject).toBe('function');
  });

  it('the synchronous probe answers undefined (not a throw) when require fails', () => {
    expect(
      loadOtelApiSync(() => {
        throw new Error('Cannot find module');
      }),
    ).toBeUndefined();
  });
});

describe('Telemetry without an OTel API (absent peer)', () => {
  it('runs operations and requests with zero spans, no traceparent and no throw', async () => {
    const telemetry = new Telemetry({ otel: null });
    const fetchImpl = vi.fn<typeof fetch>(async () => json(200, { ok: true }));
    const transport = new Transport({ baseUrl: 'http://localhost:8868', fetch: fetchImpl, telemetry });

    const result = await telemetry.runOperation('hope.consultations.get', () => transport.request({ path: `consultations/${CONSULTATION_ID}` }));

    expect(result).toEqual({ ok: true });
    const headers = fetchImpl.mock.calls[0]?.[1]?.headers as Headers;
    expect(headers.get('traceparent')).toBeNull();
    expect(telemetry.runOperation('hope.x.sync', () => 42)).toBe(42);
  });
});

describe('Telemetry with a host-registered OTel SDK', () => {
  let otel: FakeOtel;
  beforeEach(() => {
    otel = installFakeOtel();
  });
  afterEach(() => {
    otel.uninstall();
  });

  function setup(options: { instrumentHttp?: boolean } = {}, responder: () => Response = () => json(200, { id: CONSULTATION_ID })) {
    const telemetry = new Telemetry({ otel: otelApi, credentialClass: 'api_key', ...options });
    const fetchImpl = vi.fn<typeof fetch>(async () => responder());
    const transport = new Transport({ baseUrl: 'http://hope.example:8868', fetch: fetchImpl, telemetry, maxRetries: 0 });
    return { telemetry, fetchImpl, transport };
  }

  it('emits a logical INTERNAL span parenting one CLIENT span per HTTP call, named from the route template', async () => {
    const { telemetry, transport, fetchImpl } = setup();

    await telemetry.runOperation('hope.consultations.get', () => transport.request({ path: `consultations/${CONSULTATION_ID}` }));

    expect(otel.spans).toHaveLength(2);
    const [logical, http] = otel.spans;
    expect(logical).toMatchObject({
      name: 'hope.consultations.get',
      kind: api.SpanKind.INTERNAL,
      ended: true,
      tracerName: '@arcaai/vox-node',
      tracerVersion: PACKAGE_VERSION,
    });
    expect(logical?.attributes).toMatchObject({
      'hope.sdk.name': '@arcaai/vox-node',
      'hope.sdk.version': PACKAGE_VERSION,
      'hope.operation': 'hope.consultations.get',
      'hope.credential_class': 'api_key',
    });
    expect(http).toMatchObject({
      name: 'GET /api/v1/consultations/:id',
      kind: api.SpanKind.CLIENT,
      ended: true,
      parentSpanId: logical?.spanId,
      traceId: logical?.traceId,
    });
    expect(http?.attributes).toMatchObject({
      'http.request.method': 'GET',
      'http.response.status_code': 200,
      'url.template': '/api/v1/consultations/:id',
      'server.address': 'hope.example',
      'hope.operation': 'hope.consultations.get',
    });
    expect(http?.attributes['hope.request_id']).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);

    const headers = fetchImpl.mock.calls[0]?.[1]?.headers as Headers;
    expect(headers.get('traceparent')).toBe(`00-${http?.traceId}-${http?.spanId}-01`);
  });

  it('stamps only allow-listed attributes and never an id from the URL', async () => {
    const { telemetry, transport } = setup({}, () => json(404, { message: `Consultation ${CONSULTATION_ID} not found`, code: 'NOT_FOUND' }));

    await expect(
      telemetry.runOperation('hope.consultations.get', () => transport.request({ path: `consultations/${CONSULTATION_ID}` })),
    ).rejects.toThrow();

    for (const span of otel.spans) {
      for (const key of Object.keys(span.attributes)) expect(ALLOWED_ATTRIBUTES, key).toContain(key);
      expect(JSON.stringify(span)).not.toContain(CONSULTATION_ID);
      expect(span.exceptions).toEqual([]);
    }
  });

  it('marks a 4xx/5xx as an error with error.type = the status code and the domain code', async () => {
    const { telemetry, transport } = setup({}, () => json(503, { message: 'down', code: 'UPSTREAM_UNAVAILABLE' }));

    await expect(telemetry.runOperation('hope.jobs.get', () => transport.request({ path: 'consultations/jobs/j1' }))).rejects.toThrow();

    const [logical, http] = otel.spans;
    expect(http?.status.code).toBe(api.SpanStatusCode.ERROR);
    expect(http?.attributes).toMatchObject({ 'http.response.status_code': 503, 'error.type': '503', 'hope.error.code': 'UPSTREAM_UNAVAILABLE' });
    expect(logical?.status.code).toBe(api.SpanStatusCode.ERROR);
    expect(logical?.attributes).toMatchObject({
      'error.type': 'HopeAPIError',
      'exception.type': 'HopeAPIError',
      'hope.error.code': 'UPSTREAM_UNAVAILABLE',
    });
  });

  it('names a connection failure by its error class', async () => {
    const telemetry = new Telemetry({ otel: otelApi });
    const transport = new Transport({
      baseUrl: 'http://hope.example',
      telemetry,
      maxRetries: 0,
      fetch: async () => {
        throw new TypeError('fetch failed');
      },
    });

    await expect(transport.request({ path: 'agents' })).rejects.toThrow();

    expect(otel.spans).toHaveLength(1);
    expect(otel.spans[0]?.attributes).toMatchObject({ 'error.type': 'APIConnectionError', 'exception.type': 'APIConnectionError' });
    expect(otel.spans[0]?.attributes['http.response.status_code']).toBeUndefined();
  });

  it('emits one CLIENT span per attempt when a request is retried', async () => {
    const responses = [json(503, {}), json(200, {})];
    const telemetry = new Telemetry({ otel: otelApi });
    const transport = new Transport({ baseUrl: 'http://hope.example', telemetry, fetch: async () => responses.shift()!, sleep: async () => {} });

    await transport.request({ path: 'agents' });

    expect(otel.spans.map((s) => [s.name, s.attributes['http.response.status_code']])).toEqual([
      ['GET /api/v1/agents', 503],
      ['GET /api/v1/agents', 200],
    ]);
    expect(otel.spans[0]?.attributes['hope.request_id']).toBe(otel.spans[1]?.attributes['hope.request_id']);
  });

  it('instrumentHttp: false skips the CLIENT span but still propagates the logical span', async () => {
    const { telemetry, transport, fetchImpl } = setup({ instrumentHttp: false });

    await telemetry.runOperation('hope.consultations.get', () => transport.request({ path: `consultations/${CONSULTATION_ID}` }));

    expect(otel.spans.map((s) => s.name)).toEqual(['hope.consultations.get']);
    const headers = fetchImpl.mock.calls[0]?.[1]?.headers as Headers;
    expect(headers.get('traceparent')).toBe(`00-${otel.spans[0]?.traceId}-${otel.spans[0]?.spanId}-01`);
  });

  it('ends a logical span on a synchronous throw and rethrows', () => {
    const telemetry = new Telemetry({ otel: otelApi });
    expect(() =>
      telemetry.runOperation('hope.x.boom', () => {
        throw new RangeError('bad');
      }),
    ).toThrow(RangeError);
    expect(otel.spans[0]).toMatchObject({ ended: true, status: { code: api.SpanStatusCode.ERROR } });
    expect(otel.spans[0]?.attributes['exception.type']).toBe('RangeError');
  });

  it('keeps a logical span open across an async generator and parents its HTTP calls', async () => {
    const { telemetry, transport } = setup();
    async function* pages(): AsyncGenerator<unknown, void, void> {
      yield await transport.request({ path: 'agents' });
      yield await transport.request({ path: 'agents' });
    }

    const iterable = telemetry.runOperation('hope.agents.listAll', () => pages());
    expect(otel.spans[0]?.ended).toBe(false);
    const seen: unknown[] = [];
    for await (const page of iterable) seen.push(page);

    expect(seen).toHaveLength(2);
    const [logical, ...http] = otel.spans;
    expect(logical?.ended).toBe(true);
    expect(http.map((s) => s.parentSpanId)).toEqual([logical?.spanId, logical?.spanId]);
  });

  it('exposes the logical operation name to the transport', async () => {
    const telemetry = new Telemetry({ otel: otelApi });
    expect(telemetry.currentOperation()).toBeUndefined();
    await telemetry.runOperation('hope.tenants.contextSchema', async () => {
      await Promise.resolve();
      expect(telemetry.currentOperation()).toBe('hope.tenants.contextSchema');
    });
  });
});

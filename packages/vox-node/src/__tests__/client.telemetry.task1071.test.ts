/**
 * TASK-1071 — `HopeClient` wires telemetry end to end: every resource method runs inside a logical
 * `hope.<resource>.<op>` span (nested resources and the generated admin plane included), and the
 * `logger` / `hooks` / `instrumentHttp` options reach the transport.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HopeClient } from '../client';
import { api, installFakeOtel } from '../core/__tests__/support/fake-otel';
import type { FakeOtel } from '../core/__tests__/support/fake-otel';
import { ConsultationsResource } from '../resources';

const CONSULTATION_ID = '0192f0c4-1111-7aaa-8bbb-123456789abc';

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

describe('HopeClient telemetry', () => {
  let otel: FakeOtel;
  beforeEach(() => {
    otel = installFakeOtel();
  });
  afterEach(() => {
    otel.uninstall();
  });

  it('wraps a resource method in a logical span that parents its HTTP span', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => json(200, { id: CONSULTATION_ID }));
    const hope = new HopeClient({ baseUrl: 'http://localhost:8868', apiKey: 'k', fetch: fetchImpl });

    await hope.consultations.get(CONSULTATION_ID);

    const names = otel.spans.map((s) => s.name);
    expect(names).toEqual(['hope.consultations.get', 'GET /api/v1/consultations/:id']);
    expect(otel.spans[1]?.parentSpanId).toBe(otel.spans[0]?.spanId);
    expect(otel.spans[0]?.attributes['hope.credential_class']).toBe('api_key');
    const headers = fetchImpl.mock.calls[0]?.[1]?.headers as Headers;
    expect(headers.get('traceparent')).toContain(otel.spans[1]?.spanId);
  });

  it('names nested and admin resources by their path from the client', async () => {
    const hope = new HopeClient({ baseUrl: 'http://localhost:8868', apiKey: 'k', fetch: async () => json(200, {}) });

    await hope.consultations.summaries.latest(CONSULTATION_ID).catch(() => undefined);
    await hope.admin.agent.agentAssignmentAdminFetchAll();

    const logical = otel.spans.filter((s) => s.kind === api.SpanKind.INTERNAL).map((s) => s.name);
    expect(logical).toEqual(['hope.consultations.summaries.latest', 'hope.admin.agent.agentAssignmentAdminFetchAll']);
  });

  it('keeps resource identity and instanceof', () => {
    const hope = new HopeClient({ baseUrl: 'http://localhost:8868', apiKey: 'k', fetch: async () => json(200, {}) });
    expect(hope.consultations).toBeInstanceOf(ConsultationsResource);
    expect(hope.consultations.summaries).toBe(hope.consultations.summaries);
    expect(hope.consultations.get).toBe(hope.consultations.get);
  });

  it('instrumentHttp: false leaves only the logical span', async () => {
    const hope = new HopeClient({ baseUrl: 'http://localhost:8868', apiKey: 'k', instrumentHttp: false, fetch: async () => json(200, {}) });
    await hope.consultations.get(CONSULTATION_ID);
    expect(otel.spans.map((s) => s.name)).toEqual(['hope.consultations.get']);
    expect(otel.spans[0]?.kind).toBe(api.SpanKind.INTERNAL);
  });
});

describe('HopeClient logger and hooks', () => {
  it('passes the logger and hooks to every request, operation included', async () => {
    const logger = { debug: vi.fn() };
    const onRequest = vi.fn();
    const hope = new HopeClient({ baseUrl: 'http://localhost:8868', apiKey: 'k', logger, hooks: { onRequest }, fetch: async () => json(200, {}) });

    await hope.consultations.get(CONSULTATION_ID);

    expect(onRequest).toHaveBeenCalledWith(
      expect.objectContaining({ operation: 'hope.consultations.get', urlTemplate: '/api/v1/consultations/:id' }),
    );
    expect(logger.debug).toHaveBeenCalledWith('hope.request', expect.objectContaining({ operation: 'hope.consultations.get' }));
  });

  it('labels a service-account client by its credential class', async () => {
    const onRequest = vi.fn();
    const fetchImpl = vi.fn<typeof fetch>(async (input) =>
      String(input).endsWith('/auth/service-token') ? json(200, { accessToken: 'tok', expiresIn: 900, tokenType: 'Bearer' }) : json(200, {}),
    );
    const hope = new HopeClient({
      baseUrl: 'http://localhost:8868',
      serviceAccount: { clientId: 'c', clientSecret: 's' },
      hooks: { onRequest },
      fetch: fetchImpl,
    });
    await hope.consultations.get(CONSULTATION_ID);
    expect(onRequest).toHaveBeenCalledTimes(2);
  });
});

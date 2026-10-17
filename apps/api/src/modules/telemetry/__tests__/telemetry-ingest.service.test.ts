/**
 * The browser OTLP ingest relay.
 *
 * What it must guarantee, in order of how much a regression would cost:
 *   1. The tenant on a forwarded record is the CREDENTIAL's, never the body's — a client can put
 *      any `hope.tenant_id` it likes in its resource and must not be able to file telemetry under
 *      another tenant.
 *   2. Telemetry never fails the client: no collector configured, or a collector that errors or
 *      hangs, is a 202 and a drop.
 *   3. Only OTLP/HTTP JSON up to 256 KiB is accepted (415 / 413), and a body that is not an OTLP
 *      export request is a 400.
 */
import { BadRequestException, Logger, PayloadTooLargeException, UnsupportedMediaTypeException } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TELEMETRY_MAX_BODY_BYTES, TelemetryIngestService, type TelemetryIngestRequest } from '../telemetry-ingest.service';

const clsStore: Record<string, unknown> = {};
const cls = { get: vi.fn((key: string) => clsStore[key]) };

let collectorUrl: string | undefined;
const config = { getConfigValue: vi.fn((key: string) => (key === 'OTEL_COLLECTOR_HTTP_URL' ? collectorUrl : undefined)) };

const fetchMock = vi.fn();

function make(): TelemetryIngestService {
  return new TelemetryIngestService(config as never, cls as never);
}

type Attr = { key: string; value: Record<string, unknown> };

const str = (key: string, value: string): Attr => ({ key, value: { stringValue: value } });

function tracesBody(...resources: Array<{ attributes?: Attr[] } | undefined>) {
  return {
    resourceSpans: resources.map((resource) => ({
      ...(resource === undefined ? {} : { resource }),
      scopeSpans: [{ scope: { name: '@arcaai/vox' }, spans: [{ name: 'hope.consultations.open' }] }],
    })),
  };
}

function request(body: unknown, over: Partial<TelemetryIngestRequest> = {}): TelemetryIngestRequest {
  const raw = Buffer.from(JSON.stringify(body));
  return { contentType: 'application/json', byteLength: raw.length, body, ...over };
}

/** The JSON the relay actually sent to the collector. */
function forwarded(): { url: string; init: RequestInit; body: Record<string, unknown> } {
  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  return { url, init, body: JSON.parse(String(init.body)) as Record<string, unknown> };
}

function resourceAttrs(body: Record<string, unknown>, listKey: 'resourceSpans' | 'resourceLogs', i = 0): Attr[] {
  const list = body[listKey] as Array<{ resource: { attributes: Attr[] } }>;
  return list[i].resource.attributes;
}

beforeEach(() => {
  vi.clearAllMocks();
  for (const key of Object.keys(clsStore)) delete clsStore[key];
  clsStore.tenantId = 'tenant-a';
  clsStore.credentialClass = 'apiKey';
  collectorUrl = 'http://otel-collector:4318';
  fetchMock.mockResolvedValue(new Response('{}', { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('forwarding to the collector', () => {
  it('posts traces to <collector>/v1/traces as JSON', async () => {
    const result = await make().ingest('traces', request(tracesBody({ attributes: [] })));

    expect(result).toEqual({ outcome: 'forwarded' });
    const { url, init } = forwarded();
    expect(url).toBe('http://otel-collector:4318/v1/traces');
    expect(init.method).toBe('POST');
    expect(new Headers(init.headers).get('content-type')).toBe('application/json');
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('posts logs to <collector>/v1/logs and tolerates a trailing slash on the configured URL', async () => {
    collectorUrl = 'http://otel-collector:4318/';
    await make().ingest('logs', request({ resourceLogs: [{ resource: { attributes: [] }, scopeLogs: [] }] }));

    expect(forwarded().url).toBe('http://otel-collector:4318/v1/logs');
  });

  it('forwards nothing that identifies the caller beyond the two stamped attributes (no auth headers)', async () => {
    await make().ingest('traces', request(tracesBody({ attributes: [] })));

    const headers = new Headers(forwarded().init.headers);
    expect([...headers.keys()]).toEqual(['content-type']);
  });
});

describe('resource attributes are the gateway`s, not the client`s', () => {
  it('stamps hope.tenant_id and hope.credential_class on every resourceSpans entry', async () => {
    await make().ingest('traces', request(tracesBody({ attributes: [str('service.name', 'clinic-app')] }, { attributes: [] })));

    const { body } = forwarded();
    for (const i of [0, 1]) {
      const attrs = resourceAttrs(body, 'resourceSpans', i);
      expect(attrs).toContainEqual(str('hope.tenant_id', 'tenant-a'));
      expect(attrs).toContainEqual(str('hope.credential_class', 'apiKey'));
    }
    expect(resourceAttrs(body, 'resourceSpans', 0)).toContainEqual(str('service.name', 'clinic-app'));
  });

  it('OVERWRITES a client-supplied tenant (cross-tenant attribution attempt) and drops every duplicate', async () => {
    const forged = { attributes: [str('hope.tenant_id', 'tenant-b'), str('hope.tenant_id', 'tenant-c'), str('hope.credential_class', 'jwt')] };
    await make().ingest('traces', request(tracesBody(forged)));

    const attrs = resourceAttrs(forwarded().body, 'resourceSpans');
    expect(attrs.filter((a) => a.key === 'hope.tenant_id')).toEqual([str('hope.tenant_id', 'tenant-a')]);
    expect(attrs.filter((a) => a.key === 'hope.credential_class')).toEqual([str('hope.credential_class', 'apiKey')]);
  });

  it('creates the resource when an entry has none, and stamps resourceLogs the same way', async () => {
    await make().ingest('logs', request({ resourceLogs: [{ scopeLogs: [] }] }));

    const attrs = resourceAttrs(forwarded().body, 'resourceLogs');
    expect(attrs).toEqual([str('hope.tenant_id', 'tenant-a'), str('hope.credential_class', 'apiKey')]);
  });

  it('with no tenant in context, strips the client`s tenant and invents none', async () => {
    delete clsStore.tenantId;
    await make().ingest('traces', request(tracesBody({ attributes: [str('hope.tenant_id', 'tenant-b')] })));

    const attrs = resourceAttrs(forwarded().body, 'resourceSpans');
    expect(attrs.some((a) => a.key === 'hope.tenant_id')).toBe(false);
    expect(attrs).toContainEqual(str('hope.credential_class', 'apiKey'));
  });
});

describe('telemetry never fails the client', () => {
  it('drops (202) without calling anything when OTEL_COLLECTOR_HTTP_URL is unset', async () => {
    collectorUrl = undefined;
    const result = await make().ingest('traces', request(tracesBody({ attributes: [] })));

    expect(result).toEqual({ outcome: 'dropped', reason: 'collector-unset' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('drops and warns when the collector answers non-2xx', async () => {
    fetchMock.mockResolvedValue(new Response('busy', { status: 503 }));
    const result = await make().ingest('traces', request(tracesBody({ attributes: [] })));

    expect(result).toEqual({ outcome: 'dropped', reason: 'collector-error' });
    expect(Logger.prototype.warn).toHaveBeenCalledTimes(1);
  });

  it('drops and warns when the collector is unreachable or times out', async () => {
    fetchMock.mockRejectedValue(new DOMException('The operation timed out.', 'TimeoutError'));
    const result = await make().ingest('logs', request({ resourceLogs: [] }));

    expect(result).toEqual({ outcome: 'dropped', reason: 'collector-error' });
    expect(Logger.prototype.warn).toHaveBeenCalledTimes(1);
  });
});

describe('what the relay refuses', () => {
  it.each([undefined, '', 'application/x-protobuf', 'text/plain'])('415 for content type %j', async (contentType) => {
    await expect(make().ingest('traces', request(tracesBody(), { contentType }))).rejects.toBeInstanceOf(UnsupportedMediaTypeException);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('accepts application/json with a charset parameter', async () => {
    await expect(make().ingest('traces', request(tracesBody(), { contentType: 'Application/JSON; charset=utf-8' }))).resolves.toEqual({
      outcome: 'forwarded',
    });
  });

  it('413 above 256 KiB, and exactly 256 KiB is accepted', async () => {
    expect(TELEMETRY_MAX_BODY_BYTES).toBe(256 * 1024);
    await expect(make().ingest('traces', request(tracesBody(), { byteLength: TELEMETRY_MAX_BODY_BYTES + 1 }))).rejects.toBeInstanceOf(
      PayloadTooLargeException,
    );
    await expect(make().ingest('traces', request(tracesBody(), { byteLength: TELEMETRY_MAX_BODY_BYTES }))).resolves.toEqual({
      outcome: 'forwarded',
    });
  });

  it.each([
    ['a non-object body', []],
    ['a null body', null],
    ['resourceSpans that is not an array', { resourceSpans: {} }],
    ['an entry that is not an object', { resourceSpans: ['x'] }],
    ['a resource whose attributes is not an array', { resourceSpans: [{ resource: { attributes: 'x' } }] }],
  ])('400 for %s', async (_label, body) => {
    await expect(make().ingest('traces', request(body))).rejects.toBeInstanceOf(BadRequestException);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('400 when the logs route receives a traces payload key only (wrong signal list is not stamped)', async () => {
    await expect(make().ingest('logs', request({ resourceLogs: 'nope' }))).rejects.toBeInstanceOf(BadRequestException);
  });

  it('size and type are checked before the collector is even considered (unset collector still 413)', async () => {
    collectorUrl = undefined;
    await expect(make().ingest('traces', request(tracesBody(), { byteLength: TELEMETRY_MAX_BODY_BYTES + 1 }))).rejects.toBeInstanceOf(
      PayloadTooLargeException,
    );
  });
});

/**
 * TASK-1071 OD-2c — the OTLP log transport ships to the GATEWAY ingest.
 *
 * Gateway mode = the transport is handed a `send(body)` that the provider binds to
 * `AgenticClient.sendTelemetry('logs', body)` (same credentials as every other call). In that
 * mode it is a first-party, authenticated path, so the non-production gate that guards an
 * arbitrary collector URL does not apply. Non-error logs are head-sampled (`sampleRatio`);
 * errors always ship. Attributes follow the frozen allow-list: no user / patient / consultation
 * ids, no id-bearing URL paths.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { OTelTransport } from '../transports/otel.transport';
import { createSDKLogger } from '../SDKLogger';
import type { LogEntry } from '../types';

const CONSULTATION_ID = '0190f3a1-7b2c-7d4e-8f00-123456789abc';

const entry = (overrides: Partial<LogEntry> = {}): LogEntry => ({
  timestamp: Date.now(),
  timestampIso: new Date().toISOString(),
  level: 'info',
  severityNumber: 9,
  message: 'hello',
  ...overrides,
});

const mockFetch = vi.fn();
globalThis.fetch = mockFetch as unknown as typeof fetch;

let originalEnv: string | undefined;
let random: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  originalEnv = process.env.NODE_ENV;
  mockFetch.mockReset();
  random = vi.spyOn(Math, 'random');
});

afterEach(() => {
  process.env.NODE_ENV = originalEnv;
  random.mockRestore();
});

function parsed(send: ReturnType<typeof vi.fn>) {
  return JSON.parse(send.mock.calls[0][0] as string) as {
    resourceLogs: Array<{
      resource: { attributes: Array<{ key: string; value: Record<string, unknown> }> };
      scopeLogs: Array<{
        scope: { name: string };
        logRecords: Array<{
          severityText: string;
          body: { stringValue: string };
          attributes: Array<{ key: string; value: Record<string, unknown> }>;
        }>;
      }>;
    }>;
  };
}

describe('OTelTransport — gateway mode', () => {
  it('ships OTLP JSON through send(), never through fetch', async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    const t = new OTelTransport({ enabled: true, send, sampleRatio: 1 });
    await t.initialize();
    t.log(entry({ level: 'warn', message: 'careful' }));
    await t.flush();
    await t.shutdown();

    expect(mockFetch).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(1);
    const body = parsed(send);
    expect(body.resourceLogs[0].scopeLogs[0].scope.name).toBe('@arcaai/vox');
    expect(body.resourceLogs[0].scopeLogs[0].logRecords[0]).toMatchObject({ severityText: 'WARN', body: { stringValue: 'careful' } });
  });

  it('activates in production (first-party, authenticated ingest)', async () => {
    process.env.NODE_ENV = 'production';
    const send = vi.fn().mockResolvedValue(undefined);
    expect(OTelTransport.isAllowedToActivate({ enabled: true, send })).toBe(true);
    // ...while an arbitrary collector URL is still refused in production.
    expect(OTelTransport.isAllowedToActivate({ enabled: true, endpoint: 'http://collector:4318' })).toBe(false);
    // ...and gateway mode still needs the explicit opt-in.
    expect(OTelTransport.isAllowedToActivate({ enabled: false, send })).toBe(false);
  });

  it('samples non-error logs by sampleRatio and always ships errors', async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    const t = new OTelTransport({ enabled: true, send, sampleRatio: 0.1 });
    await t.initialize();
    random.mockReturnValue(0.5); // above 0.1 → non-errors dropped
    t.log(entry({ level: 'info', message: 'dropped-info' }));
    t.log(entry({ level: 'warn', message: 'dropped-warn' }));
    t.log(entry({ level: 'error', message: 'kept-error' }));
    t.log(entry({ level: 'fatal', message: 'kept-fatal' }));
    random.mockReturnValue(0.05); // below 0.1 → kept
    t.log(entry({ level: 'info', message: 'kept-info' }));
    await t.flush();
    await t.shutdown();

    const messages = parsed(send).resourceLogs[0].scopeLogs[0].logRecords.map((r) => r.body.stringValue);
    expect(messages).toEqual(['kept-error', 'kept-fatal', 'kept-info']);
  });

  it('errors ship even when sampleRatio is 0', async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    const t = new OTelTransport({ enabled: true, send, sampleRatio: 0 });
    await t.initialize();
    random.mockReturnValue(0);
    t.log(entry({ level: 'info' }));
    t.log(entry({ level: 'error', message: 'e' }));
    await t.flush();
    await t.shutdown();
    expect(parsed(send).resourceLogs[0].scopeLogs[0].logRecords.map((r) => r.body.stringValue)).toEqual(['e']);
  });

  it('emits allow-listed attributes only — no ids, templated URLs and bodies', async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    const t = new OTelTransport({ enabled: true, send, sampleRatio: 1 });
    await t.initialize();
    t.log(
      entry({
        level: 'error',
        message: `HTTP GET /consultations/${CONSULTATION_ID}/summary 500`,
        user: { userId: 'u-1', tenantId: 't-1', doctorId: 'd-1', patientId: 'p-1' },
        sdk: { consultationId: CONSULTATION_ID, modelId: 'm' },
        correlation: { requestId: 'req-1', sessionId: 's-1', correlationId: 'c-1' },
        operation: { operation: 'httpRequest', component: 'AgenticClient' },
        http: { method: 'GET', url: `/consultations/${CONSULTATION_ID}/summary?x=1`, statusCode: 500 },
        error: { code: 'SERVER_ERROR', name: 'AgenticError' },
        attributes: { errorData: { patient: 'Jane Roe' }, fullUrl: `http://gw/consultations/${CONSULTATION_ID}` },
      }),
    );
    await t.flush();
    await t.shutdown();

    const raw = send.mock.calls[0][0] as string;
    expect(raw).not.toContain(CONSULTATION_ID);
    expect(raw).not.toContain('p-1');
    expect(raw).not.toContain('u-1');
    expect(raw).not.toContain('d-1');
    expect(raw).not.toContain('Jane Roe');

    const record = parsed(send).resourceLogs[0].scopeLogs[0].logRecords[0];
    const attrs = Object.fromEntries(record.attributes.map((a) => [a.key, Object.values(a.value)[0]]));
    expect(attrs).toEqual({
      'hope.operation': 'httpRequest',
      'hope.request_id': 'req-1',
      'hope.error.code': 'SERVER_ERROR',
      'http.request.method': 'GET',
      'http.response.status_code': '500',
      'url.template': '/consultations/:id/summary',
      'error.type': '500',
      'exception.type': 'AgenticError',
    });
    expect(record.body.stringValue).toBe('HTTP GET /consultations/:id/summary 500');

    const resource = Object.fromEntries(parsed(send).resourceLogs[0].resource.attributes.map((a) => [a.key, Object.values(a.value)[0]]));
    expect(resource['hope.sdk.name']).toBe('@arcaai/vox');
    expect(typeof resource['hope.sdk.version']).toBe('string');
  });

  it('keeps its buffer when send() rejects', async () => {
    const send = vi.fn().mockRejectedValueOnce(new Error('413')).mockResolvedValue(undefined);
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const t = new OTelTransport({ enabled: true, send, sampleRatio: 1 });
    await t.initialize();
    t.log(entry({ level: 'error', message: 'retry-me' }));
    await t.flush();
    await t.flush();
    await t.shutdown();
    err.mockRestore();
    expect(send).toHaveBeenCalledTimes(2);
    expect(String(send.mock.calls[1][0])).toContain('retry-me');
  });

  it('SDKLogger builds the transport in gateway mode without an endpoint', () => {
    const logger = createSDKLogger({ console: { enabled: false }, otel: { enabled: true, send: vi.fn() } });
    expect(logger.getTransportNames()).toContain('otel');
  });
});

/**
 * BUG-066 OD-2 (owner decision 2026-10-31) — the stream-session CREATE response carries the
 * reconnect policy resolved for the request tenant (tenant → SYSTEM), as an ADDITIVE optional
 * field. The client sizes its reconnect attempts to it instead of to literals it shipped with,
 * and the grace window it reports is the one the WS gateway holds a dropped session for.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  STT_CLIENT_ACK_STALL_TIMEOUT_MS_KEY,
  STT_CLIENT_CONNECT_TIMEOUT_MS_KEY,
  STT_CLIENT_IDLE_PING_INTERVAL_MS_KEY,
  STT_CLIENT_RECONNECT_BASE_DELAY_MS_KEY,
  STT_CLIENT_RECONNECT_MAX_ATTEMPTS_KEY,
  STT_CLIENT_RECONNECT_MAX_DELAY_MS_KEY,
  STT_RESUME_GRACE_MS_KEY,
  TenantSettingsService,
} from '@arcaai/applications';
import { StreamReconnectPolicyResponse, StreamSessionResponse } from '../dto';
import { TranscriptionJobController } from '../transcription-job.controller';

const spec = {
  schemaVersion: 1,
  runtimeKey: 'agent-v-1',
  agent: { slug: 'asr-1', versionId: 'agent-v-1', versionNumber: 1, tenantId: '0'.repeat(36), source: 'tenant' },
  models: {
    asr: { role: 'asr', slug: 'whisper', taskType: 'AUTOMATIC_SPEECH_RECOGNITION', format: 'API', sourceUri: 'x', tenantId: '0'.repeat(36) },
  },
  audioFrontEnd: {},
  decoding: {},
  postProcessing: {},
  streaming: {},
  instruction: { initialPrompt: null, hotwords: [] },
  fallback: { kind: 'none', autoSwitch: true, switchAfterConsecutiveFailures: 2, chain: [], spec: null },
};

function build(rows?: { system?: Record<string, unknown>; tenants?: Record<string, Record<string, unknown>> }) {
  // A REAL TenantSettingsService over a fake settings cache, so the scope gate (tenant lane only for
  // `maxScope: 'tenant'` keys) is the production one.
  const appSettings = rows
    ? {
        getValueFromCache: vi.fn((key: string) => rows.system?.[key] ?? null),
        getTenantValueFromCache: vi.fn((tenantId: string, key: string) => rows.tenants?.[tenantId]?.[key] ?? null),
      }
    : undefined;
  const tenantSettings = appSettings ? new TenantSettingsService(appSettings as never) : undefined;
  const controller = new TranscriptionJobController(
    { createStreamingJob: vi.fn() } as never,
    {} as never,
    { createSession: vi.fn().mockResolvedValue({ sessionId: 'sess-1', status: 'active', maxConcurrent: 10, currentActive: 1 }) } as never,
    { get: vi.fn((key: string) => (key === 'tenantId' ? 'tenant-1' : { id: 'user-1', tenantId: 'tenant-1' })) } as never,
    { resolveDescriptor: vi.fn().mockResolvedValue(null) } as never,
    { getBucketBySlug: vi.fn(), getBucketByPurpose: vi.fn() } as never,
    { issueTicket: vi.fn().mockResolvedValue({ ticket: 't', expiresAt: 1 }) } as never,
    { bind: vi.fn(), bindSessionMeta: vi.fn(), clear: vi.fn() } as never,
    { assertConcurrencyQuota: vi.fn() } as never,
    undefined,
    { resolve: vi.fn().mockResolvedValue({ spec }) } as never,
    undefined,
    undefined,
    undefined,
    tenantSettings as never,
  );
  return { controller, appSettings };
}

beforeEach(() => vi.clearAllMocks());

describe('BUG-066 OD-2 — reconnectPolicy on the stream-session create response', () => {
  it('serves the SYSTEM defaults to a tenant with no opinion', async () => {
    const { controller, appSettings } = build({});
    const out = await controller.createStreamSession({} as never);
    // TASK-1184 W8 E1 (OD-W7-34) — the ack-stall timeout is served beside the reconnect fields;
    // W8 E2 (OD-W7-37) — and the connect/handshake timeout beside it; OD-W7-60 — and the idle ping interval.
    expect(out.reconnectPolicy).toEqual({
      maxAttempts: 5,
      baseDelayMs: 1_000,
      maxDelayMs: 15_000,
      resumeGraceMs: 60_000,
      ackStallTimeoutMs: 10_000,
      connectTimeoutMs: 10_000,
      idlePingIntervalMs: 15_000,
    });
    expect(appSettings!.getTenantValueFromCache).toHaveBeenCalledWith('tenant-1', STT_CLIENT_RECONNECT_MAX_ATTEMPTS_KEY);
  });

  it("serves the REQUEST tenant's own values", async () => {
    const { controller } = build({
      system: { [STT_RESUME_GRACE_MS_KEY]: 20_000 },
      tenants: {
        'tenant-1': {
          [STT_CLIENT_RECONNECT_MAX_ATTEMPTS_KEY]: 9,
          [STT_CLIENT_RECONNECT_BASE_DELAY_MS_KEY]: 500,
          [STT_CLIENT_RECONNECT_MAX_DELAY_MS_KEY]: 8_000,
          [STT_CLIENT_ACK_STALL_TIMEOUT_MS_KEY]: 4_000,
          [STT_CLIENT_CONNECT_TIMEOUT_MS_KEY]: 2_500,
          [STT_CLIENT_IDLE_PING_INTERVAL_MS_KEY]: 7_000,
          // Platform-only: a tenant row for the window is never served.
          [STT_RESUME_GRACE_MS_KEY]: 600_000,
        },
      },
    });
    const out = await controller.createStreamSession({} as never);
    expect(out.reconnectPolicy).toEqual({
      maxAttempts: 9,
      baseDelayMs: 500,
      maxDelayMs: 8_000,
      resumeGraceMs: 20_000,
      ackStallTimeoutMs: 4_000,
      connectTimeoutMs: 2_500,
      idlePingIntervalMs: 7_000,
    });
  });

  it('a stored tenant value outside the bounds is served CLAMPED', async () => {
    const { controller } = build({
      tenants: {
        'tenant-1': {
          [STT_CLIENT_RECONNECT_MAX_ATTEMPTS_KEY]: 1_000,
          [STT_CLIENT_RECONNECT_MAX_DELAY_MS_KEY]: 10 ** 10,
          [STT_CLIENT_ACK_STALL_TIMEOUT_MS_KEY]: 10 ** 10,
          [STT_CLIENT_CONNECT_TIMEOUT_MS_KEY]: 10 ** 10,
          [STT_CLIENT_IDLE_PING_INTERVAL_MS_KEY]: 10 ** 10,
        },
      },
    });
    const out = await controller.createStreamSession({} as never);
    expect(out.reconnectPolicy).toMatchObject({
      maxAttempts: 10,
      maxDelayMs: 30_000,
      ackStallTimeoutMs: 60_000,
      connectTimeoutMs: 30_000,
      idlePingIntervalMs: 60_000,
    });
  });

  it('a gateway without the settings service omits the field (additive, never a fabricated policy)', async () => {
    const { controller } = build();
    const out = await controller.createStreamSession({} as never);
    expect(out).not.toHaveProperty('reconnectPolicy');
  });
});

describe('BUG-066 OD-2 — the documented response shape', () => {
  const props = (cls: object): Record<string, { type?: unknown; required?: boolean }> => {
    const names = (Reflect.getMetadata('swagger/apiModelPropertiesArray', (cls as { prototype: object }).prototype) ?? []) as string[];
    return Object.fromEntries(
      names.map((n) => [
        n.replace(/^:/, ''),
        Reflect.getMetadata('swagger/apiModelProperties', (cls as { prototype: object }).prototype, n.replace(/^:/, '')),
      ]),
    );
  };

  it('StreamSessionResponse documents reconnectPolicy as OPTIONAL', () => {
    const field = props(StreamSessionResponse).reconnectPolicy;
    expect(field).toBeDefined();
    expect(field.required).toBe(false);
    expect(field.type).toBe(StreamReconnectPolicyResponse);
  });

  // TASK-1184 W8 E1 — `ackStallTimeoutMs` is additive (the gateway always serves it); W8 E2 (OD-W7-37)
  // adds `connectTimeoutMs` the same way, and OD-W7-60 `idlePingIntervalMs`, so the served field set is seven.
  it('StreamReconnectPolicyResponse documents the seven fields, all required', () => {
    const fields = props(StreamReconnectPolicyResponse);
    expect(Object.keys(fields).sort()).toEqual([
      'ackStallTimeoutMs',
      'baseDelayMs',
      'connectTimeoutMs',
      'idlePingIntervalMs',
      'maxAttempts',
      'maxDelayMs',
      'resumeGraceMs',
    ]);
    for (const field of Object.values(fields)) expect(field.required).not.toBe(false);
  });
});

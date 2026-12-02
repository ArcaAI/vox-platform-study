/**
 * TASK-1184 W4 (AC-5, OD-4/OD-19) — the stream-session create resolves the tenant's share of the
 * STT fleet (`stt.capacity.perTenantMaxStreams`, tenant → SYSTEM) and hands it to the session
 * service, which pushes it to `apps/stt`. Over capacity the typed 429 propagates untouched.
 */
import { HttpStatus } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { STT_CAPACITY_PER_TENANT_MAX_STREAMS_KEY, SttCapacityExceededException, TenantSettingsService } from '@arcaai/applications';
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

function build(
  rows: { system?: Record<string, unknown>; tenants?: Record<string, Record<string, unknown>> },
  createSession?: ReturnType<typeof vi.fn>,
) {
  const appSettings = {
    getValueFromCache: vi.fn((key: string) => rows.system?.[key] ?? null),
    getTenantValueFromCache: vi.fn((tenantId: string, key: string) => rows.tenants?.[tenantId]?.[key] ?? null),
  };
  const sessionService = {
    createSession: createSession ?? vi.fn().mockResolvedValue({ sessionId: 'sess-1', status: 'active', maxConcurrent: 10, currentActive: 1 }),
  };
  const controller = new TranscriptionJobController(
    { createStreamingJob: vi.fn() } as never,
    {} as never,
    sessionService as never,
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
    new TenantSettingsService(appSettings as never) as never,
  );
  return { controller, sessionService };
}

beforeEach(() => vi.clearAllMocks());

describe('TASK-1184 W4 — per-tenant STT cap on stream-session create', () => {
  const key = STT_CAPACITY_PER_TENANT_MAX_STREAMS_KEY;

  it("passes the tenant's own cap", async () => {
    const { controller, sessionService } = build({ system: { [key]: 10 }, tenants: { 'tenant-1': { [key]: 3 } } });
    await controller.createStreamSession({} as never);
    expect(sessionService.createSession.mock.calls[0][0]).toMatchObject({ tenantMaxStreams: 3 });
  });

  it('a tenant with no opinion gets the platform cap', async () => {
    const { controller, sessionService } = build({ system: { [key]: 10 } });
    await controller.createStreamSession({} as never);
    expect(sessionService.createSession.mock.calls[0][0]).toMatchObject({ tenantMaxStreams: 10 });
  });

  it('no cap anywhere sends none', async () => {
    const { controller, sessionService } = build({});
    await controller.createStreamSession({} as never);
    expect(sessionService.createSession.mock.calls[0][0].tenantMaxStreams ?? null).toBeNull();
  });

  it('the typed over-capacity 429 reaches the caller unchanged', async () => {
    const refused = new SttCapacityExceededException({ scope: 'tenant', used: 3, limit: 3, retryAfterSeconds: 10 });
    const { controller } = build({}, vi.fn().mockRejectedValue(refused));

    const error = await controller.createStreamSession({} as never).then(
      () => undefined,
      (e) => e,
    );

    expect(error).toBe(refused);
    expect(error.getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
  });
});

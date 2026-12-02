/**
 * TASK-1079 r17 lane L (D10) — the stop-time tail NER budget is a governed setting, not a constant.
 *
 * `STOP_NER_TIMEOUT_MS = 10_000` was a code literal. It is now `consultation.realtime.stopNerTimeoutMs`
 * (`global-kv`, tenant → SYSTEM, `open-to-default`, default 10 000 ms), read by `extractStopTailEntities`.
 */
import { describe, expect, it, vi } from 'vitest';
import { LiveDocumentationService } from '../live-documentation.service';
import { CONSULTATION_REALTIME_GRAPH_EXECUTOR_KEY } from '../../consultation-gates.constants';
import { DEFAULT_LIVE_TOOL_PLAN, type FrozenLiveAgentSnapshot } from '../live-agent.port';
import {
  CONSULTATION_REALTIME_SETTINGS,
  CONSULTATION_REALTIME_STOP_NER_TIMEOUT_MS_DEFAULT,
  CONSULTATION_REALTIME_STOP_NER_TIMEOUT_MS_KEY,
} from '../../../settings-registry/descriptors/consultation-realtime.descriptors';
import { permissivePlatformTaskGate } from '../../../ai-model/__tests__/permissive-model-gate';

const CID = 'consultation-stop-ner-timeout';
const TENANT = 'tenant-stop-ner-timeout';

const snapshot = (): FrozenLiveAgentSnapshot => ({
  resolvedFrom: 'agent',
  agentId: 'agent-1',
  agentName: 'Agent',
  promptTemplateId: 'tmpl-1',
  promptVersionNumber: 1,
  stableUserPrefix: 'PREFIX.',
  systemPrompt: 'SYSTEM.',
  toolPlan: DEFAULT_LIVE_TOOL_PLAN,
  frozenAt: '2026-10-12T00:00:00.000Z',
});

function cacheMock() {
  return {
    get: vi.fn().mockResolvedValue(null),
    set: vi.fn().mockResolvedValue(undefined),
    setex: vi.fn().mockResolvedValue(undefined),
    publish: vi.fn().mockResolvedValue(undefined),
    del: vi.fn().mockResolvedValue(undefined),
    eval: vi.fn().mockResolvedValue(1),
    sadd: vi.fn().mockResolvedValue(1),
    srem: vi.fn().mockResolvedValue(1),
    smembers: vi.fn().mockResolvedValue([]),
    expire: vi.fn().mockResolvedValue(true),
  };
}

/** Every `/classify/tokens` call never answers and ignores abort, as a wedged NLP would. */
function buildService(resolveEffective: ReturnType<typeof vi.fn>) {
  const post = vi.fn(async (url: string) => {
    if (url.includes('/classify/tokens')) await new Promise<void>(() => undefined);
    return { data: {} };
  });
  return new LiveDocumentationService(
    { axiosRef: { post }, post } as never,
    { get: vi.fn((k: string) => (k === 'LIVE_DOC_MIN_INTERVAL_MS' ? '0' : undefined)) } as never,
    cacheMock() as never,
    { subscribeToChannel: vi.fn(), unsubscribeFromChannel: vi.fn() } as never,
    undefined,
    undefined,
    { resolveTextSelection: vi.fn().mockResolvedValue({ provider: 'vllm', model: 'gemma' }) } as never,
    { encrypt: vi.fn(), decrypt: vi.fn(), getSecretOptional: vi.fn().mockResolvedValue('svc-token') } as never,
    undefined,
    { resolveEffective } as never,
    { openPlatformTaskGate: permissivePlatformTaskGate(), resolveDefault: vi.fn().mockResolvedValue({ model: { sourceUri: 'blaze999/Medical-NER' } }) } as never,
    { run: vi.fn((cb: () => unknown) => cb()), set: vi.fn(), get: vi.fn() } as never,
    { resolveForSession: vi.fn().mockResolvedValue(snapshot()) } as never,
    undefined,
    undefined,
    { findById: vi.fn(async () => ({ id: CID, tenantId: TENANT, metadata: null, departmentId: null, parentConsultationId: null })) } as never,
  );
}

const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
const segment = (text: string, i: number) =>
  ({ text, isFinal: true, segmentId: `s${i}`, startTime: i * 3, endTime: i * 3 + 2.5, utteranceIndex: i }) as never;

describe('consultation.realtime.stopNerTimeoutMs descriptor', () => {
  const descriptor = CONSULTATION_REALTIME_SETTINGS.find((d) => d.key === CONSULTATION_REALTIME_STOP_NER_TIMEOUT_MS_KEY);

  it('is a tenant → SYSTEM open-to-default global-kv knob defaulting to 10 s', () => {
    expect(CONSULTATION_REALTIME_STOP_NER_TIMEOUT_MS_KEY).toBe('consultation.realtime.stopNerTimeoutMs');
    expect(CONSULTATION_REALTIME_STOP_NER_TIMEOUT_MS_DEFAULT).toBe(10_000);
    expect(descriptor).toMatchObject({
      tier: 'global-kv',
      dataType: 'number',
      maxScope: 'tenant',
      globalOnly: false,
      failMode: 'open-to-default',
      default: 10_000,
    });
  });

  it('accepts whole milliseconds inside its bounds and refuses the rest', () => {
    const validate = descriptor!.validate!;
    expect(validate(1_000)).toBeUndefined();
    expect(validate(10_000)).toBeUndefined();
    expect(validate(20_000)).toBeUndefined();
    expect(validate(999)).toEqual(expect.any(String));
    expect(validate(20_001)).toEqual(expect.any(String));
    expect(validate(2_500.5)).toEqual(expect.any(String));
    expect(validate('10000')).toEqual(expect.any(String));
  });
});

describe('stop() tail NER budget comes from the setting', () => {
  async function stopWith(resolveEffective: ReturnType<typeof vi.fn>): Promise<number> {
    const service = buildService(resolveEffective);
    service.start({ consultationId: CID, tenantId: TENANT });
    await tick();
    service.ingestSegment(CID, segment('she started metformin last week', 0));
    const startedAt = Date.now();
    await service.stop(CID, { persistSnapshot: false });
    return Date.now() - startedAt;
  }

  it('a resolved 1 s budget abandons a wedged NER call after ~1 s (not the 10 s default), resolved for the session tenant', async () => {
    const resolveEffective = vi.fn(async (key: string) => {
      if (key === CONSULTATION_REALTIME_GRAPH_EXECUTOR_KEY) return { value: true, sourceScope: 'tenant' };
      if (key === CONSULTATION_REALTIME_STOP_NER_TIMEOUT_MS_KEY) return { value: 1_000, sourceScope: 'tenant' };
      return { value: undefined, sourceScope: 'code-default' };
    });
    const elapsed = await stopWith(resolveEffective);
    expect(elapsed).toBeGreaterThanOrEqual(900);
    expect(elapsed).toBeLessThan(5_000);
    expect(resolveEffective).toHaveBeenCalledWith(CONSULTATION_REALTIME_STOP_NER_TIMEOUT_MS_KEY, { tenantId: TENANT });
  }, 15_000);

  it('a failing settings read falls back to the field default and never fails the stop', async () => {
    const resolveEffective = vi.fn(async (key: string) => {
      if (key === CONSULTATION_REALTIME_STOP_NER_TIMEOUT_MS_KEY) throw new Error('settings down');
      if (key === CONSULTATION_REALTIME_GRAPH_EXECUTOR_KEY) return { value: true, sourceScope: 'tenant' };
      return { value: undefined, sourceScope: 'code-default' };
    });
    const service = buildService(resolveEffective);
    (service as unknown as { STOP_NER_TIMEOUT_MS: number }).STOP_NER_TIMEOUT_MS = 40;
    service.start({ consultationId: CID, tenantId: TENANT });
    await tick();
    service.ingestSegment(CID, segment('she started metformin last week', 0));
    await expect(service.stop(CID, { persistSnapshot: false })).resolves.toBeNull();
  }, 15_000);
});

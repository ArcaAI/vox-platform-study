/**
 * TASK-1188 C-5 (P2-OD-4) — the engine half of the model gate: `ENGINE_NOT_REGISTERED` and
 * `ENGINE_UNHEALTHY`, read in a fixed number of batched queries, plus the `platform-task` mode that
 * checks ONLY engine registration and health.
 *
 * Boundaries mocked: the connection and engine repositories (I/O). The decision is pure.
 */
import { describe, it, expect, vi } from 'vitest';
import {
  EngineServingReader,
  ModelUnavailableException,
  TenantModelGate,
  emptyTenantAvailability,
  type GateModel,
  type TenantAvailabilityContext,
} from '../model-availability';
import { InferenceEngineRegistryService } from '../../inference-engine/inference-engine-registry.service';

const SYSTEM = '00000000-0000-0000-0000-000000000000';
const TENANT = 'tenant-a';

interface Conn {
  id: string;
  tenantId: string;
  service: string;
  provider: string;
  defaultForProvider?: string | null;
}
interface Engine {
  connectionId: string;
  status: string;
}

const CONNECTIONS: Conn[] = [
  { id: 'c-lms', tenantId: SYSTEM, service: 'llm', provider: 'lm-studio', defaultForProvider: 'lm-studio' },
  { id: 'c-ollama', tenantId: SYSTEM, service: 'llm', provider: 'ollama', defaultForProvider: 'ollama' },
  { id: 'c-vllm-asr', tenantId: SYSTEM, service: 'stt', provider: 'vllm', defaultForProvider: 'vllm' },
  { id: 'c-retired', tenantId: SYSTEM, service: 'llm', provider: 'openai-compatible', defaultForProvider: null },
  { id: 'c-degraded', tenantId: SYSTEM, service: 'llm', provider: 'openai-compatible', defaultForProvider: null },
  { id: 'c-healthy', tenantId: SYSTEM, service: 'tts', provider: 'kokoro', defaultForProvider: 'kokoro' },
  { id: 'c-azure', tenantId: SYSTEM, service: 'llm', provider: 'azure', defaultForProvider: 'azure' },
];
const TENANT_BYO: Conn = { id: 'c-byo', tenantId: TENANT, service: 'llm', provider: 'openai-compatible', defaultForProvider: 'openai-compatible' };
const ENGINES: Engine[] = [
  { connectionId: 'c-lms', status: 'REGISTERED' },
  { connectionId: 'c-vllm-asr', status: 'DEGRADED' },
  { connectionId: 'c-retired', status: 'RETIRED' },
  { connectionId: 'c-degraded', status: 'DEGRADED' },
  { connectionId: 'c-healthy', status: 'HEALTHY' },
];

const matches = (row: Conn, filters: Record<string, unknown>): boolean =>
  Object.entries(filters).every(([key, want]) => {
    const value = (row as unknown as Record<string, unknown>)[key];
    if (want && typeof want === 'object' && 'in' in (want as object)) return ((want as { in: unknown[] }).in ?? []).includes(value);
    return value === want;
  });

function repos(connections: Conn[] = [...CONNECTIONS, TENANT_BYO], engines: Engine[] = ENGINES) {
  const connectionRepo = {
    findAll: vi.fn(async ({ filters }: { filters: Record<string, unknown> }) => connections.filter((row) => matches(row, filters))),
  };
  const engineRepo = { findByConnectionIds: vi.fn(async (ids: string[]) => engines.filter((e) => ids.includes(e.connectionId))) };
  return { connectionRepo, engineRepo };
}

function gateWith(context: TenantAvailabilityContext = emptyTenantAvailability(TENANT), r = repos()) {
  const reader = { builtInsBySlug: vi.fn(async () => new Map()) };
  const engines = new EngineServingReader({ connections: r.connectionRepo as never, engines: r.engineRepo as never });
  return { gate: new TenantModelGate(context, reader, engines), ...r };
}

const model = (over: Partial<GateModel> = {}): GateModel => ({
  id: 'm-1',
  slug: 'm-1',
  tenantId: SYSTEM,
  provider: 'openai-compatible',
  sourceConnectionId: null,
  limitedToPlans: [],
  ...over,
});

describe('TASK-1188 C-5 TenantModelGate — engine registration and health', () => {
  it('a model on a SYSTEM self-hosted connection no engine owns is ENGINE_NOT_REGISTERED', async () => {
    const { gate } = gateWith();
    expect(await gate.check(model({ provider: 'ollama', sourceConnectionId: 'c-ollama' }), 'llm')).toEqual({
      available: false,
      reason: 'ENGINE_NOT_REGISTERED',
    });
  });

  it('a model on a RETIRED engine is ENGINE_NOT_REGISTERED', async () => {
    const { gate } = gateWith();
    expect(await gate.check(model({ sourceConnectionId: 'c-retired' }), 'llm')).toEqual({ available: false, reason: 'ENGINE_NOT_REGISTERED' });
  });

  it('a model on a DEGRADED engine is ENGINE_UNHEALTHY', async () => {
    const { gate } = gateWith();
    expect(await gate.check(model({ sourceConnectionId: 'c-degraded' }), 'llm')).toEqual({ available: false, reason: 'ENGINE_UNHEALTHY' });
  });

  it('a model on a REGISTERED or HEALTHY engine is available', async () => {
    const { gate } = gateWith();
    expect(await gate.check(model({ provider: 'lm-studio', sourceConnectionId: 'c-lms' }), 'llm')).toEqual({ available: true });
    expect(await gate.check(model({ provider: 'kokoro', sourceConnectionId: 'c-healthy' }), 'tts')).toEqual({ available: true });
  });

  it('NOT_AN_ENGINE adds no refusal: a cloud vendor row, a tenant BYO endpoint, an unknown connection', async () => {
    const { gate } = gateWith();
    expect(await gate.check(model({ provider: 'azure', sourceConnectionId: 'c-azure' }), 'llm')).toEqual({ available: true });
    expect(await gate.check(model({ tenantId: TENANT, sourceConnectionId: 'c-byo' }), 'llm')).toEqual({ available: true });
    expect(await gate.check(model({ sourceConnectionId: 'c-nowhere' }), 'llm')).toEqual({ available: true });
  });

  it("a legacy model (no source connection) is judged on its provider's SYSTEM default row, as the credential resolver picks it", async () => {
    const { gate } = gateWith();
    // stt/vllm → the SYSTEM default `vllm` row, whose engine is DEGRADED.
    expect(await gate.check(model({ provider: 'vllm' }), 'stt')).toEqual({ available: false, reason: 'ENGINE_UNHEALTHY' });
    // llm/ollama → its SYSTEM default row, owned by no engine.
    expect(await gate.check(model({ provider: 'ollama' }), 'llm')).toEqual({ available: false, reason: 'ENGINE_NOT_REGISTERED' });
    // llm/lm-studio → REGISTERED.
    expect(await gate.check(model({ provider: 'lm-studio' }), 'llm')).toEqual({ available: true });
    // A provider with no SYSTEM row at all (the `built-in` sentinel) is not an engine.
    expect(await gate.check(model({ provider: 'built-in' }), 'stt')).toEqual({ available: true });
    // A slug-addressed provider is never a by-name fallback, so it names no engine either.
    expect(await gate.check(model({ provider: 'openai-compatible' }), 'llm')).toEqual({ available: true });
  });

  it('batched: prefetch reads connections and engines in a fixed number of queries, and check then reads nothing', async () => {
    const { gate, connectionRepo, engineRepo } = gateWith();
    const models = [
      model({ id: 'a', slug: 'a', sourceConnectionId: 'c-lms' }),
      model({ id: 'b', slug: 'b', sourceConnectionId: 'c-degraded' }),
      model({ id: 'c', slug: 'c', sourceConnectionId: 'c-retired' }),
      model({ id: 'd', slug: 'd', provider: 'ollama' }),
      model({ id: 'e', slug: 'e', provider: 'lm-studio' }),
    ];
    await gate.prefetch(models, 'llm');
    const reads = connectionRepo.findAll.mock.calls.length + engineRepo.findByConnectionIds.mock.calls.length;
    expect(connectionRepo.findAll.mock.calls.length).toBeLessThanOrEqual(2);
    expect(engineRepo.findByConnectionIds).toHaveBeenCalledTimes(1);
    for (const m of models) await gate.check(m, 'llm');
    expect(connectionRepo.findAll.mock.calls.length + engineRepo.findByConnectionIds.mock.calls.length).toBe(reads);
  });

  it('the existing reasons are named first: an opted-out model on an unregistered engine reports MODEL_OPTED_OUT', async () => {
    const context: TenantAvailabilityContext = {
      ...emptyTenantAvailability(TENANT),
      tenantPlan: 'PRO',
      optOuts: { modelIds: new Set(['m-1']), connectionIds: new Set(), providerKeys: new Set() },
    };
    const { gate } = gateWith(context);
    expect(await gate.check(model({ sourceConnectionId: 'c-ollama' }), 'llm')).toEqual({ available: false, reason: 'MODEL_OPTED_OUT' });
  });

  it('with no engine reader wired (a unit fixture) the gate adds no engine refusal', async () => {
    const gate = new TenantModelGate(emptyTenantAvailability(TENANT), { builtInsBySlug: vi.fn(async () => new Map()) });
    expect(await gate.check(model({ sourceConnectionId: 'c-ollama' }), 'llm')).toEqual({ available: true });
  });
});

describe('TASK-1188 C-5 platform-task mode', () => {
  it('checks ONLY engine registration and health: plan, opt-outs and suspension are not read', async () => {
    const r = repos();
    const engines = new EngineServingReader({ connections: r.connectionRepo as never, engines: r.engineRepo as never });
    const gate = TenantModelGate.forPlatformTask(engines);
    expect(gate.mode).toBe('platform-task');
    // Plan-limited built-in: admitted (no plan binds a platform task).
    expect(await gate.check(model({ provider: 'lm-studio', sourceConnectionId: 'c-lms', limitedToPlans: ['ENTERPRISE'] }), 'llm')).toEqual({
      available: true,
    });
    expect(await gate.check(model({ sourceConnectionId: 'c-degraded' }), 'llm')).toEqual({ available: false, reason: 'ENGINE_UNHEALTHY' });
    expect(await gate.check(model({ provider: 'ollama' }), 'llm')).toEqual({ available: false, reason: 'ENGINE_NOT_REGISTERED' });
  });

  it('runs its reads in the scope it is given (a SYSTEM-pinned CLS scope in production)', async () => {
    const r = repos();
    const scope = vi.fn(async <T>(fn: () => Promise<T>) => fn());
    const engines = new EngineServingReader({ connections: r.connectionRepo as never, engines: r.engineRepo as never, runInScope: scope });
    await TenantModelGate.forPlatformTask(engines).check(model({ sourceConnectionId: 'c-lms' }), 'llm');
    expect(scope).toHaveBeenCalled();
  });
});

describe('TASK-1188 C-5 parity with the registry read contract', () => {
  it('EngineServingReader answers exactly what IInferenceEngineRegistry.servingStateFor answers, per connection', async () => {
    const all = [...CONNECTIONS, TENANT_BYO];
    const registry = new InferenceEngineRegistryService(
      { findByConnectionId: async (id: string) => ENGINES.find((e) => e.connectionId === id) ?? null } as never,
      { findLiveById: async (id: string) => all.find((c) => c.id === id) ?? null } as never,
      {} as never,
      { baseClient: {} } as never,
      { emit: vi.fn() } as never,
      { get: vi.fn() } as never,
    );
    const r = repos();
    const reader = new EngineServingReader({ connections: r.connectionRepo as never, engines: r.engineRepo as never });
    const ids = [...all.map((c) => c.id), 'c-nowhere'];
    const states = await reader.load({ connectionIds: ids, providerKeys: [] });
    for (const id of ids) {
      expect({ id, state: states.byConnectionId.get(id) ?? 'NOT_AN_ENGINE' }).toEqual({ id, state: await registry.servingStateFor(id) });
    }
  });
});

describe('TASK-1188 C-5 ModelUnavailableException', () => {
  it('maps the engine reasons to their own stable codes (409)', () => {
    for (const reason of ['ENGINE_NOT_REGISTERED', 'ENGINE_UNHEALTHY'] as const) {
      const error = new ModelUnavailableException(reason, 'lms-gemma', TENANT);
      expect(error.getStatus()).toBe(409);
      expect(error.getResponse()).toMatchObject({ code: reason, reason });
      expect(error.reason).toBe(reason);
    }
  });
});

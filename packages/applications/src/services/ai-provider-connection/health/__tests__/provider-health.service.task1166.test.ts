/**
 * TASK-1166 AC-D7 — the scheduled health sweep. Every enabled, non-deleted connection with a base
 * URL is probed (SYSTEM and tenant rows alike), the attempt error rate comes from ONE grouped
 * query, thresholds come from the settings registry, and the result is written back through the
 * repository as a tracked change that does not touch the admin `_version`.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AiProviderConnectionEntityMapper, AiProviderConnectionFactory, ResourceStatusType, SYSTEM_TENANT_ID } from '@arcaai/domains';
import type { AiProviderConnectionEntity } from '@arcaai/domains';
import { ProviderConnectionProbe } from '../../provider-connection-probe';
import { pinnedRequest } from '../../../../common/egress/pinned-request';
import { ProviderHealthService, type ProviderHealthSweepResult } from '../provider-health.service';
import { INFERENCE_HEALTH_DEFAULTS, INFERENCE_HEALTH_KEYS, PROVIDER_HEALTH_LOCK_KEY } from '../provider-health.constants';

const dns = vi.hoisted(() => ({ answers: {} as Record<string, string[]> }));

vi.mock('node:dns/promises', () => ({
  lookup: vi.fn(async (hostname: string) => {
    const answers = dns.answers[hostname];
    if (!answers) throw new Error('ENOTFOUND');
    return answers.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
  }),
}));
vi.mock('../../../../common/egress/pinned-request', () => ({ pinnedRequest: vi.fn() }));

const NOW = new Date('2026-11-08T12:00:00.000Z');
const TENANT = 'tenant-abc';

function row(overrides: Partial<Parameters<typeof AiProviderConnectionFactory.CreateAiProviderConnection>[0]> = {}): AiProviderConnectionEntity {
  return AiProviderConnectionFactory.CreateAiProviderConnection({
    tenantId: SYSTEM_TENANT_ID,
    service: 'llm',
    provider: 'ollama',
    slug: 'ollama',
    baseUrl: 'http://hope-ollama:11434/v1',
    enabled: true,
    ...overrides,
  });
}

const toModel = (entity: AiProviderConnectionEntity) => AiProviderConnectionEntityMapper.getInstance().toPersistence(entity);

interface Harness {
  service: ProviderHealthService;
  settings: Record<string, unknown>;
  findMany: ReturnType<typeof vi.fn>;
  groupBy: ReturnType<typeof vi.fn>;
  update: ReturnType<typeof vi.fn>;
  probeTest: ReturnType<typeof vi.fn>;
  findByTenantServiceSlug: ReturnType<typeof vi.fn>;
  baseClient: unknown;
  written: Array<{ id: string; changes: Record<string, unknown>; tx: unknown }>;
}

function harness(
  rows: AiProviderConnectionEntity[],
  opts: {
    settings?: Record<string, unknown>;
    groups?: any[];
    probe?: (entity: AiProviderConnectionEntity) => unknown;
    realProbe?: ProviderConnectionProbe;
  } = {},
): Harness {
  const settings = { ...(opts.settings ?? {}) };
  const findMany = vi.fn(async () => rows.map(toModel));
  const groupBy = vi.fn(async () => opts.groups ?? []);
  const baseClient = { aiProviderConnection: { findMany }, aiInferenceAttempt: { groupBy } };
  const written: Harness['written'] = [];
  const update = vi.fn(async (id: string, health: Record<string, unknown>, tx: unknown) => {
    written.push({ id, changes: { ...health }, tx });
    return 1;
  });
  const findByTenantServiceSlug = vi.fn(
    async (service: string, slug: string, tenantId: string) =>
      rows.find((r) => r.service === service && r.slug === slug && r.tenantId === tenantId) ?? null,
  );
  const probeTest = vi.fn(async (_service: string, slug: string, tenantId: string) => {
    const entity = rows.find((r) => r.slug === slug && r.tenantId === tenantId)!;
    const outcome = opts.probe ? opts.probe(entity) : { ok: true, message: 'Connected', probe: 'reachability' };
    if (outcome instanceof Error) throw outcome;
    return outcome;
  });
  const service = new ProviderHealthService(
    { getValueWithDefault: (key: string, fallback: unknown) => (key in settings ? settings[key] : fallback) } as any,
    { baseClient } as any,
    { writeHealth: update, findByTenantServiceSlug } as any,
    (opts.realProbe ?? { test: probeTest }) as any,
    opts.redis as any,
  );
  return { service, settings, findMany, groupBy, update, probeTest, findByTenantServiceSlug, baseClient, written };
}

const group = (connectionId: string, status: string, count: number) => ({ connectionId, status, _count: { _all: count } });

beforeEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe('which rows are probed', () => {
  it('reads enabled, non-deleted rows that have a base URL, across every tenant, in one unscoped query', async () => {
    const h = harness([row()]);
    await h.service.runSweep(NOW);

    expect(h.findMany).toHaveBeenCalledTimes(1);
    const { where } = h.findMany.mock.calls[0]![0];
    expect(where).toMatchObject({ resourceStatus: ResourceStatusType.ENABLED, enabled: true, baseUrl: { not: null } });
    expect(where).not.toHaveProperty('tenantId');
  });

  it('probes SYSTEM and tenant rows through the existing probe, each as its own tenant, with no body override', async () => {
    const system = row();
    const tenant = row({ tenantId: TENANT, provider: 'openai-compatible', slug: 'my-vllm', baseUrl: 'https://api.tenant.example.com/v1' });
    const h = harness([system, tenant]);

    await h.service.runSweep(NOW);

    expect(h.probeTest).toHaveBeenCalledWith('llm', 'ollama', SYSTEM_TENANT_ID, {});
    expect(h.probeTest).toHaveBeenCalledWith('llm', 'my-vllm', TENANT, {});
    expect(h.probeTest).toHaveBeenCalledTimes(2);
  });

  it('skips a row whose base URL is blank', async () => {
    const h = harness([row({ baseUrl: '   ' })]);
    const result = (await h.service.runSweep(NOW)) as ProviderHealthSweepResult;
    expect(h.probeTest).not.toHaveBeenCalled();
    expect(result.probed).toBe(0);
  });

  it('does nothing, and runs no attempt query, when there is nothing to probe', async () => {
    const h = harness([]);
    await h.service.runSweep(NOW);
    expect(h.groupBy).not.toHaveBeenCalled();
    expect(h.update).not.toHaveBeenCalled();
  });
});

describe('the attempt error rate is ONE grouped query', () => {
  it('asks for every connection at once, however many rows there are', async () => {
    const rows = Array.from({ length: 7 }, (_, i) => row({ provider: 'ollama', slug: `engine-${i}` }));
    const h = harness(rows);

    await h.service.runSweep(NOW);

    expect(h.groupBy).toHaveBeenCalledTimes(1);
    const args = h.groupBy.mock.calls[0]![0];
    expect(args.by).toEqual(['connectionId', 'status']);
    expect(args._count).toEqual({ _all: true });
    expect([...args.where.connectionId.in].sort()).toEqual(rows.map((r) => r.id).sort());
  });

  it('measures the window from settings, and counts only outcomes that say something about the provider', async () => {
    const h = harness([row()], { settings: { [INFERENCE_HEALTH_KEYS.windowMinutes]: 30 } });
    await h.service.runSweep(NOW);

    const { where } = h.groupBy.mock.calls[0]![0];
    expect(where.startedAt.gte).toEqual(new Date(NOW.getTime() - 30 * 60_000));
    expect(where.status.in).toEqual(['ok', 'error', 'timeout']);
  });

  it('falls back to the registry default window when no row says otherwise', async () => {
    const h = harness([row()]);
    await h.service.runSweep(NOW);
    const { where } = h.groupBy.mock.calls[0]![0];
    expect(where.startedAt.gte).toEqual(new Date(NOW.getTime() - INFERENCE_HEALTH_DEFAULTS.windowMinutes * 60_000));
  });
});

describe('the status written for each row', () => {
  it('HEALTHY when it answers and its attempts are fine; DEGRADED above the threshold; UNREACHABLE when the probe fails', async () => {
    const fine = row({ slug: 'fine' });
    const flaky = row({ slug: 'flaky' });
    const down = row({ slug: 'down' });
    const h = harness([fine, flaky, down], {
      groups: [
        group(fine.id, 'ok', 98),
        group(fine.id, 'error', 2),
        group(flaky.id, 'ok', 50),
        group(flaky.id, 'timeout', 25),
        group(down.id, 'ok', 100),
      ],
      probe: (entity) =>
        entity.slug === 'down'
          ? { ok: false, message: 'Endpoint responded 503', probe: 'reachability' }
          : { ok: true, message: 'Connected', probe: 'reachability' },
    });

    const result = (await h.service.runSweep(NOW)) as ProviderHealthSweepResult;

    const status = (id: string) => h.written.find((w) => w.id === id)!.changes.healthStatus;
    expect(status(fine.id)).toBe('HEALTHY');
    expect(status(flaky.id)).toBe('DEGRADED');
    expect(status(down.id)).toBe('UNREACHABLE');
    expect(result).toMatchObject({ probed: 3, healthy: 1, degraded: 1, unreachable: 1 });
    expect(h.written.find((w) => w.id === down.id)!.changes.healthDetail).toEqual({ errorClass: 'HttpServerError', httpStatus: 503 });
  });

  it('reads the degraded threshold from settings, not from code', async () => {
    const flaky = row();
    const groups = [group(flaky.id, 'ok', 60), group(flaky.id, 'error', 40)]; // 40%

    const strict = harness([flaky], { groups, settings: { [INFERENCE_HEALTH_KEYS.degradedErrorRate]: 0.3 } });
    await strict.service.runSweep(NOW);
    expect(strict.written[0]!.changes.healthStatus).toBe('DEGRADED');

    const lenient = harness([flaky], { groups, settings: { [INFERENCE_HEALTH_KEYS.degradedErrorRate]: 0.5 } });
    await lenient.service.runSweep(NOW);
    expect(lenient.written[0]!.changes.healthStatus).toBe('HEALTHY');
  });

  it('reads the minimum sample size from settings', async () => {
    const r = row();
    const groups = [group(r.id, 'error', 3)];
    const h = harness([r], { groups, settings: { [INFERENCE_HEALTH_KEYS.degradedMinAttempts]: 3 } });
    await h.service.runSweep(NOW);
    expect(h.written[0]!.changes.healthStatus).toBe('DEGRADED');
  });

  it('stamps healthCheckedAt with the sweep time', async () => {
    const h = harness([row()]);
    await h.service.runSweep(NOW);
    expect(h.written[0]!.changes.healthCheckedAt).toEqual(NOW);
  });

  it('a probe that throws is recorded as a status, never aborts the sweep', async () => {
    const bad = row({ slug: 'bad' });
    const good = row({ slug: 'good' });
    const h = harness([bad, good], {
      probe: (entity) => (entity.slug === 'bad' ? new Error('boom') : { ok: true, message: 'ok', probe: 'reachability' }),
    });

    const result = (await h.service.runSweep(NOW)) as ProviderHealthSweepResult;

    expect(h.written.find((w) => w.id === bad.id)!.changes.healthStatus).toBe('UNREACHABLE');
    expect(h.written.find((w) => w.id === good.id)!.changes.healthStatus).toBe('HEALTHY');
    expect(result.probed).toBe(2);
  });

  it('a failed write for one row is counted and does not stop the others', async () => {
    const a = row({ slug: 'a' });
    const b = row({ slug: 'b' });
    const h = harness([a, b]);
    h.update.mockRejectedValueOnce(new Error('db down'));

    const result = (await h.service.runSweep(NOW)) as ProviderHealthSweepResult;

    expect(result.writeFailures).toBe(1);
    expect(h.update).toHaveBeenCalledTimes(2);
  });
});

describe('how the result is written', () => {
  it('through the repository health write, on the unscoped client, as exactly the three health fields — no version bump, no updatedAt', async () => {
    const h = harness([row()]);
    await h.service.runSweep(NOW);

    expect(h.update).toHaveBeenCalledTimes(1);
    const write = h.written[0]!;
    expect(write.tx).toBe(h.baseClient);
    expect(Object.keys(write.changes).sort()).toEqual(['healthCheckedAt', 'healthDetail', 'healthStatus']);
    expect(write.changes).not.toHaveProperty('version');
    // Nothing an admin edits is in the change set.
    for (const forbidden of ['baseUrl', 'enabled', 'encryptedApiKey', 'slug', 'provider', 'service', 'tenantId', 'extraJson']) {
      expect(write.changes).not.toHaveProperty(forbidden);
    }
  });
});

describe('bounded concurrency and a per-probe timeout', () => {
  it('never has more probes in flight than the setting allows', async () => {
    const rows = Array.from({ length: 9 }, (_, i) => row({ slug: `e-${i}` }));
    let inFlight = 0;
    let peak = 0;
    const h = harness(rows, { settings: { [INFERENCE_HEALTH_KEYS.concurrency]: 3 } });
    h.probeTest.mockImplementation(async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
      return { ok: true, message: 'ok', probe: 'reachability' };
    });

    await h.service.runSweep(NOW);

    expect(peak).toBe(3);
    expect(h.probeTest).toHaveBeenCalledTimes(9);
  });

  it('gives up on a probe that outlives the timeout setting, records Timeout, and moves on', async () => {
    const hung = row({ slug: 'hung' });
    const fine = row({ slug: 'fine' });
    const h = harness([hung, fine], { settings: { [INFERENCE_HEALTH_KEYS.probeTimeoutMs]: 20 } });
    h.probeTest.mockImplementation(async (_s: string, slug: string) =>
      slug === 'hung' ? new Promise(() => undefined) : { ok: true, message: 'ok', probe: 'reachability' },
    );

    await h.service.runSweep(NOW);

    const hungWrite = h.written.find((w) => w.id === hung.id)!;
    expect(hungWrite.changes.healthStatus).toBe('UNREACHABLE');
    expect(hungWrite.changes.healthDetail).toEqual({ errorClass: 'Timeout', httpStatus: null });
    expect(h.written.find((w) => w.id === fine.id)!.changes.healthStatus).toBe('HEALTHY');
  });
});

describe('a tenant endpoint goes through the egress guard and never receives a platform header', () => {
  const pinned = vi.mocked(pinnedRequest);

  function realProbeFor(rows: AiProviderConnectionEntity[]) {
    const connections = {
      assertResolvable: vi.fn(),
      findRow: vi.fn(
        async (_service: string, slug: string, tenantId: string) => rows.find((r) => r.slug === slug && r.tenantId === tenantId) ?? null,
      ),
      findDefaultRow: vi.fn(async () => null),
      prepareSelfHostProbe: vi.fn(async () => [] as string[]),
    };
    return new ProviderConnectionProbe(connections as any, undefined);
  }

  const tenantRow = (baseUrl: string) =>
    row({ tenantId: TENANT, provider: 'openai-compatible', slug: 'my-vllm', baseUrl, extraJson: { authMode: 'none' } });

  beforeEach(() => {
    dns.answers = {
      'api.tenant.example.com': ['203.0.113.30'],
      'evil.tenant.example.com': ['10.0.0.5'],
    };
    pinned.mockResolvedValue({ ok: true, status: 200, json: async () => ({ data: [{ id: 'm1' }] }) } as any);
  });

  it('a public tenant endpoint is probed on the addresses the guard validated, with no platform header', async () => {
    const tenant = tenantRow('https://api.tenant.example.com/v1');
    const h = harness([tenant], { realProbe: realProbeFor([tenant]) });

    await h.service.runSweep(NOW);

    expect(pinned).toHaveBeenCalledTimes(1);
    const [target, init, addresses] = pinned.mock.calls[0]!;
    expect(String(target)).toBe('https://api.tenant.example.com/v1/models');
    expect(addresses).toEqual(['203.0.113.30']);
    const headers = Object.keys((init as any).headers ?? {}).map((name) => name.toLowerCase());
    expect(headers).not.toContain('x-service-token');
    expect(headers).not.toContain('x-tenant-id');
    expect(headers).not.toContain('authorization');
    expect(h.written[0]!.changes.healthStatus).toBe('HEALTHY');
  });

  it('a tenant endpoint that resolves to a private address is UNREACHABLE and nothing is sent to it', async () => {
    const tenant = tenantRow('https://evil.tenant.example.com/v1');
    const h = harness([tenant], { realProbe: realProbeFor([tenant]) });

    await h.service.runSweep(NOW);

    expect(pinned).not.toHaveBeenCalled();
    expect(h.written[0]!.changes.healthStatus).toBe('UNREACHABLE');
    expect(h.written[0]!.changes.healthDetail).toEqual({ errorClass: 'BadRequestException', httpStatus: null });
  });
});

describe('one sweep at a time across replicas (Redis SET NX EX lock)', () => {
  const redis = (reply: unknown = 'OK') => ({ eval: vi.fn(async () => reply), del: vi.fn(async () => undefined) });

  it('takes the lock with a TTL derived from the probe settings, not a literal', async () => {
    const r = redis();
    const h = harness([row()], {
      redis: r,
      settings: { [INFERENCE_HEALTH_KEYS.probeIntervalSeconds]: 120, [INFERENCE_HEALTH_KEYS.probeTimeoutMs]: 10_000 },
    });

    await h.service.runSweep(NOW);

    expect(r.eval).toHaveBeenCalledTimes(1);
    const [script, numKeys, key, , ttl] = r.eval.mock.calls[0]!;
    expect(script).toMatch(/SET.*NX.*EX/);
    expect(numKeys).toBe(1);
    expect(key).toBe(PROVIDER_HEALTH_LOCK_KEY);
    expect(ttl).toBe(130); // 120 s interval + 10 s probe limit
  });

  it('moves the TTL when the settings move', async () => {
    const r = redis();
    const h = harness([row()], {
      redis: r,
      settings: { [INFERENCE_HEALTH_KEYS.probeIntervalSeconds]: 600, [INFERENCE_HEALTH_KEYS.probeTimeoutMs]: 2_500 },
    });
    await h.service.runSweep(NOW);
    expect(r.eval.mock.calls[0]![4]).toBe(603); // ceil(600 + 2.5)
  });

  it('a held lock skips the run: no read, no probe, no attempt query, no write', async () => {
    const r = redis(null);
    const h = harness([row()], { redis: r });

    const result = await h.service.runSweep(NOW);

    expect(result).toEqual({ skipped: 'locked' });
    expect(h.findMany).not.toHaveBeenCalled();
    expect(h.groupBy).not.toHaveBeenCalled();
    expect(h.probeTest).not.toHaveBeenCalled();
    expect(h.update).not.toHaveBeenCalled();
    expect(r.del).not.toHaveBeenCalled(); // it does not release a lock it never held
  });

  it('runs once the lock has been released or has expired, and releases it when done', async () => {
    const r = redis(null);
    const h = harness([row()], { redis: r });
    expect(await h.service.runSweep(NOW)).toEqual({ skipped: 'locked' });

    r.eval.mockResolvedValue('OK'); // the holder released it, or its TTL lapsed
    const result = (await h.service.runSweep(NOW)) as ProviderHealthSweepResult;

    expect(result.probed).toBe(1);
    expect(h.probeTest).toHaveBeenCalledTimes(1);
    expect(r.del).toHaveBeenCalledWith(PROVIDER_HEALTH_LOCK_KEY);
  });

  it('releases the lock when the sweep fails part-way', async () => {
    const r = redis();
    const h = harness([row()], { redis: r });
    h.findMany.mockRejectedValueOnce(new Error('db down'));

    await expect(h.service.runSweep(NOW)).rejects.toThrow('db down');
    expect(r.del).toHaveBeenCalledWith(PROVIDER_HEALTH_LOCK_KEY);
  });

  it('an unreachable Redis does not stop the sweep (the write is an idempotent overwrite)', async () => {
    const r = redis();
    r.eval.mockRejectedValue(new Error('ECONNREFUSED'));
    const h = harness([row()], { redis: r });

    const result = (await h.service.runSweep(NOW)) as ProviderHealthSweepResult;

    expect(result.probed).toBe(1);
  });

  it('a failed release is not an error', async () => {
    const r = redis();
    r.del.mockRejectedValue(new Error('gone'));
    const h = harness([row()], { redis: r });
    await expect(h.service.runSweep(NOW)).resolves.toMatchObject({ probed: 1 });
  });
});

describe('an admin "Test connection" of a STORED row saves the verdict the sweep would (F-1)', () => {
  it('a successful test of the stored row persists HEALTHY with the test time, and returns the probe answer unchanged', async () => {
    const stored = row({ tenantId: TENANT, provider: 'openai-compatible', slug: 'my-vllm', baseUrl: 'https://api.tenant.example.com/v1' });
    const h = harness([stored]);

    const answer = await h.service.testConnection('llm', 'my-vllm', TENANT, {}, NOW);

    expect(answer).toEqual({ ok: true, message: 'Connected', probe: 'reachability' });
    expect(h.probeTest).toHaveBeenCalledWith('llm', 'my-vllm', TENANT, {});
    expect(h.written).toEqual([
      { id: stored.id, changes: { healthStatus: 'HEALTHY', healthCheckedAt: NOW, healthDetail: { errorClass: null, httpStatus: null } }, tx: h.baseClient },
    ]);
  });

  it('applies the same attempt error-rate rule as the sweep (DEGRADED), from one grouped query for this row', async () => {
    const stored = row();
    const h = harness([stored], { groups: [group(stored.id, 'ok', 50), group(stored.id, 'timeout', 25)] });

    await h.service.testConnection('llm', 'ollama', SYSTEM_TENANT_ID, {}, NOW);

    expect(h.groupBy).toHaveBeenCalledTimes(1);
    expect(h.groupBy.mock.calls[0]![0].where.connectionId.in).toEqual([stored.id]);
    expect(h.written[0]!.changes.healthStatus).toBe('DEGRADED');
  });

  it('a failed probe answer persists UNREACHABLE with its class', async () => {
    const stored = row();
    const h = harness([stored], { probe: () => ({ ok: false, message: 'Endpoint responded 502', probe: 'reachability' }) });

    const answer = await h.service.testConnection('llm', 'ollama', SYSTEM_TENANT_ID, {}, NOW);

    expect(answer.ok).toBe(false);
    expect(h.written[0]!.changes).toMatchObject({ healthStatus: 'UNREACHABLE', healthDetail: { errorClass: 'HttpServerError', httpStatus: 502 } });
  });

  it('a probe that throws is recorded as the sweep would, then the error still reaches the caller', async () => {
    const stored = row();
    const boom = new Error('boom');
    const h = harness([stored], { probe: () => boom });

    await expect(h.service.testConnection('llm', 'ollama', SYSTEM_TENANT_ID, {}, NOW)).rejects.toBe(boom);
    expect(h.written[0]!.changes.healthStatus).toBe('UNREACHABLE');
  });

  it('re-sending the stored values (the platform card sends its drafted fields) still counts as testing the stored row', async () => {
    const stored = row({ baseUrl: 'http://hope-ollama:11434/v1' });
    const h = harness([stored]);

    await h.service.testConnection('llm', 'ollama', SYSTEM_TENANT_ID, { baseUrl: ' http://hope-ollama:11434/v1 ', provider: 'ollama' }, NOW);

    expect(h.written).toHaveLength(1);
  });

  it.each([
    ['a typed key', { apiKey: 'sk-unsaved' }],
    ['a different endpoint', { baseUrl: 'http://elsewhere:11434/v1' }],
    ['a different auth mode', { authMode: 'bearer' }],
    ['a different region', { region: 'eastus' }],
  ])('an ephemeral probe with %s is never persisted', async (_label, body) => {
    const stored = row({ extraJson: { authMode: 'none' } });
    const h = harness([stored]);

    await h.service.testConnection('llm', 'ollama', SYSTEM_TENANT_ID, body as any, NOW);

    expect(h.probeTest).toHaveBeenCalledTimes(1);
    expect(h.update).not.toHaveBeenCalled();
  });

  it('an unsaved connection (the register wizard) is probed and nothing is written', async () => {
    const h = harness([]);

    await h.service.testConnection('llm', 'new-endpoint', TENANT, { provider: 'openai-compatible', baseUrl: 'https://x.example.com/v1' }, NOW);

    expect(h.probeTest).toHaveBeenCalledTimes(1);
    expect(h.update).not.toHaveBeenCalled();
  });

  it("writes only the caller tenant's own row: a tenant test that fell back to the platform row records nothing", async () => {
    const platform = row({ provider: 'azure', slug: 'azure' });
    const h = harness([platform]);
    h.probeTest.mockResolvedValue({ ok: true, message: 'Connected', probe: 'auth', source: 'platform' });

    await h.service.testConnection('llm', 'azure', TENANT, {}, NOW);

    expect(h.findByTenantServiceSlug).toHaveBeenCalledWith('llm', 'azure', TENANT, h.baseClient);
    expect(h.update).not.toHaveBeenCalled();
  });

  it('a failed health write never turns a working test into an error', async () => {
    const h = harness([row()]);
    h.update.mockRejectedValueOnce(new Error('db down'));

    await expect(h.service.testConnection('llm', 'ollama', SYSTEM_TENANT_ID, {}, NOW)).resolves.toMatchObject({ ok: true });
  });
});

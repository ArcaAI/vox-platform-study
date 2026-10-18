/**
 * TASK-1072 — the registry recovers on its own when its store is emptied or stale (a DB reset under a
 * running gateway left every published agent un-governed until the next boot).
 *
 * - A periodic staleness probe (`governedPrompt.reconcileIntervalMs`, 0 = off) runs a backfill when any
 *   published source has a piece with NO verdict under its tenant's current policy version.
 * - A FAIL under the current version is a verdict, not staleness: it never re-triggers a pass.
 * - A call-time miss (`areGoverned` false) requests the same probe — async, debounced
 *   (`governedPrompt.reconcileOnMissDebounceMs`), never blocking the call.
 * - Multi-replica: the triggered pass runs under a Redis `SET NX EX` lock; a held lock skips it.
 * - Every trigger logs `governed-prompt.backfill.triggered` with its reason.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GovernedPromptRegistryService } from '../governed-prompt-registry.service';
import { pieceDigest } from '../governed-pieces';

const TENANT = '7a000000-0000-0000-0000-000000000001';
const POLICY = 'pv-1';
const allow = { decision: 'allow', reasons: [], undetermined: false, piiRegions: new Set<string>() };
const BODY = 'Template body.';
const DIGEST = pieceDigest(BODY);

type Row = { digest: string; policyVersion: string; verdict: string };

function makeHarness(settings: Record<string, number> = {}, opts: { redis?: boolean } = {}) {
  const store: Row[] = [];
  const repository = {
    findPassing: vi.fn(async (_t: string, digests: readonly string[], pv: string) =>
      store.filter((row) => digests.includes(row.digest) && row.policyVersion === pv && row.verdict === 'PASS'),
    ),
    findVerdicts: vi.fn(async (_t: string, digests: readonly string[]) => store.filter((row) => digests.includes(row.digest))),
    upsertVerdict: vi.fn(async (input: Record<string, unknown>) => {
      store.push({ digest: String(input.digest), policyVersion: String(input.policyVersion), verdict: String(input.verdict) });
      return { id: 'row', version: 1, ...input };
    }),
    findPublishedAgentSources: vi.fn(async () => [] as unknown[]),
    findApprovedVersionSources: vi.fn(async () => [{ id: 'pv-row', tenantId: TENANT, promptTemplateId: 'tpl-1', content: BODY }] as unknown[]),
  };
  const client = {
    screenRegions: vi.fn(async (): Promise<unknown> => allow),
    validateMedicalScope: vi.fn(async (): Promise<unknown> => ({ isMedical: true, offScopeRegions: [] })),
    fetchPolicyVersion: vi.fn(async () => POLICY as string | null),
  };
  const cls = { get: vi.fn(), run: vi.fn(async (work: () => unknown) => work()) };
  const effective: Record<string, number> = {
    'governedPrompt.backfillInitialDelayMs': 0,
    'governedPrompt.reconcileIntervalMs': 1000,
    'governedPrompt.reconcileOnMissDebounceMs': 5000,
    ...settings,
  };
  const appSettings = { getValueWithDefault: vi.fn((key: string, fallback: number) => effective[key] ?? fallback) };
  const locks = new Set<string>();
  const redis = {
    eval: vi.fn(async (_script: string, _n: number, key: string) => {
      if (locks.has(key)) return null;
      locks.add(key);
      return 'OK';
    }),
    del: vi.fn(async (key: string) => {
      locks.delete(key);
    }),
  };
  const service = new GovernedPromptRegistryService(
    repository as never,
    client as never,
    { emit: vi.fn() } as never,
    cls as never,
    appSettings as never,
    (opts.redis ? redis : undefined) as never,
  );
  const log = vi.spyOn((service as never as { logger: { log: (m: unknown) => void } }).logger, 'log');
  const triggered = () =>
    log.mock.calls.map(([entry]) => entry as { message?: string }).filter((entry) => entry?.message === 'governed-prompt.backfill.triggered');
  return { service, repository, client, store, redis, locks, triggered };
}

async function settle(service: GovernedPromptRegistryService, ms = 0): Promise<void> {
  if (ms > 0) await vi.advanceTimersByTimeAsync(ms);
  await service.drainBackground();
}

describe('registry self-heal (TASK-1072)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('re-screens on the next periodic probe after the store is emptied under a running gateway', async () => {
    const { service, client, store, triggered } = makeHarness();
    service.onApplicationBootstrap();
    await settle(service);
    expect(client.screenRegions).toHaveBeenCalledTimes(1);
    expect(store).toHaveLength(1);

    // A clean store: the probe triggers nothing.
    await settle(service, 1000);
    expect(client.screenRegions).toHaveBeenCalledTimes(1);
    expect(triggered()).toHaveLength(0);

    // The DB reset: every verdict is gone.
    store.length = 0;
    await settle(service, 1000);
    expect(client.screenRegions).toHaveBeenCalledTimes(2);
    expect(store).toHaveLength(1);
    expect(triggered()).toEqual([
      expect.objectContaining({ message: 'governed-prompt.backfill.triggered', reason: 'stale_detected', trigger: 'periodic', stale: 1, sources: 1 }),
    ]);
    service.onModuleDestroy();
  });

  it('a FAIL under the current policy version is a verdict, not staleness — never re-screened by the probe', async () => {
    const { service, client, store } = makeHarness();
    store.push({ digest: DIGEST, policyVersion: POLICY, verdict: 'FAIL' });
    service.onApplicationBootstrap();
    await settle(service);
    const after = client.screenRegions.mock.calls.length;
    await settle(service, 1000);
    await settle(service, 1000);
    expect(client.screenRegions.mock.calls.length).toBe(after);
    service.onModuleDestroy();
  });

  it('a verdict only under an OLDER policy version is stale', async () => {
    const { service, client, store, triggered } = makeHarness({ 'governedPrompt.backfillInitialDelayMs': 60_000 });
    store.push({ digest: DIGEST, policyVersion: 'pv-0', verdict: 'PASS' });
    service.onApplicationBootstrap();
    await settle(service, 1000);
    expect(client.screenRegions).toHaveBeenCalledTimes(1);
    expect(triggered()).toHaveLength(1);
    service.onModuleDestroy();
  });

  it('reconcileIntervalMs = 0 disables the probe; destroy stops it', async () => {
    const off = makeHarness({ 'governedPrompt.reconcileIntervalMs': 0 });
    off.service.onApplicationBootstrap();
    await settle(off.service);
    off.store.length = 0;
    await settle(off.service, 10_000);
    expect(off.client.screenRegions).toHaveBeenCalledTimes(1);

    const on = makeHarness();
    on.service.onApplicationBootstrap();
    await settle(on.service);
    on.service.onModuleDestroy();
    on.store.length = 0;
    await settle(on.service, 10_000);
    expect(on.client.screenRegions).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a call-time miss requests the probe — async, debounced, without blocking the call', async () => {
    const { service, client, repository, triggered } = makeHarness({
      'governedPrompt.reconcileIntervalMs': 0,
      'governedPrompt.backfillInitialDelayMs': 600_000,
    });
    service.onApplicationBootstrap();

    await expect(service.areGoverned(TENANT, [DIGEST])).resolves.toBe(false);
    await expect(service.areGoverned(TENANT, [DIGEST])).resolves.toBe(false);
    await settle(service);
    // One probe (the second miss was debounced) + the pass it triggered.
    expect(repository.findApprovedVersionSources).toHaveBeenCalledTimes(2);
    expect(client.screenRegions).toHaveBeenCalledTimes(1);
    expect(triggered()).toEqual([expect.objectContaining({ reason: 'stale_detected', trigger: 'governance_miss', stale: 1 })]);

    // Now governed: no further probe.
    await expect(service.areGoverned(TENANT, [DIGEST])).resolves.toBe(true);

    // Within the debounce window a fresh miss probes nothing; after it, it probes again.
    const unknown = pieceDigest('never registered');
    await service.areGoverned(TENANT, [unknown]);
    await settle(service);
    expect(repository.findApprovedVersionSources).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(5000);
    await service.areGoverned(TENANT, [unknown]);
    await settle(service);
    expect(repository.findApprovedVersionSources).toHaveBeenCalledTimes(3);
    // The registered source is governed, so the second probe triggers no pass.
    expect(client.screenRegions).toHaveBeenCalledTimes(1);
    service.onModuleDestroy();
  });

  it('a lock held by another replica skips the triggered pass; the lock is released after our own pass', async () => {
    const held = makeHarness({ 'governedPrompt.backfillInitialDelayMs': 600_000 }, { redis: true });
    held.locks.add('governed-prompt:reconcile:lock');
    held.service.onApplicationBootstrap();
    await settle(held.service, 1000);
    expect(held.client.screenRegions).not.toHaveBeenCalled();
    held.service.onModuleDestroy();

    const free = makeHarness({ 'governedPrompt.backfillInitialDelayMs': 600_000 }, { redis: true });
    free.service.onApplicationBootstrap();
    await settle(free.service, 1000);
    expect(free.client.screenRegions).toHaveBeenCalledTimes(1);
    expect(free.redis.eval).toHaveBeenCalledWith(expect.stringContaining('NX'), 1, 'governed-prompt:reconcile:lock', expect.any(String), expect.any(Number));
    expect(free.locks.size).toBe(0);
    free.service.onModuleDestroy();
  });
});

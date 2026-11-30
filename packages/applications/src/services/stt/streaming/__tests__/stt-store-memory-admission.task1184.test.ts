/**
 * TASK-1184 W8 F9 (OD-W7-47) — memory-based admission for NEW live-transcription sessions.
 *
 * E-9 r2: above the ASR knee the unconsumed audio backlog grew Valkey to `maxmemory` (noeviction),
 * every write was refused for ~343 s and 35 of 100 sessions lost audio. The gateway now refuses a
 * NEW session (429 `STT_CAPACITY_EXCEEDED`, scope `store_memory`) while the store's used memory is
 * at or above a governed fraction of `maxmemory`, read from a cached `INFO memory` sample. It never
 * refuses when the store is unbounded or the sample is missing, stale or unreadable (fail-open).
 */
import { HttpStatus } from '@nestjs/common';
import { register } from 'prom-client';
import { describe, expect, it, vi } from 'vitest';
import { HOPE_SETTINGS_REGISTRY } from '../../../settings-registry/registry';
import { STT_CAPACITY_STORE_MEMORY_FRACTION_KEY } from '../../../settings-registry/descriptors/stt-runtime.descriptors';
import { STT_AUDIO_SHED_RETRY_AFTER_MS_KEY } from '../../../settings-registry/descriptors/stt-gateway.descriptors';
import { STT_CAPACITY_EXCEEDED_CODE, SttCapacityExceededException } from '../stt-capacity';
import {
  parseInfoMemory,
  STT_GATEWAY_STORE_MEMORY_USED_RATIO,
  STORE_MEMORY_SAMPLE_STALE_AFTER_MS,
  SttStoreMemoryAdmission,
  type StoreMemoryNode,
} from '../stt-store-memory-admission';

const MB = 1024 * 1024;
const info = (used: number, max: number): string =>
  `# Memory\r\nused_memory:${used}\r\nused_memory_human:x\r\nmaxmemory:${max}\r\nmaxmemory_human:y\r\nmaxmemory_policy:noeviction\r\n`;

const node = (used: number, max: number): StoreMemoryNode => ({ info: vi.fn().mockResolvedValue(info(used, max)) });
const failingNode = (): StoreMemoryNode => ({ info: vi.fn().mockRejectedValue(new Error('Command timed out')) });

/** A SYSTEM-tier settings cache holding `rows`; an absent key is "no row". */
const settings = (rows: Record<string, unknown> = {}) => ({
  hasSetting: (key: string) => key in rows,
  getValueWithDefault: <T>(key: string, fallback: T): T => (key in rows ? (rows[key] as T) : fallback),
});

function admission(client: StoreMemoryNode & { nodes?: () => StoreMemoryNode[] }, rows: Record<string, unknown> = {}, clock = { t: 1_000_000 }) {
  return SttStoreMemoryAdmission.withClient(client, { appSettings: settings(rows) as never, now: () => clock.t });
}

function refusal(fn: () => void): SttCapacityExceededException | undefined {
  try {
    fn();
  } catch (e) {
    return e as SttCapacityExceededException;
  }
  return undefined;
}

describe('parseInfoMemory', () => {
  it('reads used_memory and maxmemory off an INFO memory reply', () => {
    expect(parseInfoMemory(info(400 * MB, 512 * MB))).toEqual({ usedBytes: 400 * MB, maxBytes: 512 * MB });
  });

  it('is null for a reply missing either field', () => {
    expect(parseInfoMemory('# Memory\r\nused_memory:10\r\n')).toBeNull();
    expect(parseInfoMemory('')).toBeNull();
  });
});

describe('TASK-1184 W8 F9 — the governed threshold', () => {
  it('is a SYSTEM-tier, platform-admin, gateway-read setting with default 0.8', () => {
    const d = HOPE_SETTINGS_REGISTRY.getOrThrow(STT_CAPACITY_STORE_MEMORY_FRACTION_KEY);
    expect(STT_CAPACITY_STORE_MEMORY_FRACTION_KEY).toBe('stt.capacity.storeMemoryMaxFraction');
    expect(d).toMatchObject({ tier: 'global-kv', dataType: 'number', maxScope: 'system', globalOnly: true, failMode: 'open-to-default' });
    expect(d.editableBy).toBe('GlobalSetting');
    // Read by the gateway, so it never rides the stt pull route.
    expect(d.consumedBy).toBeUndefined();
    expect(d.default).toBe(0.8);
  });

  it.each([0.5, 0.8, 0.95])('accepts %p', (value) => {
    expect(HOPE_SETTINGS_REGISTRY.getOrThrow(STT_CAPACITY_STORE_MEMORY_FRACTION_KEY).validate?.(value)).toBeUndefined();
  });

  it.each([0.49, 0.96, 1, 0, '0.8', null])('refuses %p', (value) => {
    expect(HOPE_SETTINGS_REGISTRY.getOrThrow(STT_CAPACITY_STORE_MEMORY_FRACTION_KEY).validate?.(value)).toEqual(expect.any(String));
  });

  it('reads the SYSTEM row, and an out-of-bounds or non-number row is the default', () => {
    const client = node(0, 1);
    expect(admission(client).threshold()).toBe(0.8);
    expect(admission(client, { [STT_CAPACITY_STORE_MEMORY_FRACTION_KEY]: 0.6 }).threshold()).toBe(0.6);
    expect(admission(client, { [STT_CAPACITY_STORE_MEMORY_FRACTION_KEY]: 0.99 }).threshold()).toBe(0.8);
    expect(admission(client, { [STT_CAPACITY_STORE_MEMORY_FRACTION_KEY]: 'x' }).threshold()).toBe(0.8);
  });

  it('applies a changed SYSTEM row to the next admission without a restart', async () => {
    const rows: Record<string, unknown> = {};
    const guard = admission(node(70 * MB, 100 * MB), rows);
    await guard.sample();
    expect(() => guard.assertAdmitsNewSession()).not.toThrow();
    rows[STT_CAPACITY_STORE_MEMORY_FRACTION_KEY] = 0.6;
    expect(() => guard.assertAdmitsNewSession()).toThrow(SttCapacityExceededException);
  });
});

describe('TASK-1184 W8 F9 — admission of NEW sessions', () => {
  it('admits below the threshold', async () => {
    const guard = admission(node(79 * MB, 100 * MB));
    await guard.sample();
    expect(() => guard.assertAdmitsNewSession()).not.toThrow();
  });

  it('refuses at the threshold with the typed 429: scope store_memory, used/limit in percent, a retry hint', async () => {
    const guard = admission(node(80 * MB, 100 * MB), { [STT_AUDIO_SHED_RETRY_AFTER_MS_KEY]: 4_200 });
    await guard.sample();

    const error = refusal(() => guard.assertAdmitsNewSession());

    expect(error).toBeInstanceOf(SttCapacityExceededException);
    expect(error!.getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
    expect(error!.getResponse()).toMatchObject({
      statusCode: 429,
      code: STT_CAPACITY_EXCEEDED_CODE,
      scope: 'store_memory',
      used: 80,
      limit: 80,
      // `sttStreaming.audioShedRetryAfterMs`, ms → whole seconds rounded up (the body feeds `Retry-After`).
      retryAfterSeconds: 5,
    });
    expect(error!.scope).toBe('store_memory');
  });

  it('refuses above the threshold too, reporting the used percent', async () => {
    const guard = admission(node(537 * MB, 512 * MB));
    await guard.sample();
    expect(refusal(() => guard.assertAdmitsNewSession())!.getResponse()).toMatchObject({ scope: 'store_memory', used: 104.9, limit: 80 });
  });

  it('admits when maxmemory is 0 (unbounded store)', async () => {
    const guard = admission(node(10_000 * MB, 0));
    await guard.sample();
    expect(() => guard.assertAdmitsNewSession()).not.toThrow();
  });

  it('admits before any sample exists', () => {
    expect(() => admission(node(99 * MB, 100 * MB)).assertAdmitsNewSession()).not.toThrow();
  });

  it('admits when INFO cannot be read (fail-open)', async () => {
    const guard = admission(failingNode());
    await guard.sample();
    expect(() => guard.assertAdmitsNewSession()).not.toThrow();
  });

  it('admits once the last good sample is stale', async () => {
    const clock = { t: 1_000_000 };
    const client = {
      info: vi
        .fn()
        .mockResolvedValueOnce(info(95 * MB, 100 * MB))
        .mockRejectedValue(new Error('down')),
    };
    const guard = admission(client, {}, clock);
    await guard.sample();
    expect(() => guard.assertAdmitsNewSession()).toThrow(SttCapacityExceededException);

    clock.t += STORE_MEMORY_SAMPLE_STALE_AFTER_MS + 1;
    await guard.sample(); // fails: the old value is not refreshed
    expect(() => guard.assertAdmitsNewSession()).not.toThrow();
  });

  it('a failed sample does not discard a fresh good one', async () => {
    const clock = { t: 1_000_000 };
    const client = {
      info: vi
        .fn()
        .mockResolvedValueOnce(info(95 * MB, 100 * MB))
        .mockRejectedValue(new Error('blip')),
    };
    const guard = admission(client, {}, clock);
    await guard.sample();
    clock.t += 1_000;
    await guard.sample();
    expect(() => guard.assertAdmitsNewSession()).toThrow(SttCapacityExceededException);
  });

  it('issues no INFO per admission: decisions read the cached sample', async () => {
    const client = node(10 * MB, 100 * MB);
    const guard = admission(client);
    await guard.sample();
    for (let i = 0; i < 50; i++) guard.assertAdmitsNewSession();
    expect(client.info).toHaveBeenCalledTimes(1);
  });

  it('a disabled guard (no Redis configured) never refuses', () => {
    const guard = new SttStoreMemoryAdmission();
    expect(guard.enabled).toBe(false);
    expect(() => guard.assertAdmitsNewSession()).not.toThrow();
  });
});

describe('TASK-1184 W8 F9 — Cluster: the fullest primary decides', () => {
  it('takes the highest used/maxmemory ratio across the primaries', async () => {
    const primaries = [node(10 * MB, 100 * MB), node(85 * MB, 100 * MB), node(5 * MB, 0)];
    const cluster = { info: vi.fn(), nodes: vi.fn().mockReturnValue(primaries) };
    const guard = admission(cluster);
    await guard.sample();

    expect(cluster.nodes).toHaveBeenCalledWith('master');
    expect(cluster.info).not.toHaveBeenCalled();
    expect(refusal(() => guard.assertAdmitsNewSession())!.getResponse()).toMatchObject({ scope: 'store_memory', used: 85 });
  });

  it('a primary that cannot answer does not hide a full one', async () => {
    const cluster = { info: vi.fn(), nodes: vi.fn().mockReturnValue([failingNode(), node(90 * MB, 100 * MB)]) };
    const guard = admission(cluster);
    await guard.sample();
    expect(() => guard.assertAdmitsNewSession()).toThrow(SttCapacityExceededException);
  });

  it('no primary answering is an unreadable sample (fail-open)', async () => {
    const cluster = { info: vi.fn(), nodes: vi.fn().mockReturnValue([failingNode(), failingNode()]) };
    const guard = admission(cluster);
    await guard.sample();
    expect(() => guard.assertAdmitsNewSession()).not.toThrow();
  });
});

describe('TASK-1184 W8 F9 — the alert metric', () => {
  const ratio = async (): Promise<number | undefined> => {
    const metric = register.getSingleMetric(STT_GATEWAY_STORE_MEMORY_USED_RATIO);
    const values = (await metric?.get())?.values ?? [];
    return values.find((v) => v.labels.store === 'realtime')?.value;
  };

  it('publishes the sampled used/maxmemory ratio', async () => {
    expect(STT_GATEWAY_STORE_MEMORY_USED_RATIO).toBe('stt_gateway_store_memory_used_ratio');
    await admission(node(256 * MB, 512 * MB)).sample();
    expect(await ratio()).toBe(0.5);
  });

  it('publishes nothing for an unbounded store or an unreadable sample', async () => {
    await admission(node(256 * MB, 512 * MB)).sample();
    await admission(node(256 * MB, 0)).sample();
    expect(await ratio()).toBeUndefined();

    await admission(node(256 * MB, 512 * MB)).sample();
    await admission(failingNode()).sample();
    expect(await ratio()).toBeUndefined();
  });
});

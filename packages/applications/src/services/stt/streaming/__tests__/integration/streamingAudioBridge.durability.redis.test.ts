/**
 * TASK-1184 W2b (§5.3) — the `audio_ack` durability wait against a REAL Redis (the isolated test
 * Redis, port 6380 from `.env.test`).
 *
 * The test Redis is a single node with no replicas (Profile M's replica topology runs only in the
 * lab). Since OD-W7-15 it runs `appendonly yes` / `appendfsync everysec`, but each block below SETS
 * the AOF state it needs (`CONFIG SET`) and the suite restores the server's own values afterwards,
 * so it never depends on how the container was started:
 * - AOF off: `local` / `replica` (`WAITAOF 1 x`) is rejected outright → `error`; `WAITAOF 0 1 <t>`
 *   blocks for its timeout and answers `[0, 0]` → a short reply; the wait runs on a sibling
 *   connection, so an XADD issued while it blocks resolves at once.
 * - AOF on (everysec, the dev/test posture): a `local` wait is MET within one fsync second, and a
 *   `replica` wait with no replica is `short`, never `error`.
 *
 * INTEGRATION: excluded from the unit run (`**\/integration/**`). Needs only the test Redis (no
 * DB). It deletes the keys it writes. Integration suites run sequentially, so the AOF toggle never
 * races another suite.
 */
import Redis from 'ioredis';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { standaloneRedisSpec } from '../../../../baseServices/redis/connection/redis-connection-spec';
import { probeAndWaitAof, aofProbeKeyFor, AOF_PROBE_TTL_MS } from '../../../../baseServices/redis/connection/redis-waitaof';
import { StreamingAudioBridgeService } from '../../streamingAudioBridge.service';
import { STT_AUDIO_DURABILITY_WAITAOF } from '../../../../settings-registry/descriptors/stt-gateway.descriptors';

// TASK-1184 OD-W7-62 — the level table's own `replica` wait: `WAITAOF 1 <every online replica, min 1>`,
// N read from this server's `INFO replication` (no replica here, so N = 1).
const REPLICA = STT_AUDIO_DURABILITY_WAITAOF.replica!;

const address = {
  host: process.env.REDIS_HOST ?? 'localhost',
  port: Number(process.env.REDIS_PORT ?? 6380),
  password: process.env.REDIS_PASS || undefined,
};

let client: Redis;
let bridge: StreamingAudioBridgeService;
const touched = new Set<string>();
let original: { appendonly: string; appendfsync: string };

async function getConfig(name: string): Promise<string> {
  const reply = (await client.config('GET', name)) as string[];
  return reply[1];
}

/** Puts the server in the AOF state a block needs; turning AOF on waits for its initial rewrite. */
async function setAof(appendonly: 'yes' | 'no', appendfsync = 'everysec'): Promise<void> {
  await client.config('SET', 'appendfsync', appendfsync);
  await client.config('SET', 'appendonly', appendonly);
  if (appendonly === 'no') return;
  const deadline = Date.now() + 10_000;
  for (;;) {
    const info = await client.info('persistence');
    if (/aof_enabled:1/.test(info) && /aof_rewrite_in_progress:0/.test(info) && /aof_rewrite_scheduled:0/.test(info)) return;
    if (Date.now() > deadline) throw new Error(`AOF did not come up: ${info}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

const sid = () => {
  const id = `w2b-test-${randomUUID()}`;
  touched.add(`stt:{${id}}:audio`);
  touched.add(aofProbeKeyFor(id));
  return id;
};

beforeAll(async () => {
  client = new Redis({ ...address, lazyConnect: true, maxRetriesPerRequest: 1 });
  await client.connect();
  original = { appendonly: await getConfig('appendonly'), appendfsync: await getConfig('appendfsync') };
  bridge = new StreamingAudioBridgeService({
    isRedisConfigured: () => true,
    getRedisConnectionSpec: () => standaloneRedisSpec(address),
  } as never);
  await bridge.connect();
});

afterAll(async () => {
  if (touched.size > 0) await client.del(...touched);
  await setAof(original.appendonly as 'yes' | 'no', original.appendfsync);
  await bridge.disconnect();
  await client.quit();
});

describe('on an AOF-off server', () => {
  beforeAll(async () => {
    await setAof('no');
  });

  describe('probeAndWaitAof on the real server', () => {
    it('writes the probe with a TTL, then answers WAITAOF with two integers', async () => {
      const probeKey = aofProbeKeyFor(`w2b-test-${randomUUID()}`);
      touched.add(probeKey);
      const reply = await probeAndWaitAof(client, probeKey, 0, 0, 100);
      expect(reply).toEqual({ local: 0, replicas: 0 }); // appendonly no, no replicas: counts are 0, nothing asked
      const ttl = await client.pttl(probeKey);
      expect(ttl).toBeGreaterThan(0);
      expect(ttl).toBeLessThanOrEqual(AOF_PROBE_TTL_MS);
    });

    it('a replica wait with no replica blocks for its timeout and comes back SHORT', async () => {
      const probeKey = aofProbeKeyFor(`w2b-test-${randomUUID()}`);
      touched.add(probeKey);
      const started = Date.now();
      const reply = await probeAndWaitAof(client, probeKey, 0, 1, 150);
      expect(Date.now() - started).toBeGreaterThanOrEqual(140);
      expect(reply).toEqual({ local: 0, replicas: 0 });
    });

    it('numlocal 1 on an AOF-off server is an error reply, never read as durable', async () => {
      const probeKey = aofProbeKeyFor(`w2b-test-${randomUUID()}`);
      touched.add(probeKey);
      await expect(probeAndWaitAof(client, probeKey, 1, 0, 100)).rejects.toThrow(/appendonly/);
    });
  });

  describe('StreamingAudioBridgeService.waitForAudioDurability on the real server', () => {
    it('`local` / `replica` (WAITAOF 1 0 / 1 N) are unmet with `error` on an AOF-off server', async () => {
      await bridge.writeAudioFrame(sid(), 1, Buffer.alloc(320));
      expect(await bridge.waitForAudioDurability({ numLocal: 1, numReplicas: 0 }, 200)).toEqual({ met: false, reason: 'error' });
      expect(await bridge.waitForAudioDurability(REPLICA, 200)).toEqual({ met: false, reason: 'error' });
    });

    it('a wait the server cannot meet in time is `short`, and XADDs issued meanwhile are NOT stalled', async () => {
      const session = sid();
      await bridge.writeAudioFrame(session, 1, Buffer.alloc(320));
      const waiting = bridge.waitForAudioDurability({ numLocal: 0, numReplicas: 1 }, 400);

      const started = Date.now();
      await bridge.writeAudioFrame(session, 2, Buffer.alloc(320));
      const xaddMs = Date.now() - started;

      expect(await waiting).toEqual({ met: false, reason: 'short' });
      expect(xaddMs).toBeLessThan(200); // a WAITAOF on the writer would hold it ~400 ms
      expect(await client.xlen(`stt:{${session}}:audio`)).toBe(2);
    });

    it('a wait asking nothing beyond what the server has is met (the reply path end to end)', async () => {
      await bridge.writeAudioFrame(sid(), 1, Buffer.alloc(320));
      expect(await bridge.waitForAudioDurability({ numLocal: 0, numReplicas: 0 }, 100)).toEqual({ met: true });
    });
  });
});

describe('on an AOF-on (everysec) server — the dev/test posture since OD-W7-15', () => {
  beforeAll(async () => {
    await setAof('yes', 'everysec');
  });

  it('probeAndWaitAof: numlocal 1 is met within one fsync second', async () => {
    const probeKey = aofProbeKeyFor(`w2b-test-${randomUUID()}`);
    touched.add(probeKey);
    const reply = await probeAndWaitAof(client, probeKey, 1, 0, 2_000);
    expect(reply).toEqual({ local: 1, replicas: 0 });
  });

  it('`local` (WAITAOF 1 0) is MET — the default ack gate works on this server', async () => {
    await bridge.writeAudioFrame(sid(), 1, Buffer.alloc(320));
    expect(await bridge.waitForAudioDurability({ numLocal: 1, numReplicas: 0 }, 2_000)).toEqual({ met: true });
  });

  it('`replica` (WAITAOF 1 N, N = online replicas, min 1) with no replica online asks for 1 and is `short`, never `error`', async () => {
    await bridge.writeAudioFrame(sid(), 1, Buffer.alloc(320));
    expect(await bridge.waitForAudioDurability(REPLICA, 300)).toEqual({ met: false, reason: 'short' });
  });
});

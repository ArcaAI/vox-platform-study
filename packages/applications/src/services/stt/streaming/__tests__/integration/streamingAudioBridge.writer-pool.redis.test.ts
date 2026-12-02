/**
 * TASK-1184 W2c (OD-9, E-2) — the `pool` audio writer against a REAL Redis (the isolated test
 * Redis, port 6380 from `.env.test`).
 *
 * The unit suite proves the pinning with fakes. This one proves what only a server can: with N real
 * connections and many sessions writing at once, without awaiting between frames, every session's
 * audio stream holds its frames in seq order, and the pool really is N named connections.
 *
 * INTEGRATION: excluded from the unit run (`**\/integration/**`). Needs only the test Redis (no
 * DB): run it with a config that does not load the DB-reset setup. It deletes the keys it writes.
 */
import Redis from 'ioredis';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { standaloneRedisSpec } from '../../../../baseServices/redis/connection/redis-connection-spec';
import {
  STT_AUDIO_WRITER_MODE_KEY,
  STT_AUDIO_WRITER_POOL_SIZE_KEY,
} from '../../../../settings-registry/descriptors/stt-gateway.descriptors';
import { StreamingAudioBridgeService } from '../../streamingAudioBridge.service';
import { audioWriterIndexFor } from '../../stt-audio-writer-topology';

const address = {
  host: process.env.REDIS_HOST ?? 'localhost',
  port: Number(process.env.REDIS_PORT ?? 6380),
  password: process.env.REDIS_PASS || undefined,
};

const POOL_SIZE = 4;
const SESSIONS = 16;
const FRAMES = 60;

let client: Redis;
let bridge: StreamingAudioBridgeService | undefined;
const touched = new Set<string>();

const settings = (rows: Record<string, unknown>) =>
  ({
    hasSetting: (key: string) => key in rows,
    getValueWithDefault: (key: string, fallback: unknown) => (key in rows ? rows[key] : fallback),
  }) as never;

const start = async (rows: Record<string, unknown>) => {
  bridge = new StreamingAudioBridgeService(
    { isRedisConfigured: () => true, getRedisConnectionSpec: () => standaloneRedisSpec(address) } as never,
    settings(rows),
  );
  await bridge.connect();
  return bridge;
};

/** Fire every frame of every session interleaved, never awaiting between them, then await all. */
async function writeInterleaved(service: StreamingAudioBridgeService, sessions: string[]): Promise<void> {
  const writes: Promise<void>[] = [];
  for (let seq = 1; seq <= FRAMES; seq++) {
    for (const sid of sessions) writes.push(service.writeAudioFrame(sid, seq, Buffer.from([seq & 0xff, 0])));
  }
  await Promise.all(writes);
}

async function seqsOf(sid: string): Promise<number[]> {
  const entries = (await client.xrange(`stt:{${sid}}:audio`, '-', '+')) as Array<[string, string[]]>;
  return entries.map(([, fields]) => Number(fields[fields.indexOf('seq') + 1]));
}

/** The `name` field of every connection in `CLIENT LIST` (exact field, not `lib-name`). */
async function clientNames(): Promise<string[]> {
  return String(await client.client('LIST'))
    .split('\n')
    .map((line) => / name=(\S*)/.exec(line)?.[1] ?? '')
    .filter(Boolean);
}

/** Poll `CLIENT LIST` until every name in `wanted` is present, or the deadline passes; returns the last list. */
async function waitForClientNames(wanted: string[], timeoutMs: number): Promise<string[]> {
  const deadline = Date.now() + timeoutMs;
  let names = await clientNames();
  while (!wanted.every((name) => names.includes(name)) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 25));
    names = await clientNames();
  }
  return names;
}

const newSessions = () =>
  Array.from({ length: SESSIONS }, () => {
    const id = `w2c-test-${randomUUID()}`;
    touched.add(`stt:{${id}}:audio`);
    return id;
  });

beforeAll(async () => {
  client = new Redis({ ...address, lazyConnect: true, maxRetriesPerRequest: 1 });
  await client.connect();
});

afterEach(async () => {
  await bridge?.disconnect();
  bridge = undefined;
});

afterAll(async () => {
  if (touched.size > 0) await client.del(...touched);
  await client.quit();
});

describe('pool writer on the real server', () => {
  it('opens poolSize named writer connections', async () => {
    await start({ [STT_AUDIO_WRITER_MODE_KEY]: 'pool', [STT_AUDIO_WRITER_POOL_SIZE_KEY]: POOL_SIZE });
    const expected = Array.from({ length: POOL_SIZE }, (_, i) => `hope-audio-writer-${i}`);
    // `connect()` starts the sockets (`lazyConnect: false`) but, as for the single writer before
    // W2c, does not wait for `ready`: wait until the server shows every name the writers set.
    expect(await waitForClientNames(expected, 5_000)).toEqual(expect.arrayContaining(expected));
  });

  it('keeps every session in seq order under concurrent sessions spread over the pool', async () => {
    const service = await start({ [STT_AUDIO_WRITER_MODE_KEY]: 'pool', [STT_AUDIO_WRITER_POOL_SIZE_KEY]: POOL_SIZE });
    const sessions = newSessions();
    // The sessions really are spread: more than one writer carries traffic.
    expect(new Set(sessions.map((sid) => audioWriterIndexFor(sid, POOL_SIZE))).size).toBeGreaterThan(1);

    await writeInterleaved(service, sessions);

    const expected = Array.from({ length: FRAMES }, (_, i) => i + 1);
    for (const sid of sessions) expect(await seqsOf(sid)).toEqual(expected);
  });

  it('autopipeline keeps the same per-session order on one connection', async () => {
    const service = await start({ [STT_AUDIO_WRITER_MODE_KEY]: 'autopipeline' });
    const sessions = newSessions();
    await writeInterleaved(service, sessions);
    const expected = Array.from({ length: FRAMES }, (_, i) => i + 1);
    for (const sid of sessions) expect(await seqsOf(sid)).toEqual(expected);
  });
});

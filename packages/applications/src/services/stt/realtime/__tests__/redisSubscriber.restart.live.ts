/**
 * RedisSubscriberService against a REAL Redis that really goes away.
 *
 * ioredis' reconnect and resubscribe behaviour is the thing under test, so nothing here is mocked.
 *
 * Stopping a Redis disconnects everyone on it and loses its keys, so by default this runs a
 * throwaway container with the test stack's settings. To run against another container, set
 * REDIS_RESTART_CONTAINER, REDIS_RESTART_PORT and REDIS_RESTART_PASSWORD. Only do that when nothing
 * else is using it.
 *
 * Run with `pnpm test:redis-restart`. It has its own config because this suite needs no database, and
 * the integration config resets the test database before every test.
 */
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import { Logger, type MessageEvent } from '@nestjs/common';
import Redis from 'ioredis';
import type { Subscription } from 'rxjs';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { sseFromRedisChannel } from '../../../../common/sse/redis-channel-sse';
import type { IConfigService } from '../../../baseServices/_meta/config';
import { RedisSubscriberService } from '../redisSubscriber.service';
import { standaloneRedisSpec } from '../../../baseServices/redis/connection/redis-connection-spec';

const REDIS_IMAGE = 'redis:8-alpine';
const PASSWORD = process.env.REDIS_RESTART_PASSWORD ?? 'test_redis_pass';
const EXTERNAL_CONTAINER = process.env.REDIS_RESTART_CONTAINER;
const CONTAINER = EXTERNAL_CONTAINER ?? `hope-redis-restart-test-${process.pid}`;

/** Longer than the 1.2 s the subscriber used to retry for, so a give-up has happened by the time Redis returns. */
const OUTAGE_MS = 4_000;
const RECOVERY_TIMEOUT_MS = 20_000;

function dockerAvailable(): boolean {
  try {
    execFileSync('docker', ['info'], { stdio: 'ignore', timeout: 10_000 });
    return true;
  } catch {
    return false;
  }
}

const docker = (...args: string[]): string => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(what: string, condition: () => boolean | Promise<boolean>, timeoutMs = RECOVERY_TIMEOUT_MS): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (await condition()) return;
    } catch {
      // Redis is still on its way back.
    }
    await sleep(100);
  }
  throw new Error(`Timed out after ${timeoutMs} ms waiting for ${what}`);
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => (address && typeof address === 'object' ? resolve(address.port) : reject(new Error('No port'))));
    });
  });
}

describe.skipIf(!dockerAvailable())('RedisSubscriberService across a real Redis restart', () => {
  let port: number;
  let service: RedisSubscriberService;
  let publisher: Redis;
  const streams: Subscription[] = [];

  const stopRedis = () => docker('stop', '--time', '0', CONTAINER);
  const startRedis = async () => {
    docker('start', CONTAINER);
    await waitFor(
      'Redis to answer PING',
      () => docker('exec', CONTAINER, 'redis-cli', '-a', PASSWORD, '--no-auth-warning', 'ping').trim() === 'PONG',
    );
  };
  const subscribers = async (channel: string) => {
    const [, count] = (await publisher.pubsub('NUMSUB', channel)) as [string, number];
    return Number(count);
  };

  const newService = () =>
    new RedisSubscriberService({
      isRedisConfigured: () => true,
      getRedisConnectionSpec: () => standaloneRedisSpec({ host: '127.0.0.1', port, password: PASSWORD }),
    } as unknown as IConfigService);

  /** One SSE stream as a caller builds it. Returns what it has received, heartbeats left out. */
  const openStream = (channel: string, options: { endOnChannelComplete?: boolean } = {}) => {
    const frames: string[] = [];
    const state = { completed: false };
    streams.push(
      sseFromRedisChannel(service, new Logger('restart-test'), {
        channel,
        heartbeatMs: 500,
        setupErrorPayload: JSON.stringify({ setup: 'failed' }),
        logContext: {},
        ...options,
      }).subscribe({
        next: (event: MessageEvent) => {
          if (!String(event.data).includes('"heartbeat"')) frames.push(String(event.data));
        },
        complete: () => {
          state.completed = true;
        },
      }),
    );
    return { frames, state };
  };

  beforeAll(async () => {
    if (EXTERNAL_CONTAINER) {
      port = Number(process.env.REDIS_RESTART_PORT);
    } else {
      port = await freePort();
      docker(
        'run',
        '-d',
        '--name',
        CONTAINER,
        '-p',
        `127.0.0.1:${port}:6379`,
        REDIS_IMAGE,
        'redis-server',
        '--requirepass',
        PASSWORD,
        '--appendonly',
        'no',
        '--save',
        '',
      );
    }
    await startRedis();
    // Keeps retrying through each outage; the assertions wait for it with `subscribers`.
    publisher = new Redis({ host: '127.0.0.1', port, password: PASSWORD, retryStrategy: () => 100, maxRetriesPerRequest: 1 });
    publisher.on('error', () => undefined);
  });

  afterAll(async () => {
    publisher?.disconnect();
    if (EXTERNAL_CONTAINER) await startRedis();
    else docker('rm', '-f', CONTAINER);
  });

  beforeEach(async () => {
    service = newService();
    await service.onModuleInit();
    await waitFor('the subscriber to connect', () => service.isConnected());
    await waitFor('the publisher to connect', () => publisher.status === 'ready');
  });

  afterEach(async () => {
    streams.splice(0).forEach((stream) => stream.unsubscribe());
    await service.onModuleDestroy();
    await startRedis();
  });

  it('with Redis up, delivers frames and drops the subscription when the last stream leaves', async () => {
    const channel = 'restart-test:stays-up';
    const first = openStream(channel);
    const second = openStream(channel);
    await waitFor('the SUBSCRIBE', async () => (await subscribers(channel)) === 1);

    await publisher.publish(channel, 'one');
    await waitFor('both streams to receive it', () => first.frames.length === 1 && second.frames.length === 1);

    streams.splice(0).forEach((stream) => stream.unsubscribe());
    await waitFor('the UNSUBSCRIBE', async () => (await subscribers(channel)) === 0);
    expect(first.state.completed).toBe(false);
  });

  it('a stream open through an outage receives frames again, without the client reconnecting', async () => {
    const channel = 'restart-test:open-through-outage';
    const stream = openStream(channel);
    await waitFor('the SUBSCRIBE', async () => (await subscribers(channel)) === 1);
    await publisher.publish(channel, 'before');
    await waitFor('the frame before the outage', () => stream.frames.includes('before'));

    stopRedis();
    await sleep(OUTAGE_MS);
    await startRedis();

    await waitFor('the channel to be resubscribed', async () => (await subscribers(channel)) === 1);
    await publisher.publish(channel, 'after');
    await waitFor('the frame after the outage', () => stream.frames.includes('after'));
    expect(stream.frames).toEqual(['before', 'after']);
    expect(stream.state.completed).toBe(false);
  });

  it('a stream opened during the outage receives frames once Redis returns', async () => {
    const channel = 'restart-test:opened-during-outage';
    stopRedis();
    await sleep(OUTAGE_MS);

    const stream = openStream(channel);
    await sleep(500);
    await startRedis();

    await waitFor('the channel to be subscribed', async () => (await subscribers(channel)) === 1);
    await publisher.publish(channel, 'after');
    await waitFor('the frame after the outage', () => stream.frames.includes('after'));
    expect(stream.state.completed).toBe(false);
  });

  it('a stream opened after the outage receives frames', async () => {
    const channel = 'restart-test:opened-after-outage';
    stopRedis();
    await sleep(OUTAGE_MS);
    await startRedis();
    await waitFor('the subscriber to reconnect', () => service.isConnected());

    const stream = openStream(channel);
    await waitFor('the SUBSCRIBE', async () => (await subscribers(channel)) === 1);
    await publisher.publish(channel, 'after');
    await waitFor('the frame after the outage', () => stream.frames.includes('after'));
  });

  it('an endOnChannelComplete stream stays open through an outage, and ends with its frame at shutdown', async () => {
    const channel = 'restart-test:ends-on-complete';
    const openedBefore = openStream(channel, { endOnChannelComplete: true });
    await waitFor('the SUBSCRIBE', async () => (await subscribers(channel)) === 1);

    stopRedis();
    await sleep(OUTAGE_MS);
    const openedDuring = openStream(channel, { endOnChannelComplete: true });
    await sleep(500);
    expect(openedBefore.state.completed).toBe(false);
    expect(openedDuring.state.completed).toBe(false);
    await startRedis();

    await waitFor('the channel to be resubscribed', async () => (await subscribers(channel)) === 1);
    await publisher.publish(channel, 'after');
    await waitFor('both streams to receive it', () => openedBefore.frames.includes('after') && openedDuring.frames.includes('after'));

    await service.onModuleDestroy();
    const setupFailed = JSON.stringify({ setup: 'failed' });
    await waitFor('both streams to end', () => openedBefore.state.completed && openedDuring.state.completed);
    expect(openedBefore.frames).toEqual(['after', setupFailed]);
    expect(openedDuring.frames).toEqual(['after', setupFailed]);
  });

  it('a stream that left during the outage is not resubscribed', async () => {
    const left = 'restart-test:left-during-outage';
    const stayed = 'restart-test:stayed-during-outage';
    const leaving = sseFromRedisChannel(service, new Logger('restart-test'), {
      channel: left,
      heartbeatMs: 500,
      setupErrorPayload: '{}',
      logContext: {},
    }).subscribe();
    const stream = openStream(stayed);
    await waitFor('both SUBSCRIBEs', async () => (await subscribers(left)) === 1 && (await subscribers(stayed)) === 1);

    stopRedis();
    await sleep(500);
    leaving.unsubscribe();
    await startRedis();

    await waitFor('the remaining channel to be resubscribed', async () => (await subscribers(stayed)) === 1);
    expect(await subscribers(left)).toBe(0);
    expect(stream.state.completed).toBe(false);
  });

  it('a subscriber that starts while Redis is down gets its channel once Redis is up', async () => {
    await service.onModuleDestroy();
    stopRedis();
    service = newService();
    await service.onModuleInit();

    // What every onModuleInit subscriber does: subscribe once, and never again.
    const received: string[] = [];
    const channel = 'restart-test:subscribed-at-boot';
    (await service.subscribeToChannel(channel)).subscribe({ next: (message) => received.push(message) });

    await startRedis();
    await waitFor('the channel to be subscribed', async () => (await subscribers(channel)) === 1);
    await publisher.publish(channel, 'after');
    await waitFor('the message', () => received.includes('after'));
  });

  it('shuts down promptly while Redis is down', async () => {
    const stream = openStream('restart-test:shutdown-during-outage');
    await waitFor('the stream to be open', () => service.isConnected());
    stopRedis();
    await waitFor('the subscriber to notice', () => !service.isConnected());

    const started = Date.now();
    await service.onModuleDestroy();

    expect(Date.now() - started).toBeLessThan(2_000);
    expect(stream.frames).toEqual([]);
  });
});

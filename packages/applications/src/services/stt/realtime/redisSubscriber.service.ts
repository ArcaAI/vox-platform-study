import { Injectable, Logger, OnModuleInit, OnModuleDestroy, Inject, Optional } from '@nestjs/common';
import Redis from 'ioredis';
import { createRedisClient } from '../../baseServices/redis/connection/redis-client.factory';
import { describeRedisTarget } from '../../baseServices/redis/connection/redis-connection-spec';
import { Observable, Subject, finalize } from 'rxjs';
import { IConfigService } from '../../baseServices/_meta/config';

/**
 * How long a subscribe issued before the FIRST connection waits for it. Boot-time
 * subscribers (`onModuleInit`) race ioredis' initial connect; the wait is bounded so a
 * down Redis cannot stall module init behind ioredis' retries.
 */
export const INITIAL_CONNECT_WAIT_MS = 5_000;

/** The longest wait between reconnect attempts, and so how long frames can stay away after Redis returns. */
export const MAX_RECONNECT_DELAY_MS = 5_000;

/**
 * Dedicated Redis Subscriber Service
 *
 * Redis requires that a connection in SUBSCRIBE mode cannot execute
 * other commands, so this must be a **separate connection** from the
 * RedisCacheService (which handles get/set/publish).
 *
 * This service manages per-channel subscriptions using RxJS Subjects.
 * Multiple callers can subscribe to the same channel — they share
 * the underlying Redis subscription via reference counting.
 *
 * A subscription outlives a Redis outage. The client reconnects for as long as the process runs, and
 * every channel with an observer is subscribed again on reconnect. Messages published during the
 * outage are lost: Redis pub/sub keeps none.
 *
 * Used by: TranscriptionRealtimeService (SSE event delivery)
 * Channel pattern: stt:transcription:{jobId}
 */
@Injectable()
export class RedisSubscriberService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RedisSubscriberService.name);

  /** Dedicated ioredis client in subscriber mode */
  private subscriber: Redis | null = null;

  /** Per-channel Subject that dispatches messages to observers */
  private readonly channels = new Map<string, Subject<string>>();

  /** Reference count per channel (how many active observers) */
  private readonly refCounts = new Map<string, number>();

  private connected = false;

  /** Pending until the first 'connect' (or until the client gives up); null once settled. */
  private initialConnection: Promise<void> | null = null;
  private settleInitialConnection: (() => void) | null = null;

  /** When the connection was lost; null while it is up. */
  private outageStartedAt: number | null = null;
  /** The last connection error logged this outage: every retry repeats it. */
  private lastLoggedError: string | null = null;

  constructor(@Optional() @Inject(IConfigService) private readonly configService?: IConfigService) {}

  async onModuleInit(): Promise<void> {
    await this.connect();
  }

  async onModuleDestroy(): Promise<void> {
    await this.disconnect();
  }

  /**
   * Connect the subscriber Redis client.
   *
   * Uses the same Redis connection config as RedisCacheService
   * (via IConfigService.getRedisConnectionSpec(), `pubsub` role) but creates a separate
   * connection dedicated to SUBSCRIBE mode.
   */
  private async connect(): Promise<void> {
    if (!this.configService) {
      this.logger.warn({
        message: 'ConfigService not available — subscriber disabled',
      });
      return;
    }

    if (!this.configService.isRedisConfigured()) {
      this.logger.warn({
        message: 'Redis not configured — subscriber disabled',
      });
      return;
    }

    try {
      // TASK-1184 W1 — the `pubsub` role from the one connection spec.
      const spec = this.configService.getRedisConnectionSpec();
      this.subscriber = createRedisClient(spec, 'pubsub', {
        connectionName: 'hope-stt-transcription-subscriber',
        overrides: {
          retryStrategy: (times) => {
            const delayMs = Math.min(times * 200, MAX_RECONNECT_DELAY_MS);
            this.logger.warn({
              message: 'Redis subscriber reconnecting',
              attempt: times,
              delayMs,
              channels: this.channels.size,
            });
            return delayMs;
          },
          autoResubscribe: false, // resubscribeChannels() does it, from the channels that still have observers
          enableReadyCheck: true,
          lazyConnect: false,
        },
      });

      this.initialConnection = new Promise<void>((resolve) => {
        this.settleInitialConnection = () => {
          this.initialConnection = null;
          this.settleInitialConnection = null;
          resolve();
        };
      });

      this.subscriber.on('connect', () => {
        this.connected = true;
        this.settleInitialConnection?.();
        this.logger.log({
          message: 'Redis subscriber connected',
          ...describeRedisTarget(spec),
        });
      });

      this.subscriber.on('ready', () => this.resubscribeChannels());

      this.subscriber.on('error', (error) => {
        if (error.message !== this.lastLoggedError) {
          this.lastLoggedError = error.message;
          this.logger.error({
            message: 'Redis subscriber error',
            error: error.message,
          });
        }
        this.connected = false;
      });

      this.subscriber.on('close', () => {
        this.connected = false;
        // Each failed reconnect closes too; only the first is news.
        if (this.outageStartedAt === null) {
          this.outageStartedAt = Date.now();
          this.logger.warn({ message: 'Redis subscriber connection closed', channels: this.channels.size });
        }
      });

      // Closed for good — release anyone still waiting for the first connection.
      this.subscriber.on('end', () => {
        this.settleInitialConnection?.();
      });

      // Dispatch incoming messages to the correct channel Subject
      this.subscriber.on('message', (channel: string, message: string) => {
        const subject = this.channels.get(channel);
        if (subject) {
          subject.next(message);
        }
      });
    } catch (error) {
      this.settleInitialConnection?.();
      this.logger.error({
        message: 'Failed to initialize Redis subscriber',
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Subscribe every channel that has an observer. Runs on each 'ready', when the new connection has
   * no subscriptions. A failure leaves the channels held for the next 'ready'.
   */
  private async resubscribeChannels(): Promise<void> {
    const outageMs = this.outageStartedAt === null ? null : Date.now() - this.outageStartedAt;
    this.outageStartedAt = null;
    this.lastLoggedError = null;
    const channels = [...this.channels.keys()];

    try {
      if (channels.length > 0) await this.subscriber?.subscribe(...channels);
      if (outageMs !== null) {
        this.logger.log({ message: 'Redis subscriber reconnected', outageMs, channels: channels.length });
      }
    } catch (error) {
      this.logger.error({
        message: 'Redis subscriber failed to resubscribe',
        channels: channels.length,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Disconnect and clean up all subscriptions.
   */
  private async disconnect(): Promise<void> {
    this.settleInitialConnection?.();
    // Complete all active subjects
    for (const [channel, subject] of this.channels.entries()) {
      subject.complete();
      this.channels.delete(channel);
    }
    this.refCounts.clear();

    if (this.subscriber) {
      try {
        // A QUIT sent while Redis is down would wait for a connection that may never come.
        if (this.connected) await this.subscriber.quit();
        else this.subscriber.disconnect();
      } catch (error) {
        this.logger.warn({
          message: 'Error disconnecting Redis subscriber',
          error: error instanceof Error ? error.message : String(error),
        });
      }
      this.subscriber = null;
      this.connected = false;
    }
  }

  /**
   * Subscribe to a Redis channel.
   *
   * Returns a Promise that resolves to an Observable emitting each message
   * published to that channel. The Promise resolves only after the Redis
   * SUBSCRIBE command completes, ensuring no events are missed.
   *
   * Multiple callers can subscribe to the same channel — they share
   * the underlying Redis subscription. When the last observer unsubscribes,
   * the Redis subscription is removed.
   *
   * A call made while the FIRST connection is still being established waits for it (bounded
   * by `INITIAL_CONNECT_WAIT_MS`) instead of being refused — otherwise every `onModuleInit`
   * subscriber that runs before ioredis emits 'connect' silently loses its channel for the
   * process lifetime.
   *
   * While Redis is down the call does not wait: the channel is held and subscribed on reconnect, and
   * its observers receive what is published from then on. Only a service with no Redis at all answers
   * with a completed Observable, unless `ifDisconnected: 'complete'` asks for that during an outage too.
   *
   * @param channel - Redis channel name (e.g. "stt:transcription:{jobId}")
   * @param options.ifDisconnected - 'complete' for a caller that cannot wait out an outage, such as a
   *   request waiting for a reply
   * @returns Promise resolving to Observable that emits raw JSON message strings
   */
  async subscribeToChannel(channel: string, options?: { ifDisconnected?: 'hold' | 'complete' }): Promise<Observable<string>> {
    if (this.subscriber && !this.connected && this.initialConnection) {
      await this.waitForInitialConnection(this.initialConnection);
    }

    if (!this.subscriber || (!this.connected && options?.ifDisconnected === 'complete')) {
      this.logger.warn({
        message: 'Cannot subscribe — Redis subscriber not connected',
        channel,
      });
      // Return an Observable that completes immediately
      return new Observable((subscriber) => {
        subscriber.complete();
      });
    }

    // Create a new Subject for this channel if it doesn't exist
    if (!this.channels.has(channel)) {
      const subject = new Subject<string>();
      this.channels.set(channel, subject);
      this.refCounts.set(channel, 0);

      // Subscribe at the Redis level — await to ensure no events are missed
      try {
        if (this.connected) {
          await this.subscriber.subscribe(channel);
          this.logger.log({
            message: 'Subscribed to Redis channel',
            channel,
          });
        } else {
          this.logger.warn({
            message: 'Redis subscriber not connected — channel held until it reconnects',
            channel,
          });
        }
      } catch (error) {
        this.logger.error({
          message: 'Failed to subscribe to Redis channel',
          channel,
          error: error instanceof Error ? error.message : String(error),
        });
        this.channels.delete(channel);
        this.refCounts.delete(channel);
        subject.error(error);
        throw error;
      }
    }

    // Increment reference count
    const currentCount = this.refCounts.get(channel) ?? 0;
    this.refCounts.set(channel, currentCount + 1);

    const subject = this.channels.get(channel)!;

    // Return an Observable that decrements refCount on unsubscribe
    return subject.asObservable().pipe(
      finalize(() => {
        this.decrementAndCleanup(channel);
      }),
    );
  }

  private async waitForInitialConnection(initialConnection: Promise<void>): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        initialConnection,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, INITIAL_CONNECT_WAIT_MS);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Explicitly unsubscribe from a channel.
   * Completes all observers and removes the Redis subscription.
   */
  unsubscribeFromChannel(channel: string): void {
    const subject = this.channels.get(channel);
    if (subject) {
      subject.complete();
      this.channels.delete(channel);
      this.refCounts.delete(channel);

      if (this.subscriber && this.connected) {
        this.subscriber.unsubscribe(channel).catch((error) => {
          this.logger.warn({
            message: 'Error unsubscribing from Redis channel',
            channel,
            error: error instanceof Error ? error.message : String(error),
          });
        });
      }

      this.logger.log({
        message: 'Unsubscribed from Redis channel',
        channel,
      });
    }
  }

  /**
   * Check if the subscriber is connected and available.
   */
  isConnected(): boolean {
    return this.connected && this.subscriber !== null;
  }

  /**
   * Decrement reference count for a channel. If count reaches 0,
   * unsubscribe from Redis and clean up the Subject.
   */
  private decrementAndCleanup(channel: string): void {
    const count = this.refCounts.get(channel) ?? 0;
    const newCount = Math.max(0, count - 1);

    if (newCount === 0) {
      this.unsubscribeFromChannel(channel);
    } else {
      this.refCounts.set(channel, newCount);
    }
  }
}

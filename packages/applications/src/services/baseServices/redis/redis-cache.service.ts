import { Injectable, Logger, OnModuleInit, OnApplicationShutdown, Inject, Optional } from '@nestjs/common';
import Redis from 'ioredis';
import { createRedisClient, isRedisCommandTimeout } from './connection/redis-client.factory';
import { describeRedisTarget } from './connection/redis-connection-spec';
import { scanKeys, type ScanCapable } from './connection/redis-scan';
import { keyHashSlot } from './connection/redis-slot';
import { IConfigService } from '../_meta/config';

/**
 * Interface for Redis cache operations
 */
export interface IRedisCacheService {
  /**
   * Get a value from cache
   * @param key - Cache key
   * @returns Cached value or null if not found
   */
  get(key: string): Promise<string | null>;

  /**
   * TASK-1184 W8 E6 — a STRICT read, for records an authorization decision rests on (the
   * stream-session owner binding). `null` means the key was read and is absent; a store outage
   * (client not connected, a failed command, a `LOADING` reply, retries exhausted) THROWS
   * {@link CacheStoreUnavailableError} instead of reading as a miss. `get()` stays fail-soft.
   */
  getStrict(key: string): Promise<string | null>;

  /**
   * Set a value in cache with optional TTL
   * @param key - Cache key
   * @param value - Value to cache
   * @param ttlSeconds - Time to live in seconds (optional)
   */
  set(key: string, value: string, ttlSeconds?: number): Promise<void>;

  /**
   * Set a value in cache with TTL (setex)
   * @param key - Cache key
   * @param ttlSeconds - Time to live in seconds
   * @param value - Value to cache
   */
  setex(key: string, ttlSeconds: number, value: string): Promise<void>;

  /**
   * Delete a key from cache
   * @param key - Cache key
   */
  del(key: string): Promise<void>;

  /**
   * Delete multiple keys from cache
   * @param keys - Array of cache keys
   */
  delMany(keys: string[]): Promise<void>;

  /**
   * Find keys matching a pattern.
   *
   * TASK-1184 W5b (OD-6, OD-29): walks SCAN on every master, exactly like
   * {@link scan} — it no longer sends `KEYS`, which blocked the server and,
   * on a Cluster, saw one node only. Kept as an alias so existing callers
   * stay unchanged.
   *
   * @param pattern - Key pattern (supports * wildcard)
   * @returns Array of matching keys
   */
  keys(pattern: string): Promise<string[]>;

  /**
   * Iteratively scan keys matching a pattern using non-blocking SCAN.
   *
   * Unlike {@link keys}, this does NOT block the Redis server: it walks
   * the keyspace in `count`-sized chunks via the cursor protocol (returns
   * once cursor wraps back to `0`). Drop-in shape-compatible replacement
   * for hot-path uses of `keys()`.
   *
   * @param pattern - Key pattern (supports * wildcard)
   * @param options - `count` is a Redis hint for the per-iteration batch
   *                  size (default `200`). The server may return more or
   *                  fewer items per round-trip; the total walks the
   *                  whole keyspace regardless.
   * @returns Array of matching keys
   */
  scan(pattern: string, options?: { count?: number }): Promise<string[]>;

  /**
   * Check if a key exists
   * @param key - Cache key
   * @returns true if key exists
   */
  exists(key: string): Promise<boolean>;

  /**
   * Publish a message to a channel
   * @param channel - Channel name
   * @param message - Message to publish
   */
  publish(channel: string, message: string): Promise<void>;

  /**
   * Push a value to the head of a Redis list (LPUSH)
   * @param key - List key
   * @param value - Value to push
   * @returns Number of elements in the list after push, or 0 if not connected
   */
  lpush(key: string, value: string): Promise<number>;

  /**
   * Push a value to the tail of a Redis list (RPUSH)
   * @param key - List key
   * @param value - Value to push
   * @returns Number of elements in the list after push, or 0 if not connected
   */
  rpush(key: string, value: string): Promise<number>;

  /**
   * Set a field in a Redis hash (HSET)
   * @param key - Hash key
   * @param field - Field name within the hash
   * @param value - Value to set
   */
  hset(key: string, field: string, value: string): Promise<void>;

  /**
   * Length of a Redis list (LLEN). TASK-1170: the `stt_batch` queue depth.
   * @returns The length (0 for a missing key), or `null` when Redis is unavailable or the call
   *          failed — an outage must not read as an empty list.
   */
  llen(key: string): Promise<number | null>;

  /**
   * A slice of a Redis list (LRANGE, inclusive bounds).
   * @returns The elements (empty if missing, not connected, or the call failed)
   */
  lrange(key: string, start: number, stop: number): Promise<string[]>;

  /**
   * Several fields of a Redis hash in one call (HMGET).
   * @returns One value per field, in order; `null` for a missing field, and all-`null` when
   *          Redis is unavailable or the call failed. No call is made for an empty field list.
   */
  hmget(key: string, fields: string[]): Promise<(string | null)[]>;

  /**
   * Add a member to a Redis set (SADD). Idempotent — re-adding an existing
   * member is a no-op.
   * @param key - Set key
   * @param member - Member to add
   * @returns Number of members added (0 if already present or not connected)
   */
  sadd(key: string, member: string): Promise<number>;

  /**
   * Remove a member from a Redis set (SREM).
   * @param key - Set key
   * @param member - Member to remove
   * @returns Number of members removed (0 if absent or not connected)
   */
  srem(key: string, member: string): Promise<number>;

  /**
   * Read all members of a Redis set (SMEMBERS).
   * @param key - Set key
   * @returns Array of members (empty if missing or not connected)
   */
  smembers(key: string): Promise<string[]>;

  /**
   * Increment a key's integer value by 1 (INCR)
   * @param key - Cache key
   * @returns The value after increment, or 0 if not connected
   */
  incr(key: string): Promise<number>;

  /**
   * Set a timeout on a key in seconds (EXPIRE)
   * @param key - Cache key
   * @param ttlSeconds - Time to live in seconds
   * @returns true if the timeout was set, false otherwise
   */
  expire(key: string, ttlSeconds: number): Promise<boolean>;

  /**
   * Execute a Lua script atomically (Redis EVAL).
   *
   * Used by `RefreshTokenService.consume()` to
   * collapse the GET / DEL / DEL / SETEX flip into a single atomic
   * operation. Redis serialises Lua scripts so two concurrent invocations
   * race-replay each other deterministically — exactly one observes the
   * active row, the other sees the post-DEL state.
   *
   * No `script-load` / `evalsha` caching: refresh-token consumes are
   * low-frequency and the script body is small, so the extra round-trip
   * to script-load doesn't pay off relative to the simpler API.
   *
   * @param script   Lua source.
   * @param numKeys  Number of `KEYS[]` entries; remaining args populate `ARGV[]`.
   * @param args     Keys followed by argv values, in the order Redis expects.
   * @returns        Whatever the script's `return` evaluates to (string,
   *                 number, array, or null when the script returns nil /
   *                 false / when Redis is unavailable).
   */
  eval(script: string, numKeys: number, ...args: (string | number)[]): Promise<unknown>;

  /**
   * Check if Redis is connected and available
   */
  isConnected(): boolean;

  /**
   * TASK-1184 W8 F7 — one `PING` on the cache connection: `true` on a reply, `false` when not
   * connected (nothing is sent) or the command failed. Never throws. A timed-out `PING` also
   * recycles the dead link (see {@link CacheStoreUnavailableError} `command_timeout`). Optional on the
   * interface only so existing narrow doubles stay valid; {@link RedisCacheService} always has it.
   */
  ping?(): Promise<boolean>;
}

export const IRedisCacheService = Symbol('IRedisCacheService');

/**
 * TASK-1184 W8 E6 — thrown by {@link IRedisCacheService.getStrict} when the store could not answer.
 * It carries no key (a key can be a session id) and no upstream message, so it is safe to log or map
 * straight to a retryable response. Callers map it to 503 + `Retry-After` (HTTP) or 1013 (WS).
 */
export class CacheStoreUnavailableError extends Error {
  override readonly name = 'CacheStoreUnavailableError';

  /** `command_timeout` (TASK-1184 W8 F7): the command's deadline elapsed — a dead link that never closed. */
  constructor(readonly reason: 'not_connected' | 'command_failed' | 'command_timeout') {
    super(`Cache store unavailable (${reason})`);
  }
}

/** Recognise {@link CacheStoreUnavailableError} by name too, so a second module copy still matches. */
export function isCacheStoreUnavailableError(error: unknown): error is CacheStoreUnavailableError {
  return error instanceof CacheStoreUnavailableError || (error instanceof Error && error.name === 'CacheStoreUnavailableError');
}

/**
 * TASK-1184 W2e (OD-W7-19) — the cache client's per-attempt connect timeout. A transport bound, not
 * tuning: ioredis' 10 s default outlived the STT resume grace after a Redis restart (E-4).
 */
export const CACHE_CONNECT_TIMEOUT_MS = 2_000;

/**
 * Redis Cache Service
 *
 * Provides caching operations using Redis with automatic connection management
 * and graceful fallback when Redis is unavailable.
 *
 * @example
 * ```typescript
 * // Inject the service
 * constructor(
 *   @Inject(IRedisCacheService) private readonly cache: IRedisCacheService
 * ) {}
 *
 * // Use caching
 * const cached = await this.cache.get('my-key');
 * if (!cached) {
 *   const data = await this.fetchData();
 *   await this.cache.setex('my-key', 300, JSON.stringify(data));
 * }
 * ```
 */
@Injectable()
export class RedisCacheService implements IRedisCacheService, OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(RedisCacheService.name);
  private redis: Redis | null = null;
  private connected = false;
  private reconnecting = false;

  constructor(@Optional() @Inject(IConfigService) private readonly configService?: IConfigService) {
    this.logger.log({
      message: 'Service created',
      service: RedisCacheService.name,
    });
  }

  async onModuleInit(): Promise<void> {
    await this.connect();
  }

  /**
   * Close the connection only once the HTTP server has stopped (TASK-1117).
   *
   * Nest runs every `onModuleDestroy` BEFORE it closes the HTTP server, and
   * `GracefulShutdownService` keeps serving for `shutdown.drainDelayMs` inside
   * that phase. Quitting there made every request in the drain window hit a
   * closed cache: writes became silent no-ops and reads returned null, so the
   * service-token exchange answered 200 for a token it had never stored.
   */
  async onApplicationShutdown(): Promise<void> {
    await this.disconnect();
  }

  /**
   * Connect to Redis
   */
  private async connect(): Promise<void> {
    if (!this.configService) {
      this.logger.warn({
        message: 'ConfigService not available',
        status: 'cache_disabled',
      });
      return;
    }

    if (!this.configService.isRedisConfigured()) {
      this.logger.warn({
        message: 'Redis not configured',
        status: 'cache_disabled',
      });
      return;
    }

    try {
      // TASK-1184 W1 — built by the `command` role factory from the one connection spec.
      // TASK-1184 W2d (E-4 §6.2) — with the role's own reconnect: ioredis' capped backoff, which
      // never gives up. A `retryStrategy` returning `null` (this used to stop after 3 retries) ends
      // the client for good, and every stream ticket read through it was then "invalid" (4401)
      // until the pod restarted.
      const spec = this.configService.getRedisConnectionSpec();
      const target = describeRedisTarget(spec);

      this.redis = createRedisClient(spec, 'command', {
        connectionName: 'hope-cache',
        // TASK-1184 W2e (OD-W7-19) — a short connect timeout: after a Redis restart, a connect
        // attempt still hanging on ioredis' 10 s default kept stream tickets unreadable until the
        // STT resume grace ran out (E-4). With 2 s the next attempt starts promptly.
        overrides: { lazyConnect: false, connectTimeout: CACHE_CONNECT_TIMEOUT_MS },
      });

      this.redis.on('ready', () => {
        this.connected = true;
        this.reconnecting = false;
      });

      this.redis.on('connect', () => {
        this.connected = true;
        this.reconnecting = false;
        this.logger.log({
          message: 'Connected to Redis',
          ...target,
        });
      });

      // TASK-1184 lab E-13 F-E13-8 — an `error` is logged, not treated as a disconnect. A Cluster
      // client reports trouble it recovers from by itself (a failed slot refresh, a node of a new
      // Cluster not up yet) as `error` while it stays `ready`, and emits no second `ready`: marking
      // it disconnected here latched the cache unavailable for the life of the pod (every stream
      // handshake 1013, every owner read 503). A real drop always emits `close`, handled below.
      this.redis.on('error', (error) => {
        this.logger.error({
          message: 'Redis error',
          error: error.message,
        });
      });

      this.redis.on('close', () => {
        this.connected = false;
        this.logger.warn({
          message: 'Redis connection closed',
        });
      });

      this.redis.on('reconnecting', () => {
        this.reconnecting = true;
        this.logger.log({
          message: 'Reconnecting to Redis',
        });
      });

      // Wait for connection
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
          reject(new Error('Redis connection timeout'));
        }, 5000);

        this.redis!.once('ready', () => {
          clearTimeout(timeout);
          resolve();
        });

        this.redis!.once('error', (err) => {
          clearTimeout(timeout);
          reject(err);
        });
      });
    } catch (error) {
      // W2d — NOT dropped: the client keeps reconnecting, and the `ready` listener above brings the
      // cache back the moment Redis is up. Dropping it disabled the cache until a restart.
      this.logger.error({
        message: 'Redis not reachable yet — the cache serves once it connects',
        error: error instanceof Error ? error.message : String(error),
      });
      this.connected = false;
    }
  }

  /**
   * Disconnect from Redis
   */
  private async disconnect(): Promise<void> {
    if (this.redis) {
      try {
        await this.redis.quit();
        this.logger.log({
          message: 'Disconnected from Redis',
        });
      } catch (error) {
        this.logger.error({
          message: 'Error disconnecting from Redis',
          error: error instanceof Error ? error.message : String(error),
        });
      } finally {
        this.redis = null;
        this.connected = false;
      }
    }
  }

  /**
   * Check if Redis is connected
   */
  isConnected(): boolean {
    return this.connected && this.redis !== null;
  }

  /**
   * Get a value from cache
   */
  async get(key: string): Promise<string | null> {
    if (!this.isConnected()) {
      return null;
    }

    try {
      return await this.redis!.get(key);
    } catch (error) {
      this.noteCommandError(error);
      this.logger.error({
        message: 'Failed to get key',
        key,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  /**
   * TASK-1184 W8 E6 — strict get: an outage throws {@link CacheStoreUnavailableError}, a miss is `null`.
   */
  async getStrict(key: string): Promise<string | null> {
    if (!this.isConnected()) {
      throw new CacheStoreUnavailableError('not_connected');
    }
    try {
      return await this.redis!.get(key);
    } catch (error) {
      this.logger.warn({
        message: 'Strict read failed — store unavailable',
        error: error instanceof Error ? error.message : String(error),
      });
      if (isRedisCommandTimeout(error)) {
        this.recycleDeadLink();
        throw new CacheStoreUnavailableError('command_timeout');
      }
      throw new CacheStoreUnavailableError('command_failed');
    }
  }

  /**
   * TASK-1184 W8 F7 — readiness probe: one `PING`, `false` instead of throwing.
   */
  async ping(): Promise<boolean> {
    if (!this.isConnected()) return false;
    try {
      await this.redis!.ping();
      return true;
    } catch (error) {
      if (isRedisCommandTimeout(error)) this.recycleDeadLink();
      return false;
    }
  }

  /**
   * TASK-1184 W8 F7 (OD-W7-45, lab E-8) — a command's deadline elapsed while the client still held a
   * socket: on a network partition packets are dropped and the socket never closes, so ioredis keeps
   * reporting `ready` and every later command would wait out its own deadline too. Treat the link as
   * dead: stop reporting connected (the fail-soft reads short-circuit, the stream-ticket store probe
   * answers "unavailable" → WS 1013, strict reads fail fast) and drop the socket so ioredis' own
   * reconnect (2 s connect timeout, capped backoff) takes over; its `ready` restores the cache.
   */
  /** Fail-soft paths swallow the error, but a timed-out command still means the link is dead. */
  private noteCommandError(error: unknown): void {
    if (isRedisCommandTimeout(error)) this.recycleDeadLink();
  }

  private recycleDeadLink(): void {
    if (!this.redis || !this.connected) return;
    this.connected = false;
    this.logger.warn({ message: 'Redis command timed out — treating the link as dead and reconnecting' });
    this.redis.disconnect(true);
  }

  /**
   * Set a value in cache
   */
  async set(key: string, value: string, ttlSeconds?: number): Promise<void> {
    if (!this.isConnected()) {
      return;
    }

    try {
      if (ttlSeconds) {
        await this.redis!.setex(key, ttlSeconds, value);
      } else {
        await this.redis!.set(key, value);
      }
    } catch (error) {
      this.noteCommandError(error);
      this.logger.error({
        message: 'Failed to set key',
        key,
        ttlSeconds,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Set a value with TTL
   */
  async setex(key: string, ttlSeconds: number, value: string): Promise<void> {
    if (!this.isConnected()) {
      return;
    }

    try {
      await this.redis!.setex(key, ttlSeconds, value);
    } catch (error) {
      this.noteCommandError(error);
      this.logger.error({
        message: 'Failed to setex key',
        key,
        ttlSeconds,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Delete a key
   */
  async del(key: string): Promise<void> {
    if (!this.isConnected()) {
      return;
    }

    try {
      await this.redis!.del(key);
    } catch (error) {
      this.noteCommandError(error);
      this.logger.error({
        message: 'Failed to delete key',
        key,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Delete multiple keys
   */
  async delMany(keys: string[]): Promise<void> {
    if (!this.isConnected() || keys.length === 0) {
      return;
    }

    try {
      // TASK-1184 W5b — one DEL per Cluster slot: a single DEL over keys in two slots is a
      // CROSSSLOT error on a Cluster (and is refused client-side by the factory guard).
      const bySlot = new Map<number, string[]>();
      for (const key of keys) {
        const slot = keyHashSlot(key);
        const group = bySlot.get(slot);
        if (group) group.push(key);
        else bySlot.set(slot, [key]);
      }
      await Promise.all([...bySlot.values()].map((group) => this.redis!.del(...group)));
    } catch (error) {
      this.noteCommandError(error);
      this.logger.error({
        message: 'Failed to delete keys',
        keyCount: keys.length,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Find keys matching a pattern (KEYS — O(N), blocking).
   *
   * See the interface TSDoc: prefer {@link scan} for production paths.
   */
  async keys(pattern: string): Promise<string[]> {
    if (!this.isConnected()) {
      return [];
    }

    try {
      return await scanKeys(this.redis! as unknown as ScanCapable, pattern);
    } catch (error) {
      this.noteCommandError(error);
      this.logger.error({
        message: 'Failed to find keys with pattern',
        pattern,
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  }

  /**
   * Iteratively scan keys matching a pattern using non-blocking SCAN.
   *
   * Walks the keyspace via the cursor protocol until cursor wraps to
   * `'0'`. Returns the union of all matched keys, de-duplicated by Redis
   * server semantics (SCAN may return the same key in multiple
   * iterations across rehashes; the result is de-duplicated). On a
   * Cluster every master is walked (TASK-1184 W5b).
   */
  async scan(pattern: string, options?: { count?: number }): Promise<string[]> {
    if (!this.isConnected()) {
      return [];
    }

    try {
      // TASK-1184 W5b — on a Cluster the cursor walk runs on EVERY master (W1 `scanKeys`).
      return await scanKeys(this.redis! as unknown as ScanCapable, pattern, { count: options?.count ?? 200 });
    } catch (error) {
      this.noteCommandError(error);
      this.logger.error({
        message: 'Failed to scan keys with pattern',
        pattern,
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  }

  /**
   * Check if a key exists
   */
  async exists(key: string): Promise<boolean> {
    if (!this.isConnected()) {
      return false;
    }

    try {
      const result = await this.redis!.exists(key);
      return result === 1;
    } catch (error) {
      this.noteCommandError(error);
      this.logger.error({
        message: 'Failed to check existence of key',
        key,
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }

  /**
   * Publish a message to a channel
   */
  async publish(channel: string, message: string): Promise<void> {
    if (!this.isConnected()) {
      return;
    }

    try {
      await this.redis!.publish(channel, message);
    } catch (error) {
      this.noteCommandError(error);
      this.logger.error({
        message: 'Failed to publish to channel',
        channel,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Push a value to the head of a Redis list (LPUSH)
   *
   * Used for enqueueing messages into Dramatiq task queues.
   * Dramatiq workers consume from Redis lists via BRPOP.
   */
  async lpush(key: string, value: string): Promise<number> {
    if (!this.isConnected()) {
      return 0;
    }

    try {
      return await this.redis!.lpush(key, value);
    } catch (error) {
      this.noteCommandError(error);
      this.logger.error({
        message: 'Failed to lpush to list',
        key,
        error: error instanceof Error ? error.message : String(error),
      });
      return 0;
    }
  }

  /**
   * Push a value to the tail of a Redis list (RPUSH)
   *
   * Used for Dramatiq message dispatch: the message ID is RPUSHed
   * to the queue list while the payload is stored in a hash.
   */
  async rpush(key: string, value: string): Promise<number> {
    if (!this.isConnected()) {
      return 0;
    }

    try {
      return await this.redis!.rpush(key, value);
    } catch (error) {
      this.noteCommandError(error);
      this.logger.error({
        message: 'Failed to rpush to list',
        key,
        error: error instanceof Error ? error.message : String(error),
      });
      return 0;
    }
  }

  /**
   * Increment a key's integer value by 1 (INCR)
   *
   * Used for rate limiting counters. Returns the value after increment.
   * If the key does not exist, it is set to 0 before performing the increment.
   */
  async incr(key: string): Promise<number> {
    if (!this.isConnected()) {
      return 0;
    }

    try {
      return await this.redis!.incr(key);
    } catch (error) {
      this.noteCommandError(error);
      this.logger.error({
        message: 'Failed to increment key',
        key,
        error: error instanceof Error ? error.message : String(error),
      });
      return 0;
    }
  }

  /**
   * Set a timeout on a key in seconds (EXPIRE)
   *
   * Used alongside INCR for sliding-window rate limiting.
   */
  async expire(key: string, ttlSeconds: number): Promise<boolean> {
    if (!this.isConnected()) {
      return false;
    }

    try {
      const result = await this.redis!.expire(key, ttlSeconds);
      return result === 1;
    } catch (error) {
      this.noteCommandError(error);
      this.logger.error({
        message: 'Failed to set expiry on key',
        key,
        ttlSeconds,
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }

  /**
   * Execute a Lua script atomically against Redis.
   *
   * See interface TSDoc. Returns `null` when
   * Redis is unavailable (graceful degradation, mirroring the rest of
   * this service) — callers must treat `null` as "missing record".
   */
  async eval(script: string, numKeys: number, ...args: (string | number)[]): Promise<unknown> {
    if (!this.isConnected()) {
      return null;
    }

    try {
      // ioredis types the variadic eval as `(script, numKeys, ...keysAndArgs)`.
      // `as never` defeats the union-of-overloads issue without weakening
      // the public surface we expose to consumers.
      return await this.redis!.eval(script, numKeys, ...(args as never[]));
    } catch (error) {
      this.noteCommandError(error);
      this.logger.error({
        message: 'Failed to eval Lua script',
        scriptPrefix: script.slice(0, 60),
        numKeys,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  /**
   * Set a field in a Redis hash (HSET)
   *
   * Used for Dramatiq message dispatch: the message payload is stored
   * in a hash keyed by message ID (e.g. dramatiq:stt_batch.msgs).
   */
  async hset(key: string, field: string, value: string): Promise<void> {
    if (!this.isConnected()) {
      return;
    }

    try {
      await this.redis!.hset(key, field, value);
    } catch (error) {
      this.noteCommandError(error);
      this.logger.error({
        message: 'Failed to hset in hash',
        key,
        field,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Length of a Redis list (LLEN). `null` = unknown (not connected, or the call failed).
   */
  async llen(key: string): Promise<number | null> {
    if (!this.isConnected()) {
      return null;
    }

    try {
      return await this.redis!.llen(key);
    } catch (error) {
      this.noteCommandError(error);
      this.logger.error({
        message: 'Failed to llen list',
        key,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  /**
   * A slice of a Redis list (LRANGE, inclusive bounds).
   */
  async lrange(key: string, start: number, stop: number): Promise<string[]> {
    if (!this.isConnected()) {
      return [];
    }

    try {
      return await this.redis!.lrange(key, start, stop);
    } catch (error) {
      this.noteCommandError(error);
      this.logger.error({
        message: 'Failed to lrange list',
        key,
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  }

  /**
   * Several fields of a Redis hash (HMGET), one value per field in order.
   */
  async hmget(key: string, fields: string[]): Promise<(string | null)[]> {
    if (fields.length === 0) {
      return [];
    }
    if (!this.isConnected()) {
      return fields.map(() => null);
    }

    try {
      return await this.redis!.hmget(key, ...fields);
    } catch (error) {
      this.noteCommandError(error);
      this.logger.error({
        message: 'Failed to hmget from hash',
        key,
        fieldCount: fields.length,
        error: error instanceof Error ? error.message : String(error),
      });
      return fields.map(() => null);
    }
  }

  /**
   * Add a member to a Redis set (SADD).
   *
   * Used to track the live cross-instance set of active consultations per
   * tenant (`live-doc:active:{tenantId}`) for the admin live console.
   */
  async sadd(key: string, member: string): Promise<number> {
    if (!this.isConnected()) {
      return 0;
    }

    try {
      return await this.redis!.sadd(key, member);
    } catch (error) {
      this.noteCommandError(error);
      this.logger.error({
        message: 'Failed to sadd to set',
        key,
        error: error instanceof Error ? error.message : String(error),
      });
      return 0;
    }
  }

  /**
   * Remove a member from a Redis set (SREM).
   */
  async srem(key: string, member: string): Promise<number> {
    if (!this.isConnected()) {
      return 0;
    }

    try {
      return await this.redis!.srem(key, member);
    } catch (error) {
      this.noteCommandError(error);
      this.logger.error({
        message: 'Failed to srem from set',
        key,
        error: error instanceof Error ? error.message : String(error),
      });
      return 0;
    }
  }

  /**
   * Read all members of a Redis set (SMEMBERS).
   */
  async smembers(key: string): Promise<string[]> {
    if (!this.isConnected()) {
      return [];
    }

    try {
      return await this.redis!.smembers(key);
    } catch (error) {
      this.noteCommandError(error);
      this.logger.error({
        message: 'Failed to read set members',
        key,
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  }
}

import Redis from 'ioredis';
import type { ClusterOptions, RedisOptions } from 'ioredis';
import type { RedisConnectionSpec } from './redis-connection-spec';
import { installSameSlotGuard } from './redis-slot';

/**
 * TASK-1184 W1 (OD-7, OD-9) — ONE client factory per Redis ROLE.
 *
 * Every gateway Redis connection is built here, from the one
 * {@link RedisConnectionSpec}, so a topology change (standalone → Sentinel →
 * Cluster) is a spec change and never a call-site change.
 *
 * | Role              | What it is for                         | Defaults                                                     |
 * |-------------------|----------------------------------------|--------------------------------------------------------------|
 * | `command`         | ordinary request/response commands     | finite per-request retries (3), ready check, {@link COMMAND_TIMEOUT_MS} per command |
 * | `audio-writer`    | the realtime audio XADD path (OD-9)    | ONE connection, order-preserving offline queue, BOUNDED via {@link isAudioWriterSaturated}, autopipelining OFF until E-2 |
 * | `blocking-reader` | XREAD / XREADGROUP BLOCK loops         | unlimited per-request retries + client-side `blockingTimeout` |
 * | `bullmq`          | BullMQ queues / QueueEvents            | `maxRetriesPerRequest: null`, no `keyPrefix` (see {@link bullmqConnection}) |
 * | `pubsub`          | SUBSCRIBE connections                  | unlimited per-request retries                                |
 *
 * Every role, every mode: `reconnectOnError` returns `2` on `READONLY`
 * (reconnect AND resend), which is how a client still holding a socket to a
 * demoted primary moves to the new one after a Sentinel failover.
 *
 * TASK-1184 W10b (F-E6-3) — every standalone/Sentinel client also reconnects FOREVER: a caller's
 * `retryStrategy` can no longer stop it ({@link reconnectForever}), and a client ioredis ended on
 * its own is revived ({@link installEndRevival}). Only the caller's `quit()` / `disconnect()` ends one.
 *
 * The returned client is typed `Redis`. In `cluster` mode it is an ioredis
 * `Cluster`, which shares the command surface. W5b (§5.2): in `cluster` mode the
 * factory installs {@link installSameSlotGuard}, so a multi-key command or Lua
 * call whose keys are not in one slot is refused client-side, naming its keys,
 * instead of failing with CROSSSLOT on a node.
 */

export type RedisRole = 'command' | 'audio-writer' | 'blocking-reader' | 'bullmq' | 'pubsub';

/** Client-side deadline for a blocking command with BLOCK 0 or no BLOCK (ioredis adds BLOCK + grace for finite blocks). */
export const DEFAULT_BLOCKING_TIMEOUT_MS = 30_000;
/** Commands the audio writer may hold (offline + in flight) before the bridge must shed (OD-9). */
export const DEFAULT_AUDIO_WRITER_MAX_QUEUED = 10_000;
/** Finite per-request retries for the `command` role. */
export const COMMAND_MAX_RETRIES_PER_REQUEST = 3;
/**
 * TASK-1184 W8 F7 (OD-W7-45, lab E-8) — the `command` role's per-command deadline (ioredis
 * `commandTimeout`). A transport bound, like the constants above, not tuning: on a network partition
 * the socket never closes, so without it a command waits forever (refresh-ticket hung 30 s, WS
 * upgrades ran into the SDK's 10 s connect timeout). A normal command on this role (GET/SET/EVAL of
 * a small script) answers in milliseconds, so 2.5 s is three orders of magnitude above its p99, while
 * two sequential handshake reads (ticket + owner binding) still fail inside the SDK's 10 s window.
 * Roles whose commands legitimately wait (blocking reads, subscriber, BullMQ, the audio writer) do
 * not get it; `WAITAOF` on a `command` connection sets its own, longer deadline (see `redis-waitaof`).
 */
export const COMMAND_TIMEOUT_MS = 2_500;

/** ioredis rejects a command whose `commandTimeout` elapsed with exactly this message. */
const COMMAND_TIMED_OUT_MESSAGE = 'Command timed out';

/** True for the rejection ioredis raises when a command's deadline elapsed (the link is presumed dead). */
export function isRedisCommandTimeout(error: unknown): boolean {
  return error instanceof Error && error.message === COMMAND_TIMED_OUT_MESSAGE;
}

/** Topology-owned options a caller can never override. */
const TOPOLOGY_KEYS = [
  'host',
  'port',
  'path',
  'password',
  'sentinels',
  'name',
  'role',
  'sentinelUsername',
  'sentinelPassword',
  'enableTLSForSentinelMode',
  'sentinelTLS',
  'tls',
  'natMap',
] as const;

export interface RedisRoleOptions {
  /** `CLIENT SETNAME`, for `CLIENT LIST` triage. */
  connectionName?: string;
  /** Per-site behaviour (lazyConnect, retryStrategy, autoResubscribe, …). Topology keys are ignored. */
  overrides?: Partial<RedisOptions>;
}

export interface AudioWriterOptions extends RedisRoleOptions {
  /** Off until experiment E-2 shows a gain (OD-9). */
  enableAutoPipelining?: boolean;
  /** Backlog bound, see {@link isAudioWriterSaturated}. */
  maxQueuedCommands?: number;
}

export interface AudioWriter {
  client: Redis;
  maxQueuedCommands: number;
}

/** `READONLY` = we are talking to a demoted primary: reconnect and resend (ioredis `2`). */
export function reconnectOnReadOnly(error: Error): boolean | 1 | 2 {
  return /^READONLY\b/i.test(error?.message ?? '') ? 2 : false;
}

function roleDefaults(role: RedisRole): Partial<RedisOptions> {
  switch (role) {
    case 'command':
      return { maxRetriesPerRequest: COMMAND_MAX_RETRIES_PER_REQUEST, enableReadyCheck: true, commandTimeout: COMMAND_TIMEOUT_MS };
    case 'audio-writer':
      // `null`: a transient blip queues the XADD on the FIFO offline queue and flushes IN ORDER on
      // reconnect (order-preserving at-least-once) instead of rejecting clinical speech. The bound
      // is enforced by the caller through `isAudioWriterSaturated`, never by dropping here.
      return { maxRetriesPerRequest: null, enableOfflineQueue: true, enableAutoPipelining: false };
    case 'blocking-reader':
      return { maxRetriesPerRequest: null, blockingTimeout: DEFAULT_BLOCKING_TIMEOUT_MS };
    case 'bullmq':
      return { maxRetriesPerRequest: null };
    case 'pubsub':
      return { maxRetriesPerRequest: null };
  }
}

function tlsOption(spec: RedisConnectionSpec): RedisOptions['tls'] {
  return spec.tls ? {} : undefined;
}

/** The per-node connection options of the spec (no role behaviour). */
function topologyOptions(spec: RedisConnectionSpec): Partial<RedisOptions> {
  const tls = tlsOption(spec);
  if (spec.mode === 'sentinel') {
    return compact({
      sentinels: spec.endpoints.map(({ host, port }) => ({ host, port })),
      name: spec.sentinelName,
      role: 'master' as const,
      password: spec.password,
      sentinelUsername: spec.sentinelUsername,
      sentinelPassword: spec.sentinelPassword,
      enableTLSForSentinelMode: spec.tls,
      tls,
      sentinelTLS: tls,
      natMap: spec.natMap,
      // Subscribe to +switch-master so a failover is acted on immediately, not on the next error.
      failoverDetector: true,
    });
  }
  const [node] = spec.endpoints;
  return compact({ host: node?.host, port: node?.port, password: spec.password, tls });
}

function withoutTopology(overrides: Partial<RedisOptions> | undefined): Partial<RedisOptions> {
  if (!overrides) return {};
  const out: Record<string, unknown> = { ...overrides };
  for (const key of TOPOLOGY_KEYS) delete out[key];
  return out as Partial<RedisOptions>;
}

function nodeOptions(spec: RedisConnectionSpec, role: RedisRole, options: RedisRoleOptions = {}): RedisOptions {
  const overrides = withoutTopology(options.overrides);
  return compact({
    ...roleDefaults(role),
    ...overrides,
    ...topologyOptions(spec),
    connectionName: options.connectionName ?? options.overrides?.connectionName,
    reconnectOnError: reconnectOnReadOnly,
    // Unset = ioredis' own capped backoff, which never gives up; a caller's strategy is wrapped so it cannot either.
    retryStrategy: overrides.retryStrategy ? reconnectForever(overrides.retryStrategy) : undefined,
    sentinelRetryStrategy:
      spec.mode === 'sentinel' && overrides.sentinelRetryStrategy ? reconnectForever(overrides.sentinelRetryStrategy) : undefined,
  }) as RedisOptions;
}

/**
 * The longest wait between two revival attempts, and the fallback when a caller's `retryStrategy`
 * gives up (ms). A transport bound like the constants above, not tuning: it keeps a revived client
 * inside the STT resume grace (E-4).
 */
export const RECONNECT_MAX_DELAY_MS = 2_000;

/** Capped exponential backoff: 50, 100, 200 … {@link RECONNECT_MAX_DELAY_MS}. Always a number. */
export function reconnectDelayMs(attempt: number): number {
  const exponent = Math.min(Math.max(attempt, 1) - 1, 10);
  return Math.min(50 * 2 ** exponent, RECONNECT_MAX_DELAY_MS);
}

/**
 * TASK-1184 W10b (F-E6-3) — a retry strategy that never gives up. ioredis ends a client for good
 * when its `retryStrategy` (or, while resolving through Sentinel, its `sentinelRetryStrategy`)
 * returns anything but a number. A caller's strategy still sets the delay; when it answers `null`
 * (or throws), the capped backoff is used instead.
 */
export function reconnectForever(strategy?: (times: number) => number | void | null): (times: number) => number {
  return (times: number) => {
    let delay: number | void | null = null;
    try {
      delay = strategy?.(times);
    } catch {
      delay = null;
    }
    return typeof delay === 'number' && Number.isFinite(delay) && delay >= 0 ? delay : reconnectDelayMs(times);
  };
}

function clusterOptions(spec: RedisConnectionSpec, redisOptions: RedisOptions): ClusterOptions {
  const { enableAutoPipelining, enableOfflineQueue, enableReadyCheck, ...perNode } = redisOptions;
  return compact({
    redisOptions: perNode,
    natMap: spec.natMap,
    // Under TLS keep the hostname: the certificate names the host, not its resolved IP.
    dnsLookup: spec.tls ? (address: string, callback: (err: Error | null, address: string) => void) => callback(null, address) : undefined,
    enableAutoPipelining,
    enableOfflineQueue,
    enableReadyCheck,
  }) as ClusterOptions;
}

function construct(spec: RedisConnectionSpec, options: RedisOptions): Redis {
  if (spec.mode === 'cluster') {
    const seeds = spec.endpoints.map(({ host, port }) => ({ host, port }));
    return installSameSlotGuard(new Redis.Cluster(seeds, clusterOptions(spec, options))) as unknown as Redis;
  }
  const client = new Redis(options);
  installEndRevival(client, reconnectForever(options.retryStrategy));
  return client;
}

interface RevivableClient {
  status?: string;
  on?(event: string, listener: () => void): unknown;
  connect(): Promise<void>;
  disconnect(reconnect?: boolean): void;
  quit(...args: unknown[]): Promise<unknown>;
}

/**
 * TASK-1184 W10b (F-E6-3, lab E-6 §6.3) — bring back a client that ioredis ENDED on its own.
 *
 * ioredis has one path to `end` that no retry strategy covers: when the connector itself rejects,
 * `Redis._connect` sets `end` and never reconnects. With Sentinel that happens on a failover:
 * `+switch-master` reaches the FailoverDetector of the previous connection while the reconnect is
 * still resolving the master, `connector.disconnect()` clears `connecting`, and the resolve throws
 * "Connection is closed." (`SentinelConnector.connect`). In E-6 the stream-ticket client of one
 * gateway stayed `end` for minutes, while the pod stayed Ready.
 *
 * So on `end` the client is reconnected after the retry delay, again and again, unless the CALLER
 * closed it (`quit()` / `disconnect()` — tracked here, because ioredis resets its own flag before
 * it ends). Nothing is sent while it is down: commands still reject at once in `end` and queue
 * offline while it reconnects, exactly as on any other reconnect.
 */
export function installEndRevival(client: Redis, retryDelay: (attempt: number) => number = reconnectDelayMs): void {
  const target = client as unknown as RevivableClient;
  // A narrow test double may not be an event emitter; then there is nothing to revive.
  if (typeof target.on !== 'function' || typeof target.connect !== 'function') return;
  let closedByCaller = false;
  let attempts = 0;
  let timer: NodeJS.Timeout | null = null;

  const disconnect = target.disconnect.bind(target);
  target.disconnect = (reconnect = false) => {
    if (!reconnect) closedByCaller = true;
    disconnect(reconnect);
  };
  const quit = target.quit.bind(target);
  target.quit = (...args: unknown[]) => {
    closedByCaller = true;
    return quit(...args);
  };
  const connect = target.connect.bind(target);
  target.connect = () => {
    closedByCaller = false;
    return connect();
  };

  target.on('ready', () => {
    attempts = 0;
  });
  target.on('end', () => {
    if (closedByCaller || timer) return;
    timer = setTimeout(() => {
      timer = null;
      if (closedByCaller || target.status !== 'end') return;
      // swallow-ok: a failed attempt ends the client again, and the next `end` schedules the next attempt.
      connect().catch(() => undefined);
    }, retryDelay(++attempts));
    timer.unref?.();
  });
}

/** Build a client for one role from the spec. */
export function createRedisClient(spec: RedisConnectionSpec, role: Exclude<RedisRole, 'audio-writer'>, options: RedisRoleOptions = {}): Redis {
  const client = construct(spec, nodeOptions(spec, role, options));
  if (role === 'command') {
    if (spec.mode === 'cluster') installClusterDeadLinkRecycle(client);
    else installDeadLinkRecycle(client);
  }
  return client;
}

interface RecyclableClient {
  status?: string;
  /** ioredis' current socket; replaced on every reconnect. */
  stream?: unknown;
  disconnect(reconnect?: boolean): void;
  sendCommand(...args: unknown[]): unknown;
}

/**
 * TASK-1184 (lab E-8 r3, 2026-11-24) — a `command`-role client drops its socket when a command's
 * deadline ({@link COMMAND_TIMEOUT_MS}) elapses, so ioredis reconnects at once. On a partition the
 * socket never closes; left alone, it waits out TCP's retransmit backoff after the network heals (the
 * session-state store's connection answered 96 s after the cache's, which recycles itself). Only while
 * `ready`, so concurrent timeouts on one dead link recycle it once. The caller still gets the rejection.
 *
 * F-E6-16 (lab E-6 r11) — only a command WRITTEN on the socket that is still current proves that
 * socket dead. One sent on an earlier socket (or queued while not `ready`) can time out after the
 * client has reconnected to the new primary; recycling then killed the healthy socket, and the
 * durability wait's commands (one round a second) kept doing so for 100–150 s after a VM stop.
 * A command is judged by its FIRST send: on `ready` ioredis replays its offline queue through
 * `sendCommand` with the same Command objects, and one whose deadline already passed rejects at once.
 */
export function installDeadLinkRecycle(client: Redis, onDeadLink?: () => void): void {
  const target = client as unknown as RecyclableClient;
  // Every ioredis client has `sendCommand`; a narrow test double may not, and then there is nothing to wrap.
  if (typeof target.sendCommand !== 'function') return;
  const send = target.sendCommand.bind(target);
  const seen = new WeakSet<object>();
  target.sendCommand = (...args: unknown[]) => {
    const command = args[0];
    const replay = typeof command === 'object' && command !== null && seen.has(command);
    if (typeof command === 'object' && command !== null) seen.add(command);
    const sentOn = !replay && target.status === 'ready' ? target.stream : undefined;
    const pending = send(...args);
    if (pending && typeof (pending as Promise<unknown>).catch === 'function') {
      (pending as Promise<unknown>).catch((error: unknown) => {
        if (isRedisCommandTimeout(error) && sentOn !== undefined && target.stream === sentOn && target.status === 'ready') {
          target.disconnect(true);
          onDeadLink?.();
        }
      });
    }
    return pending;
  };
}

interface RecyclableCluster {
  on(event: '+node', listener: (node: Redis) => void): unknown;
  refreshSlotsCache?(callback?: (err?: Error) => void): void;
}

/**
 * TASK-1184 lab E-13 r9 F-E13-16 — the Cluster form of {@link installDeadLinkRecycle}. A `Cluster`
 * has no socket of its own: each command runs on a per-node connection, so the recycle above never
 * fired. After a VM power-off a node connection kept its dead socket (no RST ever arrives) and
 * every command routed to it timed out for 15+ min, because ioredis re-reads the slot map only on
 * MOVED / ASK or a node error, and a silent node gives neither. Every node the Cluster adds gets the
 * recycle, and a dead link also re-reads the slot map — at most once per command deadline, since a
 * dead node times out every command routed to it.
 */
export function installClusterDeadLinkRecycle(client: Redis): void {
  const cluster = client as unknown as RecyclableCluster;
  if (typeof cluster.on !== 'function') return;
  let lastRefreshAt = Number.NEGATIVE_INFINITY;
  const refresh = () => {
    const now = Date.now();
    if (now - lastRefreshAt < COMMAND_TIMEOUT_MS) return;
    lastRefreshAt = now;
    // swallow-ok: a failed refresh is retried on the next dead link; ioredis coalesces concurrent refreshes.
    cluster.refreshSlotsCache?.(() => undefined);
  };
  cluster.on('+node', (node: Redis) => installDeadLinkRecycle(node, refresh));
}

/** The realtime audio writer: one connection, bounded backlog, autopipelining opt-in (OD-9). */
export function createAudioWriter(spec: RedisConnectionSpec, options: AudioWriterOptions = {}): AudioWriter {
  const maxQueuedCommands = options.maxQueuedCommands ?? DEFAULT_AUDIO_WRITER_MAX_QUEUED;
  if (!Number.isInteger(maxQueuedCommands) || maxQueuedCommands < 1) {
    throw new Error(`audio writer maxQueuedCommands must be a positive integer, got ${maxQueuedCommands}`);
  }
  const opts = nodeOptions(spec, 'audio-writer', options);
  opts.enableAutoPipelining = options.enableAutoPipelining ?? false;
  return { client: construct(spec, opts), maxQueuedCommands };
}

interface QueueView {
  offlineQueue?: { length: number };
  commandQueue?: { length: number };
}

/** Commands the writer holds: queued while disconnected + sent but unanswered. */
export function audioWriterBacklog(client: Redis): number {
  const view = client as unknown as QueueView;
  return (view.offlineQueue?.length ?? 0) + (view.commandQueue?.length ?? 0);
}

/** True when the backlog has reached the bound: the caller must shed explicitly, never queue silently (OD-9 / AC-6). */
export function isAudioWriterSaturated(writer: AudioWriter): boolean {
  return audioWriterBacklog(writer.client) >= writer.maxQueuedCommands;
}

/**
 * The BullMQ `connection`. Standalone and Sentinel: plain ioredis options, which
 * BullMQ duplicates per Queue/Worker/QueueEvents. Cluster: a `Cluster` instance,
 * because BullMQ cannot build one from options. No `keyPrefix` — BullMQ forbids it;
 * the braced per-queue `prefix` comes from `bullmqQueuePrefix` (W5b).
 */
export function bullmqConnection(spec: RedisConnectionSpec, options: RedisRoleOptions = {}): RedisOptions | Redis {
  const opts = nodeOptions(spec, 'bullmq', options);
  return spec.mode === 'cluster' ? construct(spec, opts) : opts;
}

function compact<T extends Record<string, unknown>>(value: T): T {
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value)) {
    if (v !== undefined) out[key] = v;
  }
  return out as T;
}

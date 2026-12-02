import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { type AsrCriticalTermFlag, criticalTermFlagsFromWire } from '@arcaai/types';
import Redis from 'ioredis';
import {
  audioWriterBacklog,
  COMMAND_TIMEOUT_MS,
  createAudioWriter,
  createRedisClient,
  type AudioWriter,
} from '../../baseServices/redis/connection/redis-client.factory';
import { ensureConsumerGroup, finiteBlockMs, isNoGroupError } from '../../baseServices/redis/connection/redis-blocking';
import type { RedisConnectionSpec } from '../../baseServices/redis/connection/redis-connection-spec';
import { keyHashSlot } from '../../baseServices/redis/connection/redis-slot';
import { aofProbeKeyFor, probeAndWaitAof, waitAofMet, type WaitAofTarget } from '../../baseServices/redis/connection/redis-waitaof';
import { hostname } from 'node:os';
import { Observable, Subject, finalize } from 'rxjs';
import { IConfigService } from '../../baseServices/_meta/config';
import { IAppSettingsService } from '../../baseServices/_meta/appSettings/IAppSettingsService';
import {
  TraceCarrier,
  injectTraceCarrier,
  traceCarrierFromFields,
  traceCarrierToArgs,
  withTraceContext,
} from '../../baseServices/observability/trace-propagation';
import { StreamSessionEcho, StreamingTranscriptMessage, StreamingServerMessage, StreamingStatusMessage } from './dto';
import { deriveSpeakerLabel, resolveSpeakerAttribution } from './speaker-label';
import { languageResolutionFromWire } from '../../../common/language';
import { metadataInForce } from './stream-metadata-timeline';
import type { SpeakerRoleDisplayLabels } from '../../settings-registry/descriptors/stt-capture-group.descriptors';
import {
  STT_AUDIO_DURABILITY_ALL_ONLINE_REPLICAS,
  type SttAudioDurabilityWaitAof,
} from '../../settings-registry/descriptors/stt-gateway.descriptors';
// TASK-985 M-03 — the gateway's Prometheus contract. Imported for the relay-lag and XADD-ack
// observations only; registration is idempotent and side-effect-free beyond the default register.
import {
  observeRelayLagFromEntryId,
  sttGatewayAudioDurabilityReplicasRequired,
  sttGatewayAudioWriterConnections,
  sttGatewayAudioXaddSeconds,
} from './stt-gateway.metrics';
import { SttStreamKeyResolver } from './stt-stream-keys';
import { audioWriterIndexFor, resolveAudioWriterTopology } from './stt-audio-writer-topology';

/**
 * TASK-1184 W2b — what a durability wait asks `WAITAOF` for. OD-W7-62: `numReplicas` may be
 * {@link STT_AUDIO_DURABILITY_ALL_ONLINE_REPLICAS}, resolved per primary at wait time.
 */
export type AudioDurabilityWait = SttAudioDurabilityWaitAof;

/**
 * TASK-1184 OD-W7-62 — replicas `online` in an `INFO replication` body: the `slaveN:` lines with
 * `state=online`. Throws on a non-string reply, so a malformed answer is an error, never a count.
 */
function countOnlineReplicas(info: unknown): number {
  if (typeof info !== 'string') throw new Error(`Unexpected INFO replication reply: ${JSON.stringify(info)}`);
  let online = 0;
  for (const line of info.split(/\r?\n/)) {
    if (/^slave\d+:/.test(line) && /[:,]state=online(?:,|$)/.test(line)) online++;
  }
  return online;
}

/**
 * The replica count one target's `WAITAOF` asks for. `all-online`: every replica online on THAT
 * primary now, at least 1 — read on the target's own connection, so it is the primary the wait
 * runs on. An `INFO` error rejects (the caller's unmet `error`); it never falls back to 1.
 */
async function replicasToWaitFor(target: WaitAofTarget, numReplicas: AudioDurabilityWait['numReplicas']): Promise<number> {
  if (numReplicas !== STT_AUDIO_DURABILITY_ALL_ONLINE_REPLICAS) return numReplicas;
  return Math.max(1, countOnlineReplicas(await target.call('INFO', 'replication')));
}

/**
 * TASK-1184 W2b — why a durability wait did not confirm the audio written before it:
 * - `short`: `WAITAOF` answered with fewer fsyncs than asked (its timeout passed);
 * - `error`: an error reply (`appendonly no`, a dropped connection);
 * - `reconnected`: the writer reconnected since the last wait — writes it resolved on the old
 *   connection can no longer be vouched for, the caller must have them replayed;
 * - `endpoint-mismatch`: the durability connection reached a different server than the writer;
 * - `topology`: Cluster mode, a written slot has no known primary (resharding / not ready);
 * - `not-connected`: no writer.
 */
export type AudioDurabilityUnmetReason = 'short' | 'error' | 'reconnected' | 'endpoint-mismatch' | 'topology' | 'not-connected';

/**
 * `metSessionIds` (Cluster mode, lab E-13 r6 F-E13-11): an unmet wait in which some primaries DID
 * confirm names the sessions whose audio is entirely on those primaries, so the caller acks them.
 * One shard that cannot confirm (its only replica lost) must not hold back every other shard.
 */
export type AudioDurabilityOutcome = { met: true } | { met: false; reason: AudioDurabilityUnmetReason; metSessionIds?: ReadonlySet<string> };

/** One probe + `WAITAOF`: the connection, a key in the probed slot, and the touched keys it covers. */
interface DurabilityTarget {
  target: WaitAofTarget;
  probeKey: string;
  keys: string[];
}

/** A Cluster audio key touched since the last met wait: the pool writer that wrote it and its session. */
interface TouchedAudioKey {
  writer: number;
  sessionId: string;
}

/** The slice of an ioredis `Cluster` the durability wait reads. */
interface ClusterView {
  slots: string[][];
  nodes(role: 'master'): Array<Redis & { options: { host?: string; port?: number } }>;
}

const isClusterClient = (client: unknown): client is ClusterView => typeof (client as { nodes?: unknown }).nodes === 'function';

/**
 * TASK-1184 lab E-13 F-E13-5 — re-read the slot map and node list of every Cluster client before a
 * `topology` miss is retried. ioredis refreshes them only on a MOVED / ASK or a node error, and the
 * durability client sends nothing while its view is stale: a primary that restarted on a new pod IP
 * WITHOUT a failover left the wait `topology` forever, holding every session's acks on the pod.
 * Errors are ignored here — the next interval tries again; ioredis coalesces concurrent refreshes.
 */
async function refreshClusterTopology(clients: unknown[]): Promise<void> {
  await Promise.all(
    clients.map(
      (client) =>
        new Promise<void>((resolve) => {
          const refresh = (client as { refreshSlotsCache?: (callback?: (err?: Error) => void) => void }).refreshSlotsCache;
          if (!isClusterClient(client) || typeof refresh !== 'function') return resolve();
          try {
            refresh.call(client, () => resolve());
          } catch {
            resolve();
          }
        }),
    ),
  );
}

const remoteEndpoint = (client: Redis | null): string | null => {
  const stream = (client as unknown as { stream?: { remoteAddress?: string; remotePort?: number } } | null)?.stream;
  return stream?.remoteAddress && stream.remotePort ? `${stream.remoteAddress}:${stream.remotePort}` : null;
};

/**
 * XREAD BLOCK window in milliseconds. 500 (down from
 * 2000) so a subscriber abort/unsubscribe is honored within ≤ 500 ms: the
 * abort flag is only observed between blocking reads.
 */
export const RESULT_STREAM_BLOCK_MS = 500;

/**
 * SINGLE source of truth for the audio-stream bound. This
 * bridge is the sole production writer of `stt:audio`, so this constant IS the
 * bound (the STT-v2 `streaming_audio_stream_maxlen` setting is kept equal to
 * it; that Python default only feeds the test-only `xadd_audio_frame`).
 */
export const AUDIO_STREAM_MAXLEN = 10000;

/**
 * Default consumer-group name for the `stt:result`
 * reader. The result stream is per-session, so the group name only has to
 * distinguish subscriber ROLES on it. The captions WS gateway passes a stable
 * role name (so a reconnect resumes from the group's Redis-owned cursor rather
 * than re-reading from `0-0`); other subscribers (e.g. LiveDocumentationService)
 * default to a per-subscription unique group so every subscriber still receives
 * EVERY result (fan-out preserved — a shared group would make them compete).
 */
export const RESULT_CONSUMER_GROUP_PREFIX = 'stt-bridge';

/** Options for {@link StreamingAudioBridgeService.subscribeToResults}. */
export interface SubscribeResultOptions {
  /**
   * Stable consumer-group name on `stt:result:{sessionId}`. Pass a role-stable
   * value (e.g. `'captions'`) to resume from the persisted group cursor across
   * a reconnect. Omit for a per-subscription unique group (read-all, fan-out).
   */
  consumerGroup?: string;
  /**
   * Consumer name within the group (default: generated per subscription).
   *
   * TASK-985 M-48 — pass a value STABLE PER SESSION (the WS gateway passes
   * `captions-{sessionId}`) and a re-subscription inherits the SAME pending-entries list, so
   * the initial `'0'` read recovers deterministically what the previous, now-dead reader had
   * taken but not acked. With a generated name the new consumer reads its own empty PEL and
   * goes live, and the old consumer's in-flight is reachable only by an XAUTOCLAIM at
   * {@link RESULT_CLAIM_MIN_IDLE_MS} — 30 s, which is LONGER than the 15 s resume grace
   * window, so those results were lost for the life of the session.
   *
   * A stable name is safe here precisely because the gateway keeps exactly ONE live reader per
   * session: a transient drop unsubscribes this subscription only (never
   * `unsubscribeFromResults`), so the only other consumer on the name is the dead one.
   */
  consumerName?: string;
  /**
   * TASK-985 M-48 — minimum idle (ms) for the ONE start-up XAUTOCLAIM.
   *
   * Defaults to {@link RESULT_CLAIM_MIN_IDLE_MS} (30 s), the right bound when the other
   * consumer might still be alive. The gateway passes **0** on the grace-window REBIND path,
   * where it already knows the previous reader is gone (it disconnected that reader itself) and
   * where waiting 30 s would outlive the session. Not a default, because a caller that has NOT
   * proven the other consumer dead must not steal its in-flight.
   */
  reclaimMinIdleMs?: number;
  /**
   * TASK-951 R2 (D-8) — the session's client-declared context + creation epoch,
   * attached VERBATIM to every transcript this subscription emits.
   *
   * Supplied by the caller that already holds the session binding (the WS
   * gateway reads it ONCE at attach), never re-read per message: the echo is a
   * property of the SESSION, so a Redis read per transcript would buy nothing
   * and cost one round trip per utterance. Omit it — as every non-caption
   * subscriber does — and transcripts are byte-identical to today.
   *
   * TASK-951 R2 (clarified) — its third member, `metadataSpans`, is the exception to
   * "read once": it is an ACCESSOR the gateway installs, called per transcript, because the
   * client's metadata changes DURING the session. It still costs no Redis round trip — the
   * gateway serves it from the in-memory timeline it maintains on the audio path.
   */
  sessionEcho?: StreamSessionEcho;
  /**
   * TASK-1100 AC-5 — the tenant's `consultation.speakerRoles.displayLabels`, resolved ONCE by the
   * subscriber (like {@link SubscribeResultOptions.sessionEcho}): the text a declared `speakerRole`
   * is shown as in `speakerLabel`. Omitted → the descriptor default (Doctor / Patient / Attendant /
   * Speaker).
   */
  speakerRoleDisplayLabels?: Readonly<SpeakerRoleDisplayLabels>;
  /**
   * TASK-1184 W3 (AC-1) — awaited before each XACK. The WS gateway hands in its latest write to the
   * shared resume ring, so a result is acknowledged in Redis only once the ring that would replay
   * it on another pod holds it. A rejection, or `false` (the gateway was fenced out), leaves the
   * entries PENDING for the pod that continues the session. Omitted ⇒ ack right after emit.
   */
  beforeAck?: () => Promise<boolean | void> | undefined;
  /**
   * TASK-1184 W3 — re-read this consumer's own pending list every this many ms (not only once at
   * start). During a hand-over two pods read under the same stable consumer name; an entry the
   * losing pod read but could not acknowledge waits there for the winner. Omitted ⇒ once.
   */
  pelRecheckMs?: number;
}

/**
 * Minimum idle (ms) before the result reader reclaims another
 * consumer's pending entry via XAUTOCLAIM (dead-reader hand-off). The first
 * reclaim on start uses idle 0 to recover this consumer's own unacked pending.
 */
const RESULT_CLAIM_MIN_IDLE_MS = 30_000;

/**
 * TASK-1100 — what one subscription attaches to its transcripts: the session echo plus the tenant's
 * role display labels, carried as ONE value down the read / reclaim / emit chain.
 */
type ResultEcho = StreamSessionEcho & { speakerRoleDisplayLabels?: Readonly<SpeakerRoleDisplayLabels> };

/** ioredis XAUTOCLAIM reply: `[nextCursor, [[id, fields], ...], [deletedIds]]`. */
type XAutoClaimReply = [string, Array<[string, string[]]>, string[]?] | null;

/**
 * Per-subscriber controller. `reader` is the subscriber's dedicated ioredis
 * connection — on unsubscribe we abort the loop AND immediately `disconnect()`
 * that reader so a dead client's reader stops consuming/ACKing
 * the shared consumer group at once, instead of draining it for the whole
 * grace window (which cross-instance would split the live captions).
 */
interface ResultSubscriberCtrl {
  abort: boolean;
  reader?: Redis;
}

/**
 * StreamingAudioBridgeService
 *
 * Bridges WebSocket audio from the API Gateway to STT via Redis Streams:
 * - Writes audio frames to `stt:audio:{sessionId}` via XADD
 * - Writes control commands to `stt:control:{sessionId}` via XADD
 * - Reads transcription results from `stt:result:{sessionId}` via XREAD
 *
 * Uses a dedicated ioredis connection (separate from RedisCacheService)
 * to avoid blocking the main Redis client with XREAD calls.
 *
 * This is a brand-new service for STT streaming.
 */
@Injectable()
export class StreamingAudioBridgeService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(StreamingAudioBridgeService.name);

  /**
   * Dedicated ioredis connection(s) for stream writes (XADD). TASK-1184 W2c — one in `single` /
   * `autopipeline` mode, `poolSize` in `pool` mode; a session always writes on
   * `writers[audioWriterIndexFor(sessionId, writers.length)]`. Empty when not connected.
   */
  private writers: Redis[] = [];
  /**
   * TASK-1184 W5b (OD-6) — each session's key layout: `stt:{<sid>}:…` (Cluster hash tag), or the
   * pre-W5b `stt:audio:<sid>`… for a session apps/stt opened before W5b (W5B-LEGACY-KEYS).
   */
  private readonly sttKeys = new SttStreamKeyResolver(() => {
    const writer = this.writers[0];
    return writer ? async (key: string) => Number(await writer.exists(key)) > 0 : null;
  });

  /** Dedicated ioredis for stream reads (XREAD) — blocking calls */
  private readerRedis: Redis | null = null;

  /**
   * Redis connection options captured at `connect()` so each subscriber can
   * get its own reader connection.
   */
  /** TASK-1184 W1 — the connection spec, kept for the per-subscriber readers. */
  private redisSpec: RedisConnectionSpec | null = null;
  /**
   * TASK-1184 W1 (OD-9) — the bounded audio writer handles (`writers` are their clients).
   * W2: the WS gateway sheds on saturation through {@link isAudioBacklogSaturated}.
   */
  private audioWriters: AudioWriter[] = [];

  /**
   * TASK-1184 W2b — the sibling connection the durability wait (probe write + `WAITAOF`) runs on.
   * Never the writer: `WAITAOF` blocks its connection, and the XADDs behind it would stall. Lazy:
   * a pod at level `none` never opens it.
   */
  private durabilityRedis: Redis | null = null;
  /** Bumped every time a writer connection (any pool writer, any Cluster node's) closes. */
  private writerEpoch = 0;
  /** {@link writerEpoch} when the last durability wait was issued. */
  private epochAtLastWait = 0;
  /**
   * Cluster mode: audio keys whose XADD resolved since the last met wait (one probe per primary),
   * each with the index of the pool writer that wrote it — its slot map routes the probe — and the
   * session it belongs to, so a partly met wait can name the sessions it confirmed (F-E13-11).
   */
  private touchedAudioKeys = new Map<string, TouchedAudioKey>();
  /** Throttle for the durability-wait error log (one line per 5 s at most). */
  private lastDurabilityErrorLogAt = 0;

  /**
   * Live per-subscriber reader connections. A blocking
   * XREAD monopolizes its ioredis connection, so sharing one reader across
   * sessions serialized every result stream behind whichever session blocked
   * first. One connection per subscriber lets reads proceed in parallel;
   * each is quit by its own read loop on teardown.
   */
  private readonly subscriberReaders = new Set<Redis>();

  private connected = false;

  /** Timestamp the writer first went unhealthy (null when healthy). */
  private writerDegradedSince: number | null = null;
  /** Throttle writer-health logs to at most one per this window. */
  private lastWriterHealthLogAt = 0;

  /**
   * Active result subscriptions, keyed by `sessionId` → a **set** of per-reader
   * abort flags. The captions WS gateway and `LiveDocumentationService` both
   * subscribe to the same `stt:result:{sessionId}`, so a single sessionId can
   * have multiple independent readers; each gets its own controller so they
   * tear down independently. A `Set` (not a single value) is
   * what prevents the 2nd subscriber from clobbering the 1st.
   */
  private readonly activeSubscriptions = new Map<string, Set<ResultSubscriberCtrl>>();

  constructor(
    @Optional() @Inject(IConfigService) private readonly configService?: IConfigService,
    // TASK-1184 W2c — the SYSTEM-tier `sttStreaming.audioWriter.*` rows, read once in `connect()`.
    // Optional + trailing: absent (unit fixtures, a module without settings) ⇒ the `single` writer.
    @Optional() @Inject(IAppSettingsService) private readonly appSettings?: IAppSettingsService,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.connect();
  }

  async onModuleDestroy(): Promise<void> {
    await this.disconnect();
  }

  // ------------------------------------------------------------------
  // Connection management
  // ------------------------------------------------------------------

  async connect(): Promise<void> {
    if (this.connected) return;

    if (!this.configService?.isRedisConfigured()) {
      this.logger.warn({ message: 'Redis not configured — audio bridge disabled' });
      return;
    }

    const spec = this.configService.getRedisConnectionSpec();

    // TASK-1184 W1 (OD-9) — the `audio-writer` role. Do NOT drop audio after 3 retries: the role
    // keeps `maxRetriesPerRequest: null`, so a transient Redis blip queues the XADD on ioredis's
    // FIFO offline queue and flushes IN ORDER on reconnect (order-preserving at-least-once),
    // instead of rejecting clinical speech. A permanent outage fails the session via the reader
    // path; the audio stream stays MAXLEN-bounded regardless.
    //
    // TASK-1184 W2c (E-2) — the topology is `sttStreaming.audioWriter.mode`, read ONCE here:
    // `single` (default) is the one connection OD-9 ships, autopipelining off; `autopipeline` is
    // the same connection with ioredis auto-pipelining; `pool` opens `poolSize` connections and
    // pins each session to one, so per-session order is still one socket's FIFO.
    const topology = resolveAudioWriterTopology(this.appSettings);
    for (let index = 0; index < topology.connections; index++) {
      const audioWriter = createAudioWriter(spec, {
        connectionName: topology.mode === 'pool' ? `hope-audio-writer-${index}` : 'hope-audio-writer',
        enableAutoPipelining: topology.mode === 'autopipeline',
        overrides: { lazyConnect: false },
      });
      this.audioWriters.push(audioWriter);
      this.writers.push(audioWriter.client);
      this.watchWriter(audioWriter.client, spec);
    }
    sttGatewayAudioWriterConnections.reset();
    sttGatewayAudioWriterConnections.set({ mode: topology.mode }, topology.connections);

    this.readerRedis = createRedisClient(spec, 'blocking-reader', { connectionName: 'hope-audio-bridge-reader', overrides: { lazyConnect: false } });

    this.redisSpec = spec;
    this.connected = true;
    this.logger.log({
      message: 'Audio bridge Redis connections established',
      audioWriterMode: topology.mode,
      audioWriterConnections: topology.connections,
    });
  }

  /**
   * Health + durability listeners on one writer connection. With `maxRetriesPerRequest: null` a
   * Redis outage queues audio writes silently (offline queue grows). Surface it: log reconnect
   * attempts + errors (throttled) so an outage is visible instead of a droppedAudioFrames-stays-0
   * blind spot. Never throws (a listener error must not affect the data path).
   */
  private watchWriter(writer: Redis, spec: RedisConnectionSpec): void {
    writer.on('error', (err: Error) => this.logWriterHealth('error', err.message));
    writer.on('reconnecting', () => this.logWriterHealth('reconnecting'));
    // TASK-1184 W2b — a writer reconnect ends what a later `WAITAOF` can vouch for (see
    // waitForAudioDurability). Every pool writer counts, and in cluster mode every node connection.
    const bumpWriterEpoch = () => {
      this.writerEpoch++;
    };
    writer.on('close', bumpWriterEpoch);
    if (spec.mode === 'cluster') {
      writer.on('+node', (node: Redis) => node.on('close', bumpWriterEpoch));
      writer.on('-node', bumpWriterEpoch);
    }
    writer.on('ready', () => {
      if (this.writerDegradedSince != null) {
        this.logger.warn({
          message: 'Audio bridge writer recovered — offline-queued audio flushing in order',
          degradedForMs: Date.now() - this.writerDegradedSince,
        });
        this.writerDegradedSince = null;
      }
    });
  }

  /** TASK-1184 W2c — the writer a session is pinned to (`null` when not connected). */
  private writerFor(sessionId: string): { client: Redis; index: number } | null {
    const count = this.writers.length;
    if (count === 0) return null;
    const index = audioWriterIndexFor(sessionId, count);
    return { client: this.writers[index]!, index };
  }

  async disconnect(): Promise<void> {
    // Abort every active reader across all sessions (and drop their sockets).
    for (const controllers of this.activeSubscriptions.values()) {
      for (const ctrl of controllers) {
        this.abortSubscriber(ctrl);
      }
    }
    this.activeSubscriptions.clear();

    // Proactively quit per-subscriber readers. Their read
    // loops also self-quit after the ≤500ms BLOCK window; the double quit
    // is harmless and caught.
    for (const reader of this.subscriberReaders) {
      void reader.quit().catch(() => {});
    }
    this.subscriberReaders.clear();

    const writers = this.writers;
    this.writers = [];
    await Promise.all(writers.map((writer) => writer.quit().catch(() => {}))); // swallow-ok: shutdown, the connections are being discarded
    if (this.durabilityRedis) {
      await this.durabilityRedis.quit().catch(() => {}); // swallow-ok: shutdown, the connection is being discarded
      this.durabilityRedis = null;
    }
    this.touchedAudioKeys = new Map();
    if (this.readerRedis) {
      await this.readerRedis.quit().catch(() => {});
      this.readerRedis = null;
    }
    this.redisSpec = null;
    this.audioWriters = [];
    this.connected = false;
  }

  // ------------------------------------------------------------------
  // Audio frame forwarding (Gateway → STT)
  // ------------------------------------------------------------------

  /**
   * TASK-1184 W2 (OD-9, AC-6) — has the audio writer's backlog (offline queue + unanswered
   * commands) reached its bound? The gateway-wide half of the bounded queue: while Redis stalls,
   * the WS gateway sheds sessions (close 1013, the client replays) instead of growing this queue.
   * False when the bridge has no writer — `writeAudioFrame` then rejects and the gateway sheds on
   * that instead.
   *
   * TASK-1184 W2c — in `pool` mode the backlog is SUMMED over the pool and compared with the one
   * bound, so N connections never hold N times the memory. One stalled pool connection is caught
   * first by the per-session in-flight cap of the sessions pinned to it.
   */
  isAudioBacklogSaturated(): boolean {
    if (this.audioWriters.length === 0) return false;
    const bound = this.audioWriters[0]!.maxQueuedCommands;
    let backlog = 0;
    for (const writer of this.audioWriters) backlog += audioWriterBacklog(writer.client);
    return backlog >= bound;
  }

  /**
   * Forward an audio frame to STT via Redis Streams.
   *
   * @param sessionId - Streaming session identifier
   * @param seq - Monotonic sequence number
   * @param data - Raw PCM audio bytes (Buffer)
   * @param sampleRate - Audio sample rate
   * @param encoding - Audio encoding (default pcm_s16le)
   * @param isFinal - Whether this is the last frame
   * @param traceCarrier - Pre-computed W3C trace carrier for the SESSION
   *   (W3C trace context). Deliberately a parameter rather than something this
   *   method derives: audio is the latency-sensitive hop (tens of frames a
   *   second per session) and a streaming session's trace parent does not
   *   change mid-stream, so the WS gateway computes it ONCE at connect and the
   *   hot path only spreads two extra XADD arguments. Omitted / empty ⇒ the
   *   frame is byte-identical to the previous wire.
   */
  async writeAudioFrame(
    sessionId: string,
    seq: number,
    data: Buffer,
    sampleRate: number = 16000,
    encoding: string = 'pcm_s16le',
    isFinal: boolean = false,
    traceCarrier?: TraceCarrier,
  ): Promise<void> {
    const writer = this.writerFor(sessionId);
    if (!writer) {
      throw new Error('Audio bridge not connected');
    }

    // Submission starts here: the key lookup (cached after a session's first frame) is part of it.
    const submittedAt = performance.now();
    const streamKey = (await this.sttKeys.keysFor(sessionId)).audio;

    await writer.client.xadd(
      streamKey,
      'MAXLEN',
      '~',
      String(AUDIO_STREAM_MAXLEN), // Single source of truth
      '*', // Auto-generate entry ID
      'seq',
      String(seq),
      'sr',
      String(sampleRate),
      'enc',
      encoding,
      'ch',
      '1', // Mono
      'data',
      data,
      'final',
      isFinal ? '1' : '0',
      'ts',
      String(Date.now() / 1000),
      // Empty list when tracing is off — `apps/stt`'s IngestionConsumer latches
      // the first traceparent it sees and ignores the field thereafter.
      ...(traceCarrier ? traceCarrierToArgs(traceCarrier) : []),
    );
    sttGatewayAudioXaddSeconds.observe({ writer: String(writer.index) }, (performance.now() - submittedAt) / 1000);
    // TASK-1184 W2b — recorded on RESOLUTION, so a wait issued after it probes this key's primary.
    if (this.redisSpec?.mode === 'cluster') this.touchedAudioKeys.set(streamKey, { writer: writer.index, sessionId });
  }

  /**
   * TASK-1184 W2b (§5.3) — confirm that every audio XADD resolved BEFORE this call is durable to
   * `wait` (`WAITAOF numLocal numReplicas`). ONE call covers every session on the pod.
   *
   * The wait runs on a sibling connection after a probe write, not on the writer: Redis does not
   * run a blocked client's later commands, so a `WAITAOF` on the writer would stall every XADD
   * behind it. A client's `WAITAOF` covers its last write's position in the server's global
   * replication offset, and the probe is written after those XADDs resolved, so it covers them —
   * as long as (a) both connections reach the same server and (b) the writer did not reconnect
   * since the writes resolved (a failover may have discarded them). Both are checked; either
   * failing is an unmet outcome, never a false "durable".
   *
   * Cluster mode: one probe + wait per primary that took audio since the last met wait, each on
   * that primary's own node connection, with a probe key in the written key's slot.
   *
   * TASK-1184 W2c — `pool` mode still needs ONE probe per primary, not one per writer connection:
   * the probe's offset is taken from the server's global replication offset after every XADD
   * resolved on ANY connection to that server, so it covers all of them. What is per writer is
   * the precondition: every pool writer must reach the probe's server (standalone/Sentinel) and
   * none may have reconnected since the last wait — both checked for the whole pool.
   *
   * TASK-1184 OD-W7-62 (F-E6-9) — `numReplicas: 'all-online'` (level `replica`) is resolved PER
   * TARGET, on that target's own connection, just before its probe: N = the replicas `online` in its
   * `INFO replication`, at least 1, and met means `WAITAOF 1 N` came back with N. One-of-two used to
   * pass, and a lagging replica promoted by Sentinel then lost the audio acked in its lag (E-6 r10).
   */
  async waitForAudioDurability(wait: AudioDurabilityWait, timeoutMs: number): Promise<AudioDurabilityOutcome> {
    const writers = this.writers;
    const spec = this.redisSpec;
    if (writers.length === 0 || !spec) return { met: false, reason: 'not-connected' };
    const epoch = this.writerEpoch;
    if (epoch !== this.epochAtLastWait) {
      this.epochAtLastWait = epoch;
      return { met: false, reason: 'reconnected' };
    }
    const durability = (this.durabilityRedis ??= createRedisClient(spec, 'command', {
      connectionName: 'hope-audio-durability',
      overrides: { lazyConnect: false },
    }));

    let keys: Map<string, TouchedAudioKey> | null = null;
    let targets: DurabilityTarget[];
    if (spec.mode === 'cluster') {
      keys = this.touchedAudioKeys;
      this.touchedAudioKeys = new Map();
      const resolved = this.clusterDurabilityTargets(writers, durability, keys);
      if (!resolved) {
        await refreshClusterTopology([durability, ...writers]);
        return this.unmet('topology', keys);
      }
      targets = resolved;
    } else {
      targets = [{ target: durability as unknown as WaitAofTarget, probeKey: aofProbeKeyFor(hostname()), keys: [] }];
    }

    // OD-W7-62 — each target's N is read before its probe, on its own connection; met = that N.
    // F-E13-11 — settled per target: one primary's error or short reply no longer decides the rest.
    const settled = await Promise.allSettled(
      targets.map(async (t) => {
        const numReplicas = await replicasToWaitFor(t.target, wait.numReplicas);
        return { numReplicas, reply: await probeAndWaitAof(t.target, t.probeKey, wait.numLocal, numReplicas, timeoutMs) };
      }),
    );
    const answered = settled.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
    if (wait.numReplicas === STT_AUDIO_DURABILITY_ALL_ONLINE_REPLICAS && answered.length > 0) {
      sttGatewayAudioDurabilityReplicasRequired.set(Math.min(...answered.map((w) => w.numReplicas)));
    }
    const failed = settled.find((r): r is PromiseRejectedResult => r.status === 'rejected');
    if (failed) {
      // Counted by the caller (reason `error`); logged here, throttled, so `appendonly no` or a dead
      // connection is visible in the logs, not only on a dashboard.
      const now = Date.now();
      if (now - this.lastDurabilityErrorLogAt >= 5_000) {
        this.lastDurabilityErrorLogAt = now;
        const err: unknown = failed.reason;
        this.logger.warn({
          message: 'Audio durability wait failed — acks wait for the next interval',
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    const metTarget = settled.map((r) => r.status === 'fulfilled' && waitAofMet(r.value.reply, wait.numLocal, r.value.numReplicas));
    if (failed) {
      // A writer that reconnected during the wait can vouch for nothing: no partial acks; the
      // next interval reports `reconnected` (the epoch was not consumed here).
      if (this.writerEpoch !== epoch) return this.unmet('error', keys);
      return this.partlyMet('error', keys, targets, metTarget);
    }
    if (this.writerEpoch !== epoch) {
      this.epochAtLastWait = this.writerEpoch;
      return this.unmet('reconnected', keys);
    }
    if (spec.mode !== 'cluster') {
      const at = remoteEndpoint(durability);
      if (!at || writers.some((writer) => remoteEndpoint(writer) !== at)) return this.unmet('endpoint-mismatch', keys);
    }
    return metTarget.every(Boolean) ? { met: true } : this.partlyMet('short', keys, targets, metTarget);
  }

  /** An unmet wait keeps its Cluster keys, so the next interval probes those primaries again. */
  private unmet(reason: AudioDurabilityUnmetReason, keys: Map<string, TouchedAudioKey> | null): AudioDurabilityOutcome {
    if (keys) this.keepTouched(keys);
    return { met: false, reason };
  }

  private keepTouched(keys: Iterable<[string, TouchedAudioKey]>): void {
    for (const [key, touched] of keys) if (!this.touchedAudioKeys.has(key)) this.touchedAudioKeys.set(key, touched);
  }

  /**
   * Lab E-13 r6 F-E13-11 — Cluster: keep only the keys of the primaries that did NOT confirm, and
   * name the sessions whose every touched key sits on a primary that did. Outside Cluster mode
   * (`keys` null) there is one target, so nothing was partly met.
   */
  private partlyMet(
    reason: AudioDurabilityUnmetReason,
    keys: Map<string, TouchedAudioKey> | null,
    targets: DurabilityTarget[],
    metTarget: boolean[],
  ): AudioDurabilityOutcome {
    if (!keys) return { met: false, reason };
    const unmetKeys = new Set(targets.flatMap((t, i) => (metTarget[i] ? [] : t.keys)));
    this.keepTouched([...keys].filter(([key]) => unmetKeys.has(key)));
    const held = new Set([...keys].filter(([key]) => unmetKeys.has(key)).map(([, t]) => t.sessionId));
    const metSessionIds = new Set([...keys.values()].map((t) => t.sessionId).filter((id) => !held.has(id)));
    return { met: false, reason, metSessionIds };
  }

  /**
   * One target per primary that holds a touched key: the durability cluster's node connection to
   * the address the WRITER routes that slot to (same address ⇒ same server), probed with a key in
   * the same slot. In `pool` mode each key is routed by the slot map of the writer that wrote it.
   * `null` when a slot or node is unknown.
   */
  private clusterDurabilityTargets(writers: Redis[], durability: Redis, keys: Map<string, TouchedAudioKey>): DurabilityTarget[] | null {
    if (!isClusterClient(durability)) return null;
    const keysByNode = new Map<string, string[]>();
    for (const [key, touched] of keys) {
      const writer = writers[touched.writer];
      if (!writer || !isClusterClient(writer)) return null;
      const nodeKey = writer.slots[keyHashSlot(key)]?.[0];
      if (!nodeKey) return null;
      const onNode = keysByNode.get(nodeKey);
      if (onNode) onNode.push(key);
      else keysByNode.set(nodeKey, [key]);
    }
    const masters = durability.nodes('master');
    const targets: DurabilityTarget[] = [];
    for (const [nodeKey, nodeKeys] of keysByNode) {
      const node = masters.find((m) => `${m.options.host}:${m.options.port}` === nodeKey);
      if (!node) return null;
      targets.push({ target: node as unknown as WaitAofTarget, probeKey: aofProbeKeyFor(nodeKeys[0]!), keys: nodeKeys });
    }
    return targets;
  }

  // ------------------------------------------------------------------
  // Control commands (Gateway → STT)
  // ------------------------------------------------------------------

  /**
   * TASK-1184 W2f (OD-W7-20, caveat #60) — (re)set the TTL of a session's audio stream. MAXLEN
   * bounds a stream's size but not its life: a stream STT lost (abnormal end, STT restart) stayed
   * in Redis forever. The WS gateway, which knows which sessions it still holds, calls this on its
   * keepalive tick and after a session's first frame; a stream nobody holds then expires on its own.
   *
   * One single-key `PEXPIRE` (Cluster-safe) on the session's own writer, in the session's own key
   * layout. A no-op when the bridge is not connected; rejects on a Redis error (the caller's call).
   */
  async refreshAudioStreamTtl(sessionId: string, ttlMs: number): Promise<void> {
    const writer = this.writerFor(sessionId);
    if (!writer) return;
    const streamKey = (await this.sttKeys.keysFor(sessionId)).audio;
    // TASK-1184 W10a (lab E-6 F-E6-5) — bounded by the `command` role's deadline. The audio writer
    // has none (its XADDs must queue through a blip), so on a wedged writer this PEXPIRE used to wait
    // forever: no error, nothing counted, and a HELD session's stream (no audio, nothing else to
    // notice) expired under its holder. The command stays queued and still lands if the link heals.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Audio stream TTL refresh: command timed out')), COMMAND_TIMEOUT_MS);
    });
    try {
      await Promise.race([writer.client.pexpire(streamKey, ttlMs), deadline]);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Send a control command to STT.
   *
   * @param sessionId - Streaming session identifier
   * @param action - Control action: finalize, pause, resume, cancel
   */
  async writeControlCommand(sessionId: string, action: 'finalize' | 'pause' | 'resume' | 'cancel'): Promise<void> {
    // TASK-1184 W2c — on the session's own writer, so a control command keeps its place after the
    // session's audio exactly as it did on the one shared connection.
    const writer = this.writerFor(sessionId);
    if (!writer) {
      throw new Error('Audio bridge not connected');
    }

    // The carrier is taken from the caller's context BEFORE any await (W5b key lookup).
    const carrier = traceCarrierToArgs(injectTraceCarrier());
    const streamKey = (await this.sttKeys.keysFor(sessionId)).control;

    // Control is low volume (a handful of entries per session) and each command
    // is a DISTINCT caller action, so — unlike audio — the carrier is derived
    // from the ACTIVE context here. `apps/stt`'s ControlListener runs the
    // command handler under it, so a user-triggered finalize/engine-switch
    // joins the trace of the request that asked for it.
    await writer.client.xadd(streamKey, '*', 'action', action, ...carrier);

    this.logger.log({
      message: 'Control command sent',
      sessionId,
      action,
    });
  }

  // ------------------------------------------------------------------
  // Result subscription (STT → Gateway)
  // ------------------------------------------------------------------

  /**
   * Subscribe to transcription results for a streaming session.
   *
   * Returns an Observable that emits transcription results as they
   * arrive on `stt:result:{sessionId}`. The subscription uses XREAD
   * with blocking to efficiently wait for new entries.
   *
   * @param sessionId - Streaming session identifier
   */
  subscribeToResults(sessionId: string, options?: SubscribeResultOptions): Observable<StreamingServerMessage> {
    const subject = new Subject<StreamingServerMessage>();
    const ctrl: ResultSubscriberCtrl = { abort: false };

    let controllers = this.activeSubscriptions.get(sessionId);
    if (!controllers) {
      controllers = new Set();
      this.activeSubscriptions.set(sessionId, controllers);
    }
    controllers.add(ctrl);

    // W5b: the session's own key layout, resolved before the read starts (see `sttKeys`).
    const streamKey = this.sttKeys.keysFor(sessionId).then((keys) => keys.result);

    // Read through a Redis consumer group. A role-stable
    // group (passed by the captions gateway) resumes from the group's
    // Redis-owned cursor across a reconnect; an omitted group defaults to a
    // per-subscription unique name so every subscriber still gets EVERY result
    // (fan-out), reading from the start.
    const group = options?.consumerGroup ?? `${RESULT_CONSUMER_GROUP_PREFIX}-${this.nextSubscriptionId()}`;
    const consumer = options?.consumerName ?? `reader-${this.nextSubscriptionId()}`;

    // Each subscriber reads on its OWN connection so
    // concurrent sessions never serialize behind one blocked read. When the
    // bridge is not connected, no reader starts (the observable simply never
    // emits — same posture as before).
    const reader = this.createSubscriberReader();
    if (reader) {
      ctrl.reader = reader;
      // Start reading in background
      void streamKey
        .then((key) =>
          this.readResultStream(
            key,
            subject,
            ctrl,
            reader,
            group,
            consumer,
            options?.speakerRoleDisplayLabels
              ? { ...options.sessionEcho, speakerRoleDisplayLabels: options.speakerRoleDisplayLabels }
              : options?.sessionEcho,
            options?.reclaimMinIdleMs,
            { beforeAck: options?.beforeAck, pelRecheckMs: options?.pelRecheckMs },
          ),
        )
        .catch((error) => {
          this.logger.error({
            message: 'Result stream reader error',
            sessionId,
            error: error instanceof Error ? error.message : String(error),
          });
          subject.error(error);
        });
    }

    return subject.asObservable().pipe(
      finalize(() => {
        // Tear down ONLY this subscriber's reader; siblings on the same
        // sessionId keep running until their own unsubscribe / teardown.
        // Disconnect the reader NOW so it stops consuming/ACKing
        // the shared group immediately (not after the ≤500ms BLOCK window).
        this.abortSubscriber(ctrl);
        const set = this.activeSubscriptions.get(sessionId);
        set?.delete(ctrl);
        if (set && set.size === 0) {
          this.activeSubscriptions.delete(sessionId);
        }
      }),
    );
  }

  /**
   * Abort a subscriber's read loop AND immediately drop its
   * dedicated connection, interrupting any in-flight blocking XREADGROUP so a
   * dead client's reader stops consuming/ACKing the shared consumer group at
   * once. Best-effort; the read loop's own `finally` still quits the reader.
   */
  private abortSubscriber(ctrl: ResultSubscriberCtrl): void {
    ctrl.abort = true;
    try {
      ctrl.reader?.disconnect();
    } catch {
      // best-effort — the read loop's finally quits it too
    }
  }

  /**
   * Unsubscribe from results for a session — aborts EVERY reader bound to it.
   * Used by the captions WS gateway on FINALIZE/close to fully end the STT
   * session. (LiveDocumentationService no longer calls this; it relies on its
   * own Observable unsubscribe so it never cross-aborts the captions reader.
   * The gateway's grace-window path likewise unsubscribes only its OWN
   * subscription on a transient disconnect, never this session-wide teardown.)
   */
  unsubscribeFromResults(sessionId: string): void {
    const controllers = this.activeSubscriptions.get(sessionId);
    if (controllers) {
      for (const ctrl of controllers) {
        this.abortSubscriber(ctrl);
      }
      this.activeSubscriptions.delete(sessionId);
    }
  }

  // ------------------------------------------------------------------
  // Private: result stream reader
  // ------------------------------------------------------------------

  /**
   * Dedicated reader connection for one subscriber.
   * Returns null when the bridge is not connected (Redis unconfigured).
   */
  private createSubscriberReader(): Redis | null {
    if (!this.connected || !this.redisSpec) {
      return null;
    }
    // TASK-1184 W1 — `blocking-reader` role: finite BLOCK + client-side blockingTimeout.
    const reader = createRedisClient(this.redisSpec, 'blocking-reader', {
      connectionName: 'hope-stt-result-reader',
      overrides: { lazyConnect: false },
    });
    this.subscriberReaders.add(reader);
    return reader;
  }

  /** Monotonic per-process id for default (unique) consumer group/name. */
  private subscriptionCounter = 0;

  private nextSubscriptionId(): string {
    return `${Date.now().toString(36)}-${(this.subscriptionCounter++).toString(36)}`;
  }

  private async readResultStream(
    streamKey: string,
    subject: Subject<StreamingServerMessage>,
    ctrl: ResultSubscriberCtrl,
    reader: Redis,
    group: string,
    consumer: string,
    /** TASK-951 R2 — per-session echo attached to every transcript (undefined ⇒ today's wire). */
    sessionEcho?: ResultEcho,
    /** TASK-985 M-48 — see {@link SubscribeResultOptions.reclaimMinIdleMs}. */
    reclaimMinIdleMs?: number,
    /** TASK-1184 W3 — see {@link SubscribeResultOptions.beforeAck} / `pelRecheckMs`. */
    handover: Pick<SubscribeResultOptions, 'beforeAck' | 'pelRecheckMs'> = {},
  ): Promise<void> {
    const ack = async (ids: string[]): Promise<void> => {
      if (ids.length === 0) return;
      if (handover.beforeAck) {
        try {
          if ((await handover.beforeAck()) === false) return;
        } catch {
          return;
        }
      }
      await reader.xack(streamKey, group, ...ids).catch(() => {});
    };
    const recheckMs = handover.pelRecheckMs && handover.pelRecheckMs > 0 ? handover.pelRecheckMs : 0;
    let lastPelReadAt = Date.now();
    try {
      await this.ensureResultGroup(reader, streamKey, group);

      // Drain our own pending (PEL, id '0') first so a
      // reconnect re-delivers unacked results at-least-once, THEN read new
      // (id '>'). The group's Redis-owned cursor is the persisted seed: a
      // re-subscription with the same group resumes here, never from '0-0'.
      let pelDrained = false;
      let reclaimedStale = false;

      while (!ctrl.abort) {
        try {
          // Hand off a dead reader's in-flight once on start (XAUTOCLAIM).
          if (!reclaimedStale) {
            await this.reclaimResultPending(reader, streamKey, group, consumer, subject, sessionEcho, reclaimMinIdleMs, ack);
            reclaimedStale = true;
            if (ctrl.abort) break;
          }

          // TASK-1184 W3 — periodically re-drain our own pending list (see `pelRecheckMs`).
          if (pelDrained && recheckMs > 0 && Date.now() - lastPelReadAt >= recheckMs) pelDrained = false;
          if (!pelDrained) lastPelReadAt = Date.now();
          const readId = pelDrained ? '>' : '0';
          // BLOCK is 500ms so the abort flag is honored ≤ 500ms.
          const result = (await reader.xreadgroup(
            'GROUP',
            group,
            consumer,
            'COUNT',
            100,
            'BLOCK',
            finiteBlockMs(RESULT_STREAM_BLOCK_MS),
            'STREAMS',
            streamKey,
            readId,
          )) as Array<[string, Array<[string, string[]]>]> | null;

          if (ctrl.abort) break;
          if (!result) {
            // With id '0' an empty reply means the PEL is drained → go live.
            if (!pelDrained) pelDrained = true;
            // Yield a macrotask so an instantly-returning read (a mocked or
            // BLOCK-0 read) can never busy-loop and starve the event loop.
            await this.yieldEventLoop();
            continue;
          }

          const ackIds: string[] = [];
          let delivered = 0;
          for (const [, entries] of result) {
            for (const [entryId, fields] of entries) {
              ackIds.push(entryId);
              delivered++;
              // TASK-985 M-03 (relay lag). The Redis entry id is `<ms>-<seq>` and the `<ms>`
              // half is the Redis server's clock at XADD, so gateway-side relay lag is
              // readable with NO wire-format change and no extra field for STT to write.
              observeRelayLagFromEntryId(entryId);
              const terminal = this.parseAndEmitResult(subject, fields, sessionEcho);
              if (terminal) {
                // Ack what we saw, then complete on the terminal status (closed/cancelled).
                await ack(ackIds);
                subject.complete();
                return;
              }
            }
          }
          // At-least-once: ack only AFTER the results were emitted (and, with `beforeAck`, after
          // the gateway's ring write of them resolved).
          await ack(ackIds);
          // id '0' returned an empty batch for this stream → PEL drained.
          if (delivered === 0) {
            if (!pelDrained) pelDrained = true;
            await this.yieldEventLoop();
          }
        } catch (error) {
          if (ctrl.abort) return;
          if (isNoGroupError(error)) {
            // Stream/group trimmed away — recreate and retry.
            await this.ensureResultGroup(reader, streamKey, group);
            continue;
          }
          this.logger.warn({
            message: 'XREADGROUP error, retrying',
            streamKey,
            error: error instanceof Error ? error.message : String(error),
          });
          // Brief pause before retry
          await new Promise((r) => setTimeout(r, 500));
        }
      }

      subject.complete();
    } finally {
      // This subscriber's dedicated connection dies with it.
      this.subscriberReaders.delete(reader);
      await reader.quit().catch(() => {});
    }
  }

  /**
   * Create the result consumer group (idempotent; BUSYGROUP is success). Create at '0'
   * (MKSTREAM) so the first reader sees every buffered result; an existing group keeps its
   * Redis-owned cursor. TASK-1184 W1 — the shared NOGROUP recovery of the blocking-reader role.
   */
  private async ensureResultGroup(reader: Redis, streamKey: string, group: string): Promise<void> {
    await ensureConsumerGroup(reader, streamKey, group, '0', (error) =>
      this.logger.warn({ message: 'XGROUP CREATE failed (continuing)', streamKey, group, error }),
    );
  }

  /**
   * Reclaim + emit a DEAD reader's idle pending results via
   * XAUTOCLAIM (min-idle {@link RESULT_CLAIM_MIN_IDLE_MS}), then ack them. This
   * consumer's OWN pending is recovered separately by the initial `0` (PEL)
   * read in {@link readResultStream}, so this one-shot claim targets only
   * another consumer's abandoned in-flight. Non-fatal.
   */
  private async reclaimResultPending(
    reader: Redis,
    streamKey: string,
    group: string,
    consumer: string,
    subject: Subject<StreamingServerMessage>,
    /** TASK-951 R2 — a RECLAIMED result is a result: it carries the same session echo. */
    sessionEcho?: ResultEcho,
    /** TASK-985 M-48 — 0 on the gateway's rebind path; the 30 s default otherwise. */
    reclaimMinIdleMs?: number,
    /** TASK-1184 W3 — the reader's ack (honours `beforeAck`); a plain XACK when omitted. */
    ack?: (ids: string[]) => Promise<void>,
  ): Promise<void> {
    const explicit = typeof reclaimMinIdleMs === 'number' && Number.isFinite(reclaimMinIdleMs) && reclaimMinIdleMs >= 0;
    const minIdle = explicit ? (reclaimMinIdleMs as number) : RESULT_CLAIM_MIN_IDLE_MS;
    try {
      const res = (await reader.xautoclaim(streamKey, group, consumer, minIdle, '0-0', 'COUNT', 100)) as XAutoClaimReply;
      const claimed = Array.isArray(res) && res.length >= 2 ? res[1] : [];
      if (!claimed || claimed.length === 0) return;
      const ackIds: string[] = [];
      for (const [entryId, fields] of claimed) {
        ackIds.push(entryId);
        // TASK-985 M-03 — a reclaimed entry is measured like any other: its lag is the
        // interesting one, since it sat in a dead reader's PEL before this one took it.
        observeRelayLagFromEntryId(entryId);
        if (fields) this.parseAndEmitResult(subject, fields, sessionEcho);
      }
      if (ack) await ack(ackIds);
      else if (ackIds.length > 0) await reader.xack(streamKey, group, ...ackIds).catch(() => {});
    } catch (error) {
      if (isNoGroupError(error)) {
        await this.ensureResultGroup(reader, streamKey, group);
      } else {
        this.logger.debug({
          message: 'XAUTOCLAIM failed (non-fatal)',
          streamKey,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  /** Yield a macrotask so an idle (empty-read) loop never starves the event loop. */
  private yieldEventLoop(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, 0));
  }

  /**
   * Surface writer-connection health (throttled) so a Redis
   * outage, which silently grows the offline write queue under
   * `maxRetriesPerRequest: null`, is observable rather than a
   * droppedAudioFrames-stays-0 blind spot.
   */
  private logWriterHealth(kind: 'error' | 'reconnecting', detail?: string): void {
    const now = Date.now();
    if (this.writerDegradedSince == null) this.writerDegradedSince = now;
    if (now - this.lastWriterHealthLogAt < 5_000) return; // throttle
    this.lastWriterHealthLogAt = now;
    this.logger.warn({
      message: 'Audio bridge writer Redis degraded — audio writes are being offline-queued (M3)',
      kind,
      degradedForMs: now - this.writerDegradedSince,
      ...(detail ? { detail } : {}),
    });
  }

  private parseCriticalTermFlags(raw: string | undefined): AsrCriticalTermFlag[] {
    if (!raw) return [];
    try {
      return criticalTermFlagsFromWire(JSON.parse(raw));
    } catch {
      return [];
    }
  }

  /**
   * Project a `type: status` result entry onto the client-facing status frame.
   *
   * The STATUS is default-forwarded (any non-terminal value reaches the
   * client); the FIELDS are projected explicitly, because the result stream is
   * a PHI-bearing channel and a blind `{...data}` spread would put whatever a
   * future publisher adds straight onto the browser wire. The projection covers
   * everything `apps/stt` publishes on a status entry today:
   * `publish_status` emits `{type, status}` only, and
   * `publish_provider_switched` adds `from_pipeline` / `to_pipeline` /
   * `reason` / `active` / `is_fallback` / `utterance_index`
   * (`apps/stt/src/stt/streaming/redis_streams.py`). None of them carry text.
   *
   * `active` / `is_fallback` ARE relayed (closing the gap
   * this comment used to describe). Without them the v1-compat gateway's
   * `isFallback` branch was unreachable and the SDK fell back to "absent ⇒
   * fallback" — correct for primary→fallback, wrong for every switch back, so a
   * session that returned to its selected pipeline read as "on the tenant
   * default" for the rest of its life.
   *
   * `is_fallback` is COERCED to a real boolean here. The wire carries '1'/'0'
   * strings and every consumer types the field `boolean`; relaying the raw
   * string would be worse than dropping it, since '0' is truthy in JS.
   */
  private buildStatusMessage(data: Record<string, string>): StreamingStatusMessage {
    const utterance = data.utterance_index != null && data.utterance_index !== '' ? Number.parseInt(data.utterance_index, 10) : undefined;
    const isFallback =
      data.is_fallback != null && data.is_fallback !== '' ? data.is_fallback === '1' || data.is_fallback.toLowerCase() === 'true' : undefined;
    const receipt = data.language_resolution ? languageResolutionFromWire(data.language_resolution) : null;
    return {
      type: 'status',
      status: data.status,
      ...(data.message ? { message: data.message } : {}),
      ...(data.from_pipeline ? { from_pipeline: data.from_pipeline } : {}),
      ...(data.to_pipeline ? { to_pipeline: data.to_pipeline } : {}),
      ...(data.reason ? { reason: data.reason } : {}),
      ...(data.active === 'primary' || data.active === 'fallback' ? { active: data.active } : {}),
      ...(isFallback !== undefined ? { is_fallback: isFallback } : {}),
      ...(utterance != null && Number.isFinite(utterance) && utterance >= 0 ? { utterance_index: utterance } : {}),
      // TASK-1004 — the re-resolved language receipt a `provider_switched` entry carries as a JSON
      // string. Parsed + camelCased through the ONE projector; a malformed one is dropped.
      ...(receipt ? { languageResolution: receipt } : {}),
      ...(data.audioOffsetMs != null && data.audioOffsetMs !== '' && Number.isFinite(Number(data.audioOffsetMs))
        ? { audioOffsetMs: Number(data.audioOffsetMs) }
        : {}),
    };
  }

  /**
   * Parse one result-stream entry's flat field array and emit it on `subject`.
   * Returns `true` when the entry is a TERMINAL status (`closed`/`cancelled`)
   * so the caller completes the stream. (Parsing unchanged from the XREAD path.)
   *
   * `finalizing` is NOT terminal: stt publishes it as a progress marker
   * BEFORE it flushes the tail utterance, so the result-stream order is
   * `finalizing → FINAL → closed` (session_manager `publish_status("finalizing")`
   * precedes `_flush_final_utterance`). Completing on `finalizing` would tear the
   * reader down one entry too early and orphan the closing final in Redis — the
   * session's last spoken utterance would never reach the client.
   *
   * Every NON-terminal status is RELAYED, then the
   * reader keeps reading. This is deliberately a default-forward, not an
   * allow-list: the previous `provider_switched`-only list silently swallowed
   * `finalizing`, which is exactly what the SDK's stop-drain quiet window
   * ({@link SttWebSocketClient.stopAndDrain}) listens for — the
   * Phase-F bug class the v1-compat gateway already guards against ("forward
   * every status frame"). Terminal statuses stay UNEMITTED: the WS gateway
   * synthesizes its own closing frame in `complete:`, so relaying them would
   * double-send `closed`.
   */
  private parseAndEmitResult(subject: Subject<StreamingServerMessage>, fields: string[], sessionEcho?: ResultEcho): boolean {
    // The STT worker stamps its producing trace context on every result entry
    // (W3C trace context). Lift it out of the RAW field array — never out of the
    // parsed `data` object below, which holds transcript text — and emit under
    // it, so whatever a subscriber does synchronously with this transcript
    // (LiveDocumentationService persistence, the WS relay) hangs off the STT
    // span that produced it instead of starting an orphan trace.
    //
    // Propagation deliberately STOPS here: the traceparent is NOT copied onto
    // the client-facing message. Server-side trace ids are internal, and the
    // browser wire has its own drop trap — `packages/stt`'s transport hop
    // (`StreamingTranscriptEvent` mapping) projects a fixed field set, so an
    // added field would be silently discarded there anyway.
    const traceCarrier = traceCarrierFromFields(fields);
    return withTraceContext(traceCarrier, () => this.projectAndEmitResult(subject, fields, sessionEcho));
  }

  /** Field-array → client message projection (runs inside the producer's trace context). */
  private projectAndEmitResult(subject: Subject<StreamingServerMessage>, fields: string[], sessionEcho?: ResultEcho): boolean {
    // Parse fields array into key-value pairs
    const data: Record<string, string> = {};
    for (let i = 0; i < fields.length; i += 2) {
      data[fields[i]] = fields[i + 1];
    }

    // Terminal only on a true end-of-session status. `finalizing` is a progress
    // marker that PRECEDES the tail final — treating it as terminal drops it.
    if (data.type === 'status') {
      const terminal = data.status === 'closed' || data.status === 'cancelled';
      // Relay every non-terminal status. `status` itself is required (the SDK's
      // `isValidStatus` guard drops a frame without one, so never send it).
      if (!terminal && data.status) {
        subject.next(this.buildStatusMessage(data));
      }
      return terminal;
    }

    // An error entry (e.g. an STT build that rejects a capture-control command) is relayed as an
    // error frame instead of falling through to the transcript projection below.
    if (data.type === 'error') {
      subject.next({ type: 'error', code: data.code || 'STT_ERROR', message: data.message ?? '' });
      return false;
    }

    // Emit transcript segment
    const speakerId = data.speaker_id || undefined;
    const speakerConfidence = data.speaker_confidence ? parseFloat(data.speaker_confidence) : undefined;
    const englishText = data.english_text || data.englishText || undefined;
    // Per-utterance detected language (e.g. `ml-IN`) when the ASR engine reports
    // one (Sarvam/OpenAI). Surfaced as camelCase `detectedLanguage` so both the
    // v2 client and the v1-compat gateway read a REAL detection instead of an
    // echo of the requested language/mode.
    const detectedLanguage = data.language || data.detected_language || undefined;

    // Additive committed-prefix length on partials.
    // Only relayed when present and a valid non-negative integer.
    let stableChars: number | undefined;
    if (data.stable_chars != null && data.stable_chars !== '') {
      const parsedStable = Number.parseInt(data.stable_chars, 10);
      if (Number.isFinite(parsedStable) && parsedStable >= 0) {
        stableChars = parsedStable;
      }
    }

    // Utterance ordinal on every segment
    // result (gloss results reuse the translated final's index).
    let utteranceIndex: number | undefined;
    if (data.utterance_index != null && data.utterance_index !== '') {
      const parsedUtterance = Number.parseInt(data.utterance_index, 10);
      if (Number.isFinite(parsedUtterance) && parsedUtterance >= 0) {
        utteranceIndex = parsedUtterance;
      }
    }

    // Wire `type` is 'segment' (default,
    // may be absent on old workers) or 'gloss'; anything else is
    // ignored so unknown future kinds stay additive.
    const resultType = data.type === 'segment' || data.type === 'gloss' ? data.type : undefined;

    // Parse word-level timestamps from Redis JSON field
    let wordTimestamps: StreamingTranscriptMessage['wordTimestamps'] | undefined;
    if (data.word_timestamps_json) {
      try {
        const parsed = JSON.parse(data.word_timestamps_json);
        if (Array.isArray(parsed) && parsed.length > 0) {
          wordTimestamps = parsed;
        }
      } catch {
        // Malformed JSON -- skip wordTimestamps
      }
    }

    const startTime = parseFloat(data.start_time || '0');
    const endTime = parseFloat(data.end_time || '0');
    const isFinal = data.is_final === '1';
    const criticalTermFlags = this.parseCriticalTermFlags(data.critical_term_flags_json);

    // TASK-1100 (review B) — the capture fields, stamped HERE so the bridge feed equals what the
    // gateway relays (the live note subscribes to the bridge, not to the gateway). Identity and the
    // wall window ride only on a session whose echo declares a group. The utterance level
    // (`level_dbfs`, finals only) rides on EVERY final the worker reported one for, grouped or not
    // (the live note's cross-mic dedup keeps the louder copy by it; an ungrouped caption meters
    // itself with it). Additive and absent-when-absent: a partial, or a final from a worker that
    // reports no level, is unchanged.
    const groupId = sessionEcho?.captureGroupId;
    const micId = sessionEcho?.micId;
    const grouped = groupId !== undefined && micId !== undefined;
    let levelDbfs: number | undefined;
    if (isFinal && data.level_dbfs != null && data.level_dbfs !== '') {
      const parsedLevel = Number(data.level_dbfs);
      if (Number.isFinite(parsedLevel)) levelDbfs = parsedLevel;
    }
    const wall = grouped ? sessionEcho?.wallClock?.(startTime, endTime) : undefined;

    // TASK-985 M-03 — decode wall time for THIS utterance, in ms. Guarded the same way every
    // other numeric field here is: a non-numeric or negative value is read as "not reported"
    // rather than relayed as a number a dashboard would then average.
    let inferenceMs: number | undefined;
    if (data.inference_ms != null && data.inference_ms !== '') {
      const parsedInference = Number.parseFloat(data.inference_ms);
      if (Number.isFinite(parsedInference) && parsedInference >= 0) {
        inferenceMs = parsedInference;
      }
    }

    // TASK-951 R2 (clarified) — the metadata in force over THIS segment's audio, asked for at
    // EMIT time so a mid-utterance microphone change is reported on the utterance it happened
    // during. `undefined` when the session declared an accessor but nothing was ever set (and
    // when it declared none at all), which is the difference between "no spans" and `[]`.
    const metadataSpans = sessionEcho?.metadataSpans?.(startTime, endTime);
    // The ONE object the segment is reported under — the v1 shape (`metadata.mic_id`) that an
    // integrator's speaker-labelling code already reads: the value in force over the largest
    // share of the segment (a tie goes to the earlier). The exact bounds ride beside it as
    // `metadataSpans`, for the consumer that wants to split a segment that straddled a switch.
    const metadata = metadataSpans && metadataSpans.length > 0 ? metadataInForce(metadataSpans) : undefined;
    // Derive the human-readable label ONCE here (the single canonical seam) so vox/admin consumers
    // read it off the wire, not re-derive. TASK-1100 AC-5 — a DECLARATION wins over the diarizer:
    // declared role (as the tenant display label) → declared `speaker_label` → diarizer → none. Not
    // gated by a capture group (PB-3); `speakerId` still carries the raw diarizer cluster.
    const { speakerLabel, speakerRole } = resolveSpeakerAttribution({
      metadata,
      sessionRole: sessionEcho?.speakerRole,
      diarizerLabel: deriveSpeakerLabel(speakerId),
      displayLabels: sessionEcho?.speakerRoleDisplayLabels,
    });

    subject.next({
      type: 'transcript',
      text: data.text || '',
      startTime,
      endTime,
      isFinal,
      ...(stableChars != null ? { stableChars } : {}),
      ...(utteranceIndex != null ? { utteranceIndex } : {}),
      ...(resultType ? { resultType } : {}),
      ...(englishText ? { englishText } : {}),
      ...(detectedLanguage ? { detectedLanguage } : {}),
      ...(speakerId ? { speakerId } : {}),
      ...(speakerLabel ? { speakerLabel } : {}),
      // TASK-1100 — present only when a role was declared, so an undeclared session's wire is unchanged.
      ...(speakerRole ? { speakerRole } : {}),
      ...(grouped ? { captureGroupId: groupId, micId } : {}),
      ...(wall ? { wallStartMs: wall.wallStartMs, wallEndMs: wall.wallEndMs } : {}),
      ...(levelDbfs !== undefined ? { levelDbfs } : {}),
      ...(criticalTermFlags.length > 0 ? { criticalTermFlags } : {}),
      ...(speakerConfidence != null && !isNaN(speakerConfidence) ? { speakerConfidence } : {}),
      ...(wordTimestamps ? { wordTimestamps } : {}),
      // TASK-985 M-03 — the per-utterance decode cost STT already publishes
      // (`schemas.py` `inference_ms`). It was parsed into `data` here and then dropped before
      // the message was constructed, so the ONE number that separates "the model is slow" from
      // "the transport is slow" never left this function. Additive and absent-when-absent, so
      // an older worker's wire is unchanged.
      ...(inferenceMs != null ? { inferenceMs } : {}),
      // TASK-951 R2 (D-8) — the session's client-declared context, VERBATIM, and the
      // gateway's session epoch. Spread LAST but they cannot collide: `context` and
      // `sessionEpochMs` are gateway-owned names that `apps/stt` never publishes on
      // `stt:result` (no Python change was needed for this ticket, by design).
      //
      // Both ride only on a session that declared a context, so a session without one
      // emits exactly the fields it emitted before this ticket.
      ...(sessionEcho?.context ? { context: sessionEcho.context } : {}),
      ...(sessionEcho?.context && sessionEcho.sessionEpochMs != null ? { sessionEpochMs: sessionEcho.sessionEpochMs } : {}),
      // TASK-951 R2 (clarified) — the time-synced half, in two keys derived from ONE timeline
      // read: `metadata` is the object in force over this segment (flat, verbatim — the shape
      // the v1 pipeline echoed), `metadataSpans` its exact bounds within the segment. Both are
      // spread only when something was ever declared: a session that never sent a `metadata`
      // frame must not start shipping an empty object or array to every consumer that has been
      // parsing this wire for a year. Independent of `context` above — a client may use either,
      // both or neither.
      ...(metadata ? { metadata } : {}),
      ...(metadataSpans && metadataSpans.length > 0 ? { metadataSpans } : {}),
    });
    return false;
  }
}

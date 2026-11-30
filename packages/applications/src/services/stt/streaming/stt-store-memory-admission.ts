import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { Counter, Gauge, register } from 'prom-client';
import { IAppSettingsService } from '../../baseServices/_meta/appSettings';
import { IConfigService } from '../../baseServices/_meta/config';
import { createRedisClient } from '../../baseServices/redis/connection/redis-client.factory';
import { STT_AUDIO_SHED_RETRY_AFTER_MS_KEY, STT_GATEWAY_DEFAULTS } from '../../settings-registry/descriptors/stt-gateway.descriptors';
import {
  isSttStoreMemoryFraction,
  STT_CAPACITY_STORE_MEMORY_FRACTION_KEY,
  STT_CAPACITY_STORE_MEMORY_FRACTION_SETTING,
} from '../../settings-registry/descriptors/stt-runtime.descriptors';
import { SttCapacityExceededException } from './stt-capacity';

/**
 * TASK-1184 W8 F9 (OD-W7-47) — memory-based admission of NEW live-transcription sessions.
 *
 * E-9 r2: above the ASR knee the unconsumed audio backlog is not trimmed (by design, a slow
 * consumer keeps its entries), so with no fleet cap it grew Valkey to `maxmemory` (noeviction).
 * Every write was then refused for ~343 s and 35 of 100 sessions lost audio. This guard refuses a
 * NEW session while the store's used memory is at or above the governed fraction
 * (`stt.capacity.storeMemoryMaxFraction`, default 0.8) of `maxmemory`, so the sessions already
 * admitted keep the head-room. It works whether the fleet cap is unset or set too high.
 *
 * - **Where:** `StreamingSessionService.createSession`, first statement. A create is the only
 *   admission of a new session (the controller mints a fresh id per `POST stream/session`); a
 *   resume or reconnect is a WS handshake on an existing id and never reaches it.
 * - **Cached:** `INFO memory` is read every {@link STORE_MEMORY_SAMPLE_INTERVAL_MS} on the
 *   `command` role (its own connection); an admission reads the cached sample, never Redis.
 * - **Fail-open:** no Redis configured, no sample yet, a sample older than
 *   {@link STORE_MEMORY_SAMPLE_STALE_AFTER_MS}, an unreadable reply, or `maxmemory` 0 → admit. A
 *   dead store is already refused by the store-outage paths; this guard only adds pressure.
 * - **Topology:** standalone and Sentinel read the one primary the connection resolves (Sentinel's
 *   `role: 'master'`). Cluster reads EVERY primary and the fullest decides: audio streams are keyed
 *   per session (`{<sid>}`), so they spread over all slots, and a new session's keys may land on
 *   any primary — the one closest to OOM is the one a new session can push over.
 * - **Refusal body:** the existing `STT_CAPACITY_EXCEEDED` 429 with `scope: 'store_memory'`,
 *   `used` and `limit` in PERCENT of `maxmemory` (one decimal), and `retryAfterSeconds` from the
 *   governed store back-off `sttStreaming.audioShedRetryAfterMs` (ms → s rounded up, floor 1).
 */

/** Sampling cadence (protocol constant): fresh enough to stop a ramp, cheap enough to ignore. */
export const STORE_MEMORY_SAMPLE_INTERVAL_MS = 2_000;
/** A sample older than three intervals is not trusted (fail-open). */
export const STORE_MEMORY_SAMPLE_STALE_AFTER_MS = 3 * STORE_MEMORY_SAMPLE_INTERVAL_MS;

/** The gateway's view of store memory: used / maxmemory of the fullest primary. Absent = unbounded or unreadable. */
export const STT_GATEWAY_STORE_MEMORY_USED_RATIO = 'stt_gateway_store_memory_used_ratio';
/** New sessions refused by this guard. */
export const STT_GATEWAY_STORE_MEMORY_REFUSED_TOTAL = 'stt_gateway_store_memory_refused_total';

/**
 * Labelled (`store="realtime"`, one value) only so the series can be ABSENT: prom-client always
 * exposes an unlabelled gauge, and a 0 would read as "empty store" to an alert.
 */
export const sttGatewayStoreMemoryUsedRatio: Gauge<'store'> =
  (register.getSingleMetric(STT_GATEWAY_STORE_MEMORY_USED_RATIO) as Gauge<'store'> | undefined) ??
  new Gauge({
    name: STT_GATEWAY_STORE_MEMORY_USED_RATIO,
    help: 'Realtime store used_memory / maxmemory as this gateway last sampled it (fullest primary on a Cluster). No sample when maxmemory is 0 or INFO cannot be read.',
    labelNames: ['store'] as const,
    registers: [register],
  });

const RATIO_LABELS = { store: 'realtime' } as const;

export const sttGatewayStoreMemoryRefusedTotal: Counter<string> =
  (register.getSingleMetric(STT_GATEWAY_STORE_MEMORY_REFUSED_TOTAL) as Counter<string> | undefined) ??
  new Counter({
    name: STT_GATEWAY_STORE_MEMORY_REFUSED_TOTAL,
    help: 'New live-transcription sessions refused (429 STT_CAPACITY_EXCEEDED, scope store_memory) because the realtime store was near maxmemory.',
    registers: [register],
  });

/** One node that answers `INFO memory`; ioredis satisfies it. */
export interface StoreMemoryNode {
  info(section: 'memory'): Promise<string>;
}

/** The client: a node, or an ioredis `Cluster` (which exposes its primaries). */
export interface StoreMemoryRedis extends StoreMemoryNode {
  nodes?(role: 'master'): StoreMemoryNode[];
}

/** `used_memory` and `maxmemory` off an `INFO memory` reply, or `null` when either is missing. */
export function parseInfoMemory(raw: string): { usedBytes: number; maxBytes: number } | null {
  const field = (name: string): number | null => {
    const match = new RegExp(`^${name}:(\\d+)\\s*$`, 'm').exec(raw ?? '');
    return match ? Number(match[1]) : null;
  };
  const usedBytes = field('used_memory');
  const maxBytes = field('maxmemory');
  return usedBytes === null || maxBytes === null ? null : { usedBytes, maxBytes };
}

interface StoreMemorySample {
  /** used / maxmemory of the fullest bounded primary; `null` = no primary has a maxmemory. */
  ratio: number | null;
  at: number;
}

type SettingsReader = Pick<IAppSettingsService, 'hasSetting' | 'getValueWithDefault'>;

interface AdmissionOptions {
  appSettings?: SettingsReader;
  now?: () => number;
}

const percent = (fraction: number): number => Math.round(fraction * 1000) / 10;

@Injectable()
export class SttStoreMemoryAdmission implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SttStoreMemoryAdmission.name);
  private redis: StoreMemoryRedis | null = null;
  private ownedClient: { quit(): Promise<unknown> } | null = null;
  private timer: NodeJS.Timeout | null = null;
  private sampling = false;
  private last: StoreMemorySample | null = null;
  private now: () => number = Date.now;
  private settings?: SettingsReader;

  constructor(
    @Optional() @Inject(IConfigService) private readonly configService?: IConfigService,
    @Optional() @Inject(IAppSettingsService) appSettings?: IAppSettingsService,
  ) {
    this.settings = appSettings;
  }

  /** Tests hand in their own client and clock; no timer is started. */
  static withClient(client: StoreMemoryRedis, options: AdmissionOptions = {}): SttStoreMemoryAdmission {
    const admission = new SttStoreMemoryAdmission();
    admission.redis = client;
    admission.settings = options.appSettings;
    if (options.now) admission.now = options.now;
    return admission;
  }

  onModuleInit(): void {
    if (this.redis || !this.configService?.isRedisConfigured()) return;
    // The `command` role, its own connection: INFO is not a write, so it answers even at OOM.
    const client = createRedisClient(this.configService.getRedisConnectionSpec(), 'command', {
      connectionName: 'hope-stt-store-memory',
      overrides: { lazyConnect: false },
    });
    client.on('error', (err: Error) => this.logger.debug({ message: 'STT store-memory sampler Redis error', error: err.message }));
    this.redis = client as unknown as StoreMemoryRedis;
    this.ownedClient = client;
    void this.sample();
    this.timer = setInterval(() => void this.sample(), STORE_MEMORY_SAMPLE_INTERVAL_MS);
    this.timer.unref?.();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.ownedClient) await this.ownedClient.quit().catch(() => {}); // swallow-ok: shutdown; the socket closes either way
    this.ownedClient = null;
    this.redis = null;
  }

  /** False without Redis: the guard never refuses. */
  get enabled(): boolean {
    return this.redis !== null;
  }

  /** The governed fraction, per call; a missing, unreadable or out-of-bounds row is the default. */
  threshold(): number {
    const fallback = STT_CAPACITY_STORE_MEMORY_FRACTION_SETTING.default as number;
    try {
      if (!this.settings?.hasSetting(STT_CAPACITY_STORE_MEMORY_FRACTION_KEY)) return fallback;
      const value = this.settings.getValueWithDefault<unknown>(STT_CAPACITY_STORE_MEMORY_FRACTION_KEY, fallback);
      return isSttStoreMemoryFraction(value) ? value : fallback;
    } catch {
      return fallback;
    }
  }

  /** One `INFO memory` round. Never throws; a failed round leaves the last sample to go stale. */
  async sample(): Promise<void> {
    const redis = this.redis;
    if (!redis || this.sampling) return;
    this.sampling = true;
    try {
      const nodes = typeof redis.nodes === 'function' ? redis.nodes('master') : [redis];
      const replies = await Promise.allSettled(nodes.map((n) => n.info('memory')));
      let answered = false;
      let ratio: number | null = null;
      for (const reply of replies) {
        const parsed = reply.status === 'fulfilled' ? parseInfoMemory(reply.value) : null;
        if (!parsed) continue;
        answered = true;
        if (parsed.maxBytes > 0) ratio = Math.max(ratio ?? 0, parsed.usedBytes / parsed.maxBytes);
      }
      if (!answered) {
        sttGatewayStoreMemoryUsedRatio.reset();
        return;
      }
      this.last = { ratio, at: this.now() };
      if (ratio === null) sttGatewayStoreMemoryUsedRatio.reset();
      else sttGatewayStoreMemoryUsedRatio.set(RATIO_LABELS, ratio);
    } catch (error) {
      sttGatewayStoreMemoryUsedRatio.reset();
      this.logger.debug({ message: 'STT store-memory sample failed', error: (error as Error)?.message });
    } finally {
      this.sampling = false;
    }
  }

  /**
   * Refuse a NEW session while the store is at or above the threshold. Only
   * `StreamingSessionService.createSession` calls this; never call it on a resume.
   */
  assertAdmitsNewSession(): void {
    const sample = this.last;
    if (!sample || sample.ratio === null || this.now() - sample.at > STORE_MEMORY_SAMPLE_STALE_AFTER_MS) return;
    const limit = this.threshold();
    if (sample.ratio < limit) return;
    sttGatewayStoreMemoryRefusedTotal.inc();
    throw new SttCapacityExceededException({
      scope: 'store_memory',
      used: percent(sample.ratio),
      limit: percent(limit),
      retryAfterSeconds: this.retryAfterSeconds(),
    });
  }

  /** `sttStreaming.audioShedRetryAfterMs` in whole seconds (≥ 1): the gateway's store back-off. */
  private retryAfterSeconds(): number {
    const fallback = STT_GATEWAY_DEFAULTS[STT_AUDIO_SHED_RETRY_AFTER_MS_KEY];
    let ms: unknown = fallback;
    try {
      if (this.settings?.hasSetting(STT_AUDIO_SHED_RETRY_AFTER_MS_KEY))
        ms = this.settings.getValueWithDefault<number>(STT_AUDIO_SHED_RETRY_AFTER_MS_KEY, fallback);
    } catch {
      ms = fallback;
    }
    const value = typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? ms : fallback;
    return Math.max(1, Math.ceil(value / 1000));
  }
}

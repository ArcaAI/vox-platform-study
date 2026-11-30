import { ConflictException, HttpStatus, Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { Agent as HttpAgent } from 'node:http';
import { IAppSettingsService } from '../../baseServices/_meta/appSettings';
import { IConfigService } from '../../baseServices/_meta/config';
import { createRedisClient } from '../../baseServices/redis/connection/redis-client.factory';
import {
  STT_OWNER_ROUTING_KEY,
  STT_PLACEMENT_MODE_KEY,
  STT_ROUTING_DEFAULTS,
  type SttPlacementMode,
} from '../../settings-registry/descriptors/stt-gateway.descriptors';
import { sttStreamKeys } from './stt-stream-keys';

/**
 * TASK-1184 W8 lane B (plan §1(c), §1(d); frozen contract C-W8-1..6) — which STT worker the
 * gateway calls for a session.
 *
 * Before W8 every gateway → STT call went through the ClusterIP Service, so a session's status,
 * switch and teardown landed on whichever pod kube-proxy picked, and Node's keep-alive agent
 * pinned creates to a few pods (59/100 sessions late at STT ×3). This router reads what apps/stt
 * publishes in Redis:
 *
 * - **Owner** (per-session calls): the lease `stt:wo:{<sid>}:lease` = `"<wid>|<epoch>"`, then that
 *   worker's address `{stt:admission}:addrs[wid]` if its heartbeat (`:workers` score) is live.
 *   With no lease, the session hash `worker_id`. Otherwise `null`: the caller uses the Service.
 * - **Placement** (creates): power-of-two-choices over the live workers that publish an address
 *   (apps/stt removes it while draining). Load = the worker's count of `:owners` values divided by
 *   its `:capacity`.
 * - **Epoch** (C-W8-6): STT's segment/transcript writes carry `X-Hope-Session-Epoch`; one lower
 *   than the current lease's is a write from a fenced-out worker.
 *
 * Every read is best-effort: a Redis error is a Service fallback (or "not stale"), never a failed
 * clinical call. Only reads: the gateway never writes these keys. Each command names one key, so
 * the lease (session slot) and the admission keys (`{stt:admission}` slot) never meet in a
 * multi-key command on a Cluster.
 */

/** Request header on an owner-routed call (C-W8-3). STT answers 421 when it does not hold the session. */
export const STT_OWNER_ROUTED_HEADER = 'X-Hope-Owner-Routed';
/** STT's epoch on a segment/transcript write to the gateway (C-W8-6). */
export const STT_SESSION_EPOCH_HEADER = 'X-Hope-Session-Epoch';
/** The 421 body code from a worker that does not hold the session (C-W8-3). */
export const STT_SESSION_NOT_OWNED_CODE = 'STT_SESSION_NOT_OWNED';
/** The 409 body code for a duplicate create held by another worker (C-W8-3). */
export const STT_SESSION_OWNED_CODE = 'STT_SESSION_OWNED';
/** The gateway's 409 code for a write carrying a stale epoch (C-W8-6). */
export const STT_EPOCH_STALE_CODE = 'STT_EPOCH_STALE';

/** C-W8-1 — apps/stt `worker_lease.py` `lease_key` / `epoch_key`. */
export const sttSessionLeaseKey = (sessionId: string): string => `stt:wo:{${sessionId}}:lease`;
export const sttSessionEpochKey = (sessionId: string): string => `stt:wo:{${sessionId}}:epoch`;
/** C-W8-4 — apps/stt `redis_streams.py` `worker_key`; gains field `addr`. */
export const sttWorkerKey = (workerId: string): string => `stt:worker:${workerId}`;

/** C-W8-2 — apps/stt `fleet_admission.py` `admission_keys()` plus the new `:addrs`. */
export const STT_ADMISSION_HASH_TAG = '{stt:admission}';
export const STT_ADMISSION_KEYS = {
  /** ZSET sid → lease expiry (ms). */
  leases: `${STT_ADMISSION_HASH_TAG}:leases`,
  /** HASH sid → `"wid|tenant"`. */
  owners: `${STT_ADMISSION_HASH_TAG}:owners`,
  /** HASH tenant → live lease count. */
  tenants: `${STT_ADMISSION_HASH_TAG}:tenants`,
  /** ZSET wid → heartbeat expiry (ms). */
  workers: `${STT_ADMISSION_HASH_TAG}:workers`,
  /** HASH wid → declared max streams. */
  capacity: `${STT_ADMISSION_HASH_TAG}:capacity`,
  /** HASH wid → `http://<POD_IP>:8861`; removed while the worker drains. */
  addrs: `${STT_ADMISSION_HASH_TAG}:addrs`,
} as const;

/** A worker the gateway may call directly. */
export interface SttWorkerTarget {
  workerId: string;
  baseUrl: string;
}

/** The read commands the router uses; ioredis satisfies it. */
export interface SttFleetRedis {
  get(key: string): Promise<string | null>;
  hget(key: string, field: string): Promise<string | null>;
  hgetall(key: string): Promise<Record<string, string>>;
  hvals(key: string): Promise<string[]>;
  zscore(key: string, member: string): Promise<string | null>;
  zrangebyscore(key: string, min: number | string, max: number | string): Promise<string[]>;
}

/** A write from STT carrying an epoch older than the session's current lease (C-W8-6). */
export class SttEpochStaleException extends ConflictException {
  constructor() {
    super({
      statusCode: HttpStatus.CONFLICT,
      code: STT_EPOCH_STALE_CODE,
      message: 'This STT worker no longer holds the session; the write was refused.',
    });
  }
}

/** A create for a session another live worker holds (C-W8-3): STT's 409 `STT_SESSION_OWNED`. */
export class SttSessionOwnedException extends ConflictException {
  constructor(readonly ownerWorkerId: string | null) {
    super({
      statusCode: HttpStatus.CONFLICT,
      code: STT_SESSION_OWNED_CODE,
      message: 'This session is already held by another STT worker.',
      ownerWorkerId,
    });
  }
}

/** `"<wid>|<epoch>"` → its parts, or `null` for anything else. */
export function parseSttLease(raw: string | null): { workerId: string; epoch: number } | null {
  if (!raw) return null;
  const at = raw.lastIndexOf('|');
  if (at <= 0) return null;
  const epoch = Number(raw.slice(at + 1));
  return Number.isSafeInteger(epoch) ? { workerId: raw.slice(0, at), epoch } : null;
}

/**
 * Pod-IP calls use their own agent with NO keep-alive: one connection per call, closed after it.
 * The process-wide agent keeps sockets open (Node ≥ 19), which is what pinned creates to a few
 * pods behind the Service; per-session calls are rare enough that a handshake each is cheap.
 */
const DIRECT_HTTP_AGENT = new HttpAgent({ keepAlive: false });

interface RouterOptions {
  appSettings?: IAppSettingsService;
  /** Uniform in [0, 1). Injected so placement tests are seeded. */
  random?: () => number;
  now?: () => number;
}

@Injectable()
export class SttOwnerRouter implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SttOwnerRouter.name);
  private redis: SttFleetRedis | null = null;
  private ownedClient: { quit(): Promise<unknown> } | null = null;
  private random: () => number = Math.random;
  private now: () => number = Date.now;

  constructor(
    @Optional() @Inject(IConfigService) private readonly configService?: IConfigService,
    @Optional() @Inject(IAppSettingsService) private appSettings?: IAppSettingsService,
  ) {}

  /** Tests hand in their own client. */
  static withClient(client: SttFleetRedis, options: RouterOptions = {}): SttOwnerRouter {
    const router = new SttOwnerRouter(undefined, options.appSettings);
    router.redis = client;
    if (options.random) router.random = options.random;
    if (options.now) router.now = options.now;
    return router;
  }

  onModuleInit(): void {
    if (this.redis || !this.configService?.isRedisConfigured()) return;
    // The `command` role: bounded retries, no blocking calls.
    const client = createRedisClient(this.configService.getRedisConnectionSpec(), 'command', {
      connectionName: 'hope-stt-owner-router',
      overrides: { lazyConnect: false },
    });
    client.on('error', (err: Error) => this.logger.debug({ message: 'STT owner-router Redis error', error: err.message }));
    this.redis = client as unknown as SttFleetRedis;
    this.ownedClient = client;
  }

  async onModuleDestroy(): Promise<void> {
    if (this.ownedClient) await this.ownedClient.quit().catch(() => {}); // swallow-ok: shutdown; the socket closes either way
    this.ownedClient = null;
    this.redis = null;
  }

  /** False without Redis: every call goes through the Service, as before W8. */
  get enabled(): boolean {
    return this.redis !== null;
  }

  /** The agent for pod-IP calls (no keep-alive). */
  get directHttpAgent(): HttpAgent {
    return DIRECT_HTTP_AGENT;
  }

  /** `sttStreaming.placementMode`, per call; an unknown value is the default. */
  placementMode(): SttPlacementMode {
    const fallback = STT_ROUTING_DEFAULTS[STT_PLACEMENT_MODE_KEY];
    const value = this.appSettings?.getValueWithDefault<unknown>(STT_PLACEMENT_MODE_KEY, fallback) ?? fallback;
    return value === 'service' || value === 'p2c' ? value : fallback;
  }

  /** `sttStreaming.ownerRouting`, per call; only an explicit `false` turns it off. */
  ownerRoutingOn(): boolean {
    const fallback = STT_ROUTING_DEFAULTS[STT_OWNER_ROUTING_KEY];
    return (this.appSettings?.getValueWithDefault<unknown>(STT_OWNER_ROUTING_KEY, fallback) ?? fallback) !== false;
  }

  /** The worker holding `sessionId`, or `null` (call the Service). */
  async resolveOwner(sessionId: string): Promise<SttWorkerTarget | null> {
    const redis = this.redis;
    if (!redis) return null;
    try {
      const lease = parseSttLease(await redis.get(sttSessionLeaseKey(sessionId)));
      // A live lease names the owner even when it cannot be called directly (an old pod, or a
      // dead one about to be taken over): the Service is then the right route, not the hash.
      const workerId = lease ? lease.workerId : await redis.hget(sttStreamKeys(sessionId).session, 'worker_id');
      if (!workerId) return null;
      return await this.callable(redis, workerId);
    } catch (error) {
      this.logger.debug({ message: 'STT owner lookup failed; using the Service', sessionId, error: errorMessage(error) });
      return null;
    }
  }

  /** A named worker's address if it publishes one and its heartbeat is live (draining or gone: `null`). */
  async resolveWorker(workerId: string): Promise<SttWorkerTarget | null> {
    const redis = this.redis;
    if (!redis) return null;
    try {
      return await this.callable(redis, workerId);
    } catch (error) {
      this.logger.debug({ message: 'STT worker lookup failed', workerId, error: errorMessage(error) });
      return null;
    }
  }

  /**
   * Two random live, addressed workers not in `exclude`, the less loaded first (power of two
   * choices). One when only one qualifies; none when none does (or Redis cannot answer).
   */
  async placementCandidates(exclude: ReadonlySet<string>): Promise<SttWorkerTarget[]> {
    const redis = this.redis;
    if (!redis) return [];
    try {
      const [alive, addrs, capacity, owners] = await Promise.all([
        redis.zrangebyscore(STT_ADMISSION_KEYS.workers, `(${this.now()}`, '+inf'),
        redis.hgetall(STT_ADMISSION_KEYS.addrs),
        redis.hgetall(STT_ADMISSION_KEYS.capacity),
        redis.hvals(STT_ADMISSION_KEYS.owners),
      ]);
      const pool = alive.filter((wid) => !exclude.has(wid) && Boolean(addrs[wid])).sort();
      if (pool.length === 0) return [];
      const first = pool.splice(this.pick(pool.length), 1)[0]!;
      const picks = pool.length > 0 ? [first, pool[this.pick(pool.length)]!] : [first];

      const held = new Map<string, number>();
      for (const owner of owners) {
        const wid = owner.slice(0, owner.lastIndexOf('|'));
        held.set(wid, (held.get(wid) ?? 0) + 1);
      }
      const load = (wid: string): number => {
        const cap = Number(capacity[wid]);
        return Number.isFinite(cap) && cap > 0 ? (held.get(wid) ?? 0) / cap : Infinity;
      };
      if (picks.length === 2 && load(picks[1]!) < load(picks[0]!)) picks.reverse();
      return picks.map((workerId) => ({ workerId, baseUrl: addrs[workerId]! }));
    } catch (error) {
      this.logger.debug({ message: 'STT placement read failed; using the Service', error: errorMessage(error) });
      return [];
    }
  }

  /**
   * C-W8-6 — whether `epoch` is older than the session's current lease. No lease (an ended or a
   * pre-W8 session) or an unreachable Redis is not stale: the gateway cannot prove it, and a
   * refused final is a lost one.
   */
  async isEpochStale(sessionId: string, epoch: number): Promise<boolean> {
    const redis = this.redis;
    if (!redis) return false;
    try {
      const lease = parseSttLease(await redis.get(sttSessionLeaseKey(sessionId)));
      return lease !== null && epoch < lease.epoch;
    } catch (error) {
      this.logger.debug({ message: 'STT epoch check could not read the lease; accepting the write', sessionId, error: errorMessage(error) });
      return false;
    }
  }

  private pick(size: number): number {
    return Math.min(size - 1, Math.floor(this.random() * size));
  }

  /** `workerId`'s address if it publishes one and its heartbeat is live. */
  private async callable(redis: SttFleetRedis, workerId: string): Promise<SttWorkerTarget | null> {
    const [addr, expiry] = await Promise.all([redis.hget(STT_ADMISSION_KEYS.addrs, workerId), redis.zscore(STT_ADMISSION_KEYS.workers, workerId)]);
    if (!addr || expiry === null || Number(expiry) <= this.now()) return null;
    return { workerId, baseUrl: addr };
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

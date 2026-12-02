import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import type Redis from 'ioredis';
import { IConfigService } from '../../../baseServices/_meta/config';
import { createRedisClient } from '../../../baseServices/redis/connection/redis-client.factory';

/**
 * TASK-1184 W3 (OD-12, §5.4) — the realtime gateway's session state, OUTSIDE pod memory.
 *
 * A gateway pod used to hold a live session's result seq, its resume ring (200) and its grace
 * timer in a `Map`, so a client that reconnected onto ANOTHER pod was refused (`freshlyCreated`),
 * and a rollout lost every session. This store keeps what a different pod needs to continue the
 * session: the result seq, the bounded result ring, the audio-ack progress, the grace deadline —
 * and an OWNER LEASE with an epoch FENCING TOKEN.
 *
 * ## Fencing
 *
 * Every handshake CLAIMS the session: the epoch is incremented atomically and the claimant becomes
 * the owner. Every later write is a Lua compare-and-set on that epoch, so a pod that lost the
 * session (a client that reconnected elsewhere while this pod was paused, partitioned or simply
 * slower) has its next write refused and learns it must let go — it closes its socket 4409 and
 * drops its copy WITHOUT finalizing the upstream. A TTL alone cannot do this: a paused owner wakes
 * up still believing it owns the session.
 *
 * ## Keys (new in TASK-1184, hash-tagged so both live in one Cluster slot — OD-6)
 *
 * - `stt:gw:{<sid>}:state` — hash: `epoch`, `owner`, `userId`, `tenantId`, `resultSeq`,
 *   `audioAckSeq`, `highestForwardedSeq`, `graceDeadlineMs`.
 * - `stt:gw:{<sid>}:ring` — list of JSON result entries, newest last, `LTRIM`med to the ring bound.
 *
 * Every script names both keys in `KEYS`, so each call is single-slot. Both carry the same TTL,
 * refreshed on every write: the state outlives a pod by at most that TTL. The ring holds
 * transcript text (PHI), the same text `stt:result:<sid>` already holds; it lives no longer than
 * the session's resume window.
 */

/** One buffered result, as the gateway's resume ring holds it. */
export interface StoredResultEntry {
  seq: number;
  msg: { type: string; seq?: number; [key: string]: unknown };
  utteranceIndex?: number;
  isFinal: boolean;
  atMs: number;
}

/** What the previous owner left behind — present only when the session was claimed before. */
export interface SttSessionSnapshot {
  /** The epoch the PREVIOUS owner held. */
  priorEpoch: number;
  priorOwner: string;
  resultSeq: number;
  audioAckSeq: number;
  highestForwardedSeq: number;
  graceDeadlineMs?: number;
  ring: StoredResultEntry[];
}

export type SttSessionClaim =
  | { outcome: 'claimed'; epoch: number; snapshot: SttSessionSnapshot | null }
  /** The stored session belongs to a different user: refuse with the generic handshake failure (404-over-403). */
  | { outcome: 'not-owner' };

export interface ISttSessionStateStore {
  /** False when no Redis is configured: the gateway then keeps sessions pod-local, as before. */
  readonly enabled: boolean;
  claim(input: { sessionId: string; owner: string; userId: string; tenantId: string | null; ttlMs: number }): Promise<SttSessionClaim>;
  /** Append one result and advance `resultSeq`. `false` = fenced out (another owner holds the session). */
  appendResult(sessionId: string, epoch: number, entry: StoredResultEntry, ringMax: number, ttlMs: number): Promise<boolean>;
  /** Record audio durability progress. `false` = fenced out. */
  setAudioProgress(sessionId: string, epoch: number, audioAckSeq: number, highestForwardedSeq: number, ttlMs: number): Promise<boolean>;
  /** Refresh the TTL (and prove ownership). `false` = fenced out. */
  renew(sessionId: string, epoch: number, ttlMs: number): Promise<boolean>;
  /** The socket dropped: record when the grace window ends. `false` = fenced out. */
  markGrace(sessionId: string, epoch: number, graceDeadlineMs: number, ttlMs: number): Promise<boolean>;
  /** Drain: give the session up (owner cleared) but KEEP its state for the pod that resumes it. */
  release(sessionId: string, epoch: number, ttlMs: number): Promise<boolean>;
  /** Finalize: delete the state. `false` = fenced out (someone else owns it now — do not finalize). */
  remove(sessionId: string, epoch: number): Promise<boolean>;
}

export const ISttSessionStateStore = Symbol('ISttSessionStateStore');

export const sttSessionStateKey = (sessionId: string): string => `stt:gw:{${sessionId}}:state`;
export const sttSessionRingKey = (sessionId: string): string => `stt:gw:{${sessionId}}:ring`;

// ---------------------------------------------------------------------------------------------
// Lua. KEYS[1] = state hash, KEYS[2] = ring list. Fenced scripts take ARGV[1] = epoch.
// ---------------------------------------------------------------------------------------------

/** Refresh both keys' TTL (the ring may not exist yet). */
const TOUCH = `
local function touch(ttl)
  redis.call('PEXPIRE', KEYS[1], ttl)
  if redis.call('EXISTS', KEYS[2]) == 1 then redis.call('PEXPIRE', KEYS[2], ttl) end
end
`;

/** The compare-and-set every owner write starts with. */
const FENCE = `
if redis.call('HGET', KEYS[1], 'epoch') ~= ARGV[1] then return 0 end
`;

/** ARGV: owner, ttlMs, userId, tenantId. Returns {-1} (not the owner) or {epoch, priorHash, ring}. */
const CLAIM_SCRIPT = `${TOUCH}
local prior = redis.call('HGETALL', KEYS[1])
local storedUser = redis.call('HGET', KEYS[1], 'userId')
if storedUser and storedUser ~= ARGV[3] then return {-1} end
local epoch = redis.call('HINCRBY', KEYS[1], 'epoch', 1)
redis.call('HSET', KEYS[1], 'owner', ARGV[1], 'userId', ARGV[3], 'tenantId', ARGV[4])
redis.call('HDEL', KEYS[1], 'graceDeadlineMs')
touch(ARGV[2])
return {epoch, prior, redis.call('LRANGE', KEYS[2], 0, -1)}
`;

/** ARGV: epoch, ttlMs, entryJson, resultSeq, ringMax. */
const APPEND_SCRIPT = `${TOUCH}${FENCE}
redis.call('RPUSH', KEYS[2], ARGV[3])
redis.call('LTRIM', KEYS[2], -tonumber(ARGV[5]), -1)
redis.call('HSET', KEYS[1], 'resultSeq', ARGV[4])
touch(ARGV[2])
return 1
`;

/** ARGV: epoch, ttlMs, audioAckSeq, highestForwardedSeq. */
const PROGRESS_SCRIPT = `${TOUCH}${FENCE}
redis.call('HSET', KEYS[1], 'audioAckSeq', ARGV[3], 'highestForwardedSeq', ARGV[4])
touch(ARGV[2])
return 1
`;

/** ARGV: epoch, ttlMs. */
const RENEW_SCRIPT = `${TOUCH}${FENCE}
touch(ARGV[2])
return 1
`;

/** ARGV: epoch, ttlMs, graceDeadlineMs. */
const GRACE_SCRIPT = `${TOUCH}${FENCE}
redis.call('HSET', KEYS[1], 'graceDeadlineMs', ARGV[3])
touch(ARGV[2])
return 1
`;

/** ARGV: epoch, ttlMs. The owner is cleared; the epoch is NOT bumped (the next claim does that). */
const RELEASE_SCRIPT = `${TOUCH}${FENCE}
redis.call('HSET', KEYS[1], 'owner', '')
touch(ARGV[2])
return 1
`;

/** ARGV: epoch. */
const REMOVE_SCRIPT = `${FENCE}
redis.call('DEL', KEYS[1], KEYS[2])
return 1
`;

type ScriptName = 'sttGwClaim' | 'sttGwAppend' | 'sttGwProgress' | 'sttGwRenew' | 'sttGwGrace' | 'sttGwRelease' | 'sttGwRemove';

const SCRIPTS: Record<ScriptName, string> = {
  sttGwClaim: CLAIM_SCRIPT,
  sttGwAppend: APPEND_SCRIPT,
  sttGwProgress: PROGRESS_SCRIPT,
  sttGwRenew: RENEW_SCRIPT,
  sttGwGrace: GRACE_SCRIPT,
  sttGwRelease: RELEASE_SCRIPT,
  sttGwRemove: REMOVE_SCRIPT,
};

type ScriptClient = Redis & Record<ScriptName, (...args: (string | number)[]) => Promise<unknown>>;

/** Parse an `HGETALL` flat reply. */
function hashOf(flat: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!Array.isArray(flat)) return out;
  for (let i = 0; i + 1 < flat.length; i += 2) out[String(flat[i])] = String(flat[i + 1]);
  return out;
}

const int = (value: string | undefined): number => {
  const n = value === undefined ? NaN : Number.parseInt(value, 10);
  return Number.isFinite(n) ? n : 0;
};

function parseEntry(raw: unknown): StoredResultEntry | null {
  try {
    const parsed = JSON.parse(String(raw)) as StoredResultEntry;
    return typeof parsed?.seq === 'number' && parsed.msg ? parsed : null;
  } catch {
    return null;
  }
}

@Injectable()
export class SttSessionStateStore implements ISttSessionStateStore, OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SttSessionStateStore.name);
  private redis: ScriptClient | null = null;
  private ownsClient = false;

  constructor(@Optional() @Inject(IConfigService) private readonly configService?: IConfigService) {}

  /** Tests and tools hand in their own client; production builds one in `onModuleInit`. */
  static withClient(client: Redis): SttSessionStateStore {
    const store = new SttSessionStateStore();
    store.attach(client, false);
    return store;
  }

  onModuleInit(): void {
    if (this.redis || !this.configService?.isRedisConfigured()) return;
    // TASK-1184 W1 — the `command` role: bounded retries, READONLY reconnect, no blocking calls.
    const client = createRedisClient(this.configService.getRedisConnectionSpec(), 'command', {
      connectionName: 'hope-stt-session-state',
      overrides: { lazyConnect: false },
    });
    client.on('error', (err: Error) => this.logger.debug({ message: 'STT session-state Redis error', error: err.message }));
    this.attach(client, true);
  }

  async onModuleDestroy(): Promise<void> {
    if (this.redis && this.ownsClient) await this.redis.quit().catch(() => {});
    this.redis = null;
  }

  /** True when there is a Redis to keep the state in; without one the gateway runs pod-local, as before. */
  get enabled(): boolean {
    return this.redis !== null;
  }

  private attach(client: Redis, owns: boolean): void {
    for (const [name, lua] of Object.entries(SCRIPTS)) client.defineCommand(name, { numberOfKeys: 2, lua });
    this.redis = client as ScriptClient;
    this.ownsClient = owns;
  }

  private client(): ScriptClient {
    if (!this.redis) throw new Error('STT session-state store is not connected');
    return this.redis;
  }

  private keys(sessionId: string): [string, string] {
    return [sttSessionStateKey(sessionId), sttSessionRingKey(sessionId)];
  }

  async claim(input: { sessionId: string; owner: string; userId: string; tenantId: string | null; ttlMs: number }): Promise<SttSessionClaim> {
    const reply = (await this.client().sttGwClaim(...this.keys(input.sessionId), input.owner, input.ttlMs, input.userId, input.tenantId ?? '')) as unknown[];
    if (!Array.isArray(reply) || Number(reply[0]) === -1) return { outcome: 'not-owner' };
    const epoch = Number(reply[0]);
    const prior = hashOf(reply[1]);
    if (prior.epoch === undefined) return { outcome: 'claimed', epoch, snapshot: null };
    const ring = (Array.isArray(reply[2]) ? reply[2] : []).map(parseEntry).filter((e): e is StoredResultEntry => e !== null);
    const graceDeadlineMs = prior.graceDeadlineMs ? int(prior.graceDeadlineMs) : undefined;
    return {
      outcome: 'claimed',
      epoch,
      snapshot: {
        priorEpoch: int(prior.epoch),
        priorOwner: prior.owner ?? '',
        resultSeq: int(prior.resultSeq),
        audioAckSeq: int(prior.audioAckSeq),
        highestForwardedSeq: int(prior.highestForwardedSeq),
        ...(graceDeadlineMs ? { graceDeadlineMs } : {}),
        ring,
      },
    };
  }

  async appendResult(sessionId: string, epoch: number, entry: StoredResultEntry, ringMax: number, ttlMs: number): Promise<boolean> {
    return (await this.client().sttGwAppend(...this.keys(sessionId), epoch, ttlMs, JSON.stringify(entry), entry.seq, ringMax)) === 1;
  }

  async setAudioProgress(sessionId: string, epoch: number, audioAckSeq: number, highestForwardedSeq: number, ttlMs: number): Promise<boolean> {
    return (await this.client().sttGwProgress(...this.keys(sessionId), epoch, ttlMs, audioAckSeq, highestForwardedSeq)) === 1;
  }

  async renew(sessionId: string, epoch: number, ttlMs: number): Promise<boolean> {
    return (await this.client().sttGwRenew(...this.keys(sessionId), epoch, ttlMs)) === 1;
  }

  async markGrace(sessionId: string, epoch: number, graceDeadlineMs: number, ttlMs: number): Promise<boolean> {
    return (await this.client().sttGwGrace(...this.keys(sessionId), epoch, ttlMs, graceDeadlineMs)) === 1;
  }

  async release(sessionId: string, epoch: number, ttlMs: number): Promise<boolean> {
    return (await this.client().sttGwRelease(...this.keys(sessionId), epoch, ttlMs)) === 1;
  }

  async remove(sessionId: string, epoch: number): Promise<boolean> {
    return (await this.client().sttGwRemove(...this.keys(sessionId), epoch)) === 1;
  }
}

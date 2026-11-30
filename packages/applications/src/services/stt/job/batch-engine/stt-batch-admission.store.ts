/**
 * TASK-1184 W5 — the fleet-wide state behind batch fairness: per-tenant held queues and
 * in-flight sets.
 *
 * Redis holds an INDEX, not the truth. Postgres stays the source of truth: a held job is a QUEUED
 * row, and in-flight entries are reconciled against row statuses on every pass. Every key shares
 * the `{stt-batch}` hash tag, so the set stays on one Redis Cluster slot (OD-6) and a future
 * multi-key script is legal. Each command below touches ONE key. The pass itself is serialised by
 * a lock (`withLock`), not by a script.
 */
import { randomUUID } from 'node:crypto';
import type { IRedisCacheService } from '../../../baseServices/redis/redis-cache.service';

/** A held job. Identifiers only, like the workflow payload it becomes. */
export interface HeldBatchJob {
  jobId: string;
  tenantId: string;
  requestId?: string;
  traceparent?: string;
  tracestate?: string;
}

export interface BatchAdmissionStore {
  hold(tenantId: string, job: HeldBatchJob): Promise<void>;
  /** Puts a job back at the HEAD of its tenant's queue (a release that could not start it). */
  unpop(tenantId: string, job: HeldBatchJob): Promise<void>;
  popHeld(tenantId: string): Promise<HeldBatchJob | null>;
  heldCount(tenantId: string): Promise<number>;
  /** Tenants with held or in-flight work. */
  tenants(): Promise<string[]>;
  forgetTenant(tenantId: string): Promise<void>;
  inFlight(tenantId: string): Promise<string[]>;
  addInFlight(tenantId: string, jobId: string): Promise<void>;
  removeInFlight(tenantId: string, jobId: string): Promise<void>;
  getCursor(): Promise<string | null>;
  setCursor(cursor: string | null): Promise<void>;
  /** Runs `work` while holding the fleet-wide release lock; `undefined` when another pod holds it. */
  withLock<T>(work: () => Promise<T>): Promise<T | undefined>;
}

const PREFIX = 'stt-batch:{stt-batch}';
const TENANTS_KEY = `${PREFIX}:tenants`;
const CURSOR_KEY = `${PREFIX}:rr-cursor`;
const LOCK_KEY = `${PREFIX}:release-lock`;
const heldKey = (tenantId: string) => `${PREFIX}:held:${tenantId}`;
const inFlightKey = (tenantId: string) => `${PREFIX}:inflight:${tenantId}`;

/** Longest a release pass may hold the lock. A pass that dies releases it by expiry. */
const LOCK_TTL_MS = 30_000;

const LPOP_SCRIPT = "return redis.call('LPOP', KEYS[1])";
const LOCK_SCRIPT = "return redis.call('SET', KEYS[1], ARGV[1], 'NX', 'PX', ARGV[2])";
const UNLOCK_SCRIPT = "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end";

function parseHeld(raw: unknown): HeldBatchJob | null {
  if (typeof raw !== 'string') return null;
  try {
    const value = JSON.parse(raw) as Partial<HeldBatchJob>;
    return typeof value.jobId === 'string' && typeof value.tenantId === 'string' ? (value as HeldBatchJob) : null;
  } catch {
    // swallow-ok: a malformed entry is dropped; its row is still QUEUED in Postgres.
    return null;
  }
}

export class RedisBatchAdmissionStore implements BatchAdmissionStore {
  constructor(private readonly redis: IRedisCacheService) {}

  async hold(tenantId: string, job: HeldBatchJob): Promise<void> {
    await this.redis.rpush(heldKey(tenantId), JSON.stringify(job));
    await this.redis.sadd(TENANTS_KEY, tenantId);
  }

  async unpop(tenantId: string, job: HeldBatchJob): Promise<void> {
    await this.redis.lpush(heldKey(tenantId), JSON.stringify(job));
  }

  async popHeld(tenantId: string): Promise<HeldBatchJob | null> {
    return parseHeld(await this.redis.eval(LPOP_SCRIPT, 1, heldKey(tenantId)));
  }

  async heldCount(tenantId: string): Promise<number> {
    return (await this.redis.llen(heldKey(tenantId))) ?? 0;
  }

  tenants(): Promise<string[]> {
    return this.redis.smembers(TENANTS_KEY);
  }

  async forgetTenant(tenantId: string): Promise<void> {
    await this.redis.srem(TENANTS_KEY, tenantId);
  }

  inFlight(tenantId: string): Promise<string[]> {
    return this.redis.smembers(inFlightKey(tenantId));
  }

  async addInFlight(tenantId: string, jobId: string): Promise<void> {
    await this.redis.sadd(inFlightKey(tenantId), jobId);
    await this.redis.sadd(TENANTS_KEY, tenantId);
  }

  async removeInFlight(tenantId: string, jobId: string): Promise<void> {
    await this.redis.srem(inFlightKey(tenantId), jobId);
  }

  getCursor(): Promise<string | null> {
    return this.redis.get(CURSOR_KEY);
  }

  async setCursor(cursor: string | null): Promise<void> {
    if (cursor === null) await this.redis.del(CURSOR_KEY);
    else await this.redis.set(CURSOR_KEY, cursor);
  }

  async withLock<T>(work: () => Promise<T>): Promise<T | undefined> {
    const token = randomUUID();
    const acquired = await this.redis.eval(LOCK_SCRIPT, 1, LOCK_KEY, token, LOCK_TTL_MS);
    if (acquired !== 'OK') return undefined;
    try {
      return await work();
    } finally {
      await this.redis.eval(UNLOCK_SCRIPT, 1, LOCK_KEY, token);
    }
  }
}

/** The same contract in memory: tests, and the simulation the fairness AC runs on. */
export class InMemoryBatchAdmissionStore implements BatchAdmissionStore {
  private readonly held = new Map<string, HeldBatchJob[]>();
  private readonly flying = new Map<string, Set<string>>();
  private readonly known = new Set<string>();
  private cursor: string | null = null;
  private locked = false;
  private peak = 0;

  async hold(tenantId: string, job: HeldBatchJob): Promise<void> {
    this.held.set(tenantId, [...(this.held.get(tenantId) ?? []), job]);
    this.known.add(tenantId);
  }

  async unpop(tenantId: string, job: HeldBatchJob): Promise<void> {
    this.held.set(tenantId, [job, ...(this.held.get(tenantId) ?? [])]);
  }

  async popHeld(tenantId: string): Promise<HeldBatchJob | null> {
    return this.held.get(tenantId)?.shift() ?? null;
  }

  async heldCount(tenantId: string): Promise<number> {
    return this.held.get(tenantId)?.length ?? 0;
  }

  async tenants(): Promise<string[]> {
    return [...this.known];
  }

  async forgetTenant(tenantId: string): Promise<void> {
    this.known.delete(tenantId);
  }

  async inFlight(tenantId: string): Promise<string[]> {
    return [...(this.flying.get(tenantId) ?? [])];
  }

  async addInFlight(tenantId: string, jobId: string): Promise<void> {
    const set = this.flying.get(tenantId) ?? new Set<string>();
    set.add(jobId);
    this.flying.set(tenantId, set);
    this.known.add(tenantId);
    this.peak = Math.max(this.peak, set.size);
  }

  async removeInFlight(tenantId: string, jobId: string): Promise<void> {
    this.flying.get(tenantId)?.delete(jobId);
  }

  async getCursor(): Promise<string | null> {
    return this.cursor;
  }

  async setCursor(cursor: string | null): Promise<void> {
    this.cursor = cursor;
  }

  async withLock<T>(work: () => Promise<T>): Promise<T | undefined> {
    if (this.locked) return undefined;
    this.locked = true;
    try {
      return await work();
    } finally {
      this.locked = false;
    }
  }

  /** The highest in-flight count any one tenant reached. */
  async peakInFlight(): Promise<number> {
    return this.peak;
  }
}

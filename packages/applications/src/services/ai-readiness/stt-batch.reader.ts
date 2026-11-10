import { Inject, Injectable, Logger } from '@nestjs/common';
import { IRedisCacheService } from '../baseServices/redis';
import {
  STT_BATCH_QUEUE_LAYOUT,
  STT_BATCH_WORKER_HEARTBEAT_SCHEMA_VERSION,
  STT_BATCH_WORKER_KEY_PREFIX,
  STT_BATCH_WORKER_SCAN_COUNT,
  STT_BATCH_WORKER_SERVICE,
} from './inference-readiness.constants';
import type { SttBatchObservation } from './inference-readiness.types';

type WorkerObservation = NonNullable<SttBatchObservation['worker']>;
type QueueObservation = SttBatchObservation['queue'];

interface WorkerHeartbeat {
  version: string | null;
  writtenAt: string;
}

const UNMEASURED_QUEUE: QueueObservation = { name: STT_BATCH_QUEUE_LAYOUT.queue, depth: null, oldestEnqueuedAt: null };

/**
 * SttBatchReader — TASK-1170. The STT batch (Dramatiq) worker heartbeat and the `stt_batch` queue,
 * read straight from the Redis the worker and the gateway share (OQ-4, OQ-5).
 *
 * Bounded: one SCAN of the worker prefix + one GET per live worker; LLEN, then at most one LRANGE
 * of `oldestScanLimit` ids and ONE HMGET of their bodies. Never throws — a failure is `worker: null`
 * and unmeasured queue figures. Only `message_timestamp` is read out of a message body: no job
 * argument is logged, stored or returned (AC-14).
 */
@Injectable()
export class SttBatchReader {
  private readonly logger = new Logger(SttBatchReader.name);

  constructor(@Inject(IRedisCacheService) private readonly redis: IRedisCacheService) {}

  async read(): Promise<SttBatchObservation> {
    if (!this.redis.isConnected()) return { worker: null, queue: UNMEASURED_QUEUE };
    const [worker, queue] = await Promise.all([
      this.readWorker().catch((error) => this.failed('worker', error, null)),
      this.readQueue().catch((error) => this.failed('queue', error, UNMEASURED_QUEUE)),
    ]);
    return { worker, queue };
  }

  private async readWorker(): Promise<WorkerObservation> {
    const keys = (await this.redis.scan(`${STT_BATCH_WORKER_KEY_PREFIX}*`, { count: STT_BATCH_WORKER_SCAN_COUNT })).sort();
    const raws = await Promise.all(keys.map((key) => this.redis.get(key)));
    // A key that expired between SCAN and GET is a worker that is gone.
    const live = raws.map(parseHeartbeat).filter((h): h is WorkerHeartbeat => h !== null);
    if (live.length === 0) return { healthy: false, instances: 0, lastSeenAt: null, version: null };

    const lastSeenAt = live.map((h) => h.writtenAt).reduce((a, b) => (Date.parse(b) > Date.parse(a) ? b : a));
    // OQ-9: the newest version among the live instances (a rolling deploy shows the new one).
    const version = live
      .map((h) => h.version)
      .filter((v): v is string => v !== null)
      .reduce<string | null>((best, v) => (best === null || compareVersions(v, best) > 0 ? v : best), null);
    return { healthy: true, instances: live.length, lastSeenAt, version };
  }

  private async readQueue(): Promise<QueueObservation> {
    const { idsKey, bodiesKey, timestampField, oldestScanLimit, queue: name } = STT_BATCH_QUEUE_LAYOUT;
    const depth = await this.redis.llen(idsKey);
    if (depth === null) return UNMEASURED_QUEUE;
    if (depth === 0) return { name, depth: 0, oldestEnqueuedAt: null };

    const ids = await this.redis.lrange(idsKey, 0, oldestScanLimit - 1);
    const bodies = ids.length > 0 ? await this.redis.hmget(bodiesKey, ids) : [];
    let oldest: number | null = null;
    for (const body of bodies) {
      const ts = timestampOf(body, timestampField);
      if (ts !== null && (oldest === null || ts < oldest)) oldest = ts;
    }
    return { name, depth, oldestEnqueuedAt: oldest === null ? null : new Date(oldest).toISOString() };
  }

  private failed<T>(part: 'worker' | 'queue', error: unknown, fallback: T): T {
    this.logger.warn({
      message: 'STT batch read failed; reported as not measured',
      part,
      error: error instanceof Error ? error.message : String(error),
    });
    return fallback;
  }
}

/** A heartbeat value per the frozen fixture; anything else (malformed, foreign, other schema) is not an instance. */
function parseHeartbeat(raw: string | null): WorkerHeartbeat | null {
  if (raw === null) return null;
  try {
    const value = JSON.parse(raw) as Record<string, unknown> | null;
    if (!value || value.schemaVersion !== STT_BATCH_WORKER_HEARTBEAT_SCHEMA_VERSION || value.service !== STT_BATCH_WORKER_SERVICE) return null;
    if (typeof value.writtenAt !== 'string' || Number.isNaN(Date.parse(value.writtenAt))) return null;
    const version = typeof value.version === 'string' && value.version.length > 0 ? value.version : null;
    return { version, writtenAt: value.writtenAt };
  } catch {
    return null;
  }
}

/** `message_timestamp` (epoch ms) out of a Dramatiq message body, and nothing else. */
function timestampOf(body: string | null, field: string): number | null {
  if (body === null) return null;
  try {
    const ts = (JSON.parse(body) as Record<string, unknown> | null)?.[field];
    return typeof ts === 'number' && Number.isFinite(ts) ? ts : null;
  } catch {
    return null;
  }
}

const SEMVER = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/;

/**
 * Semver-ish ordering: numeric core, then a release above its pre-releases, then the pre-release
 * text. A version that is not semver ranks below every one that is, and among themselves by text.
 */
export function compareVersions(a: string, b: string): number {
  const pa = SEMVER.exec(a);
  const pb = SEMVER.exec(b);
  if (!pa || !pb) return pa ? 1 : pb ? -1 : a.localeCompare(b);
  for (let i = 1; i <= 3; i++) {
    const d = Number(pa[i]) - Number(pb[i]);
    if (d !== 0) return d;
  }
  if (pa[4] === pb[4]) return 0;
  if (pa[4] === undefined) return 1;
  if (pb[4] === undefined) return -1;
  return pa[4].localeCompare(pb[4], undefined, { numeric: true });
}

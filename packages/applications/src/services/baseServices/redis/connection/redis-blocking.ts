/**
 * TASK-1184 W1 — blocking-reader discipline, shared by every XREAD/XREADGROUP loop.
 *
 * - A BLOCK is always finite ({@link finiteBlockMs}); the `blocking-reader`
 *   role's client-side `blockingTimeout` is the second net for a half-dead socket.
 * - `NOGROUP` is recoverable: after a Sentinel failover the new primary may not
 *   have the stream or the group (async replication), and a trimmed stream loses
 *   its group too. The reader recreates it ({@link ensureConsumerGroup}) and
 *   resumes — it never fails the session for it.
 */

/** The longest BLOCK any reader may ask for. */
export const MAX_BLOCK_MS = 5_000;

/** A finite BLOCK: `0`/negative/NaN/undefined (block forever) become the cap. */
export function finiteBlockMs(requested: number | undefined, cap: number = MAX_BLOCK_MS): number {
  if (requested === undefined || !Number.isFinite(requested) || requested <= 0) return cap;
  return Math.min(requested, cap);
}

export function isNoGroupError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.toUpperCase().includes('NOGROUP');
}

export interface ConsumerGroupClient {
  xgroup(subcommand: 'CREATE', key: string, group: string, id: string, mkstream: 'MKSTREAM'): Promise<unknown>;
}

/**
 * Idempotent `XGROUP CREATE … MKSTREAM`. `BUSYGROUP` (it already exists, with
 * its Redis-owned cursor) is success. Any other error is handed to `onError`
 * and reported as `failed` — the caller's read loop retries.
 */
export async function ensureConsumerGroup(
  client: ConsumerGroupClient,
  streamKey: string,
  group: string,
  startId: string,
  onError?: (message: string) => void,
): Promise<'created' | 'exists' | 'failed'> {
  try {
    await client.xgroup('CREATE', streamKey, group, startId, 'MKSTREAM');
    return 'created';
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.toUpperCase().includes('BUSYGROUP')) return 'exists';
    onError?.(message);
    return 'failed';
  }
}

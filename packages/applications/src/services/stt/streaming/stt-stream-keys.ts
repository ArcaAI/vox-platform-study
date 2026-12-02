/**
 * TASK-1184 W5b (OD-6, Q-3) — the Redis keys of one STT streaming session: the TS ↔ Python wire
 * contract with `apps/stt` (`stt/streaming/redis_streams.py`), pinned by the shared fixture
 * `tests/contracts/redis-wire-keys.fixture.json`.
 *
 * W5b layout: `stt:{<sid>}:audio | result | control | session`. The session id is the Redis Cluster
 * hash tag, so every key of a session (and the W3 `stt:gw:{<sid>}:…` / `stt:wo:{<sid>}:…` keys) is
 * in ONE slot, while sessions spread over all slots (no hot slot). Tags are inert on standalone and
 * Sentinel, so one layout serves every topology.
 *
 * W5B-LEGACY-KEYS: a session that apps/stt created before W5b has its hash at `stt:session:<sid>`
 * and keeps the old names (`stt:audio:<sid>`, …) until it ends. Both sides apply ONE rule
 * ({@link SttStreamKeyResolver}): the tagged hash exists → tagged; else the legacy hash exists →
 * legacy; else tagged (and asked again next time). apps/stt creates the hash when it opens the
 * session, before the gateway writes a frame. Delete the legacy layout one release after W5b has
 * been deployed for longer than the session-metadata TTL (`stt.streaming.sessionMetadataExpireS`).
 *
 * Deploy order for the window: the gateway (`apps/api`) first, then `apps/stt` — a gateway still on
 * the old release only knows the legacy names.
 */

export type SttKeyLayout = 'tagged' | 'legacy';

export interface SttStreamKeys {
  /** Gateway → STT audio frames (Redis Stream). */
  readonly audio: string;
  /** STT → gateway results (Redis Stream). */
  readonly result: string;
  /** Gateway → STT control commands (Redis Stream). */
  readonly control: string;
  /** STT session metadata (Redis Hash). */
  readonly session: string;
}

export function sttStreamKeys(sessionId: string, layout: SttKeyLayout = 'tagged'): SttStreamKeys {
  if (layout === 'legacy') {
    return {
      audio: `stt:audio:${sessionId}`,
      result: `stt:result:${sessionId}`,
      control: `stt:control:${sessionId}`,
      session: `stt:session:${sessionId}`,
    };
  }
  return {
    audio: `stt:{${sessionId}}:audio`,
    result: `stt:{${sessionId}}:result`,
    control: `stt:{${sessionId}}:control`,
    session: `stt:{${sessionId}}:session`,
  };
}

/** How many settled session layouts one resolver remembers (oldest dropped first). */
const SETTLED_CAPACITY = 10_000;

/**
 * Each session's key layout, as the gateway reads and writes it. A settled answer is cached; the
 * first probe of a session is SHARED by every concurrent caller, so audio frames issued while it
 * runs are still written in order.
 */
export class SttStreamKeyResolver {
  private readonly settled = new Map<string, SttKeyLayout>();
  private readonly probing = new Map<string, Promise<SttKeyLayout>>();

  /** `probe` returns the connection's EXISTS, or `null` when there is none (then: tagged). */
  constructor(private readonly probe: () => ((key: string) => Promise<boolean>) | null) {}

  async keysFor(sessionId: string): Promise<SttStreamKeys> {
    return sttStreamKeys(sessionId, await this.layoutFor(sessionId));
  }

  layoutFor(sessionId: string): Promise<SttKeyLayout> {
    const cached = this.settled.get(sessionId);
    if (cached) return Promise.resolve(cached);
    const inFlight = this.probing.get(sessionId);
    if (inFlight) return inFlight;
    const exists = this.probe();
    if (!exists) return Promise.resolve('tagged');
    const probe = this.resolve(sessionId, exists).finally(() => this.probing.delete(sessionId));
    this.probing.set(sessionId, probe);
    return probe;
  }

  /** A session ended: drop what is remembered about it. */
  forget(sessionId: string): void {
    this.settled.delete(sessionId);
  }

  private async resolve(sessionId: string, exists: (key: string) => Promise<boolean>): Promise<SttKeyLayout> {
    let layout: SttKeyLayout | null = null;
    try {
      if (await exists(sttStreamKeys(sessionId).session)) layout = 'tagged';
      else if (await exists(sttStreamKeys(sessionId, 'legacy').session)) layout = 'legacy';
    } catch {
      return 'tagged'; // swallow-ok: an unreachable Redis fails the write itself, which reports it
    }
    if (layout === null) return 'tagged';
    if (this.settled.size >= SETTLED_CAPACITY) this.settled.delete(this.settled.keys().next().value as string);
    this.settled.set(sessionId, layout);
    return layout;
  }
}

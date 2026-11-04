import { Logger, type MessageEvent } from '@nestjs/common';
import { Observable, type Observer, type Subscription, endWith, exhaustMap, filter, interval, map, merge, mergeMap, takeWhile } from 'rxjs';

/**
 * The slice of `RedisSubscriberService` an SSE relay needs. Structural on
 * purpose — `common/` must not depend on `services/`.
 */
export interface RedisChannelSubscriber {
  subscribeToChannel(channel: string): Promise<Observable<string>>;
}

export interface RedisChannelSseOptions {
  /** Redis channel to relay, e.g. `consultation:harness-progress:{id}`. */
  channel: string;
  /** Idle keep-alive period (proxies drop silent SSE streams). */
  heartbeatMs: number;
  /**
   * Late-join read, emitted BEFORE any relayed event. Channel events published while it is in
   * flight are buffered and relayed after it, so the ordering stays snapshot-first and nothing
   * is dropped. The buffer lives only until then: a live message is never retained.
   *
   * A `string[]` answer emits EVERY entry, in the order given — a lane whose late-join state
   * lives under more than one key (the live-summary channel caches the whole-document note under
   * `…:last` and the warm-start `presummary` event under `…:presummary:last`) owes a late joiner
   * both, primary document first. A single `string` behaves exactly as it always has.
   */
  loadSnapshot?: () => Promise<string | string[] | null | undefined>;
  /**
   * True when a relayed event carries state an emitted entry already had.
   *
   * `snapshot` is the FIRST emitted entry, so a single-value caller's two-argument predicate is
   * unchanged; `emitted` is every entry, in emission order, for a caller that emits more than one
   * and must therefore compare like with like (an event of one kind is never a duplicate of a
   * cached event of another).
   */
  isDuplicateOfSnapshot?: (raw: string, snapshot: string | null | undefined, emitted: readonly string[]) => boolean;
  /**
   * True for the terminal event — it is emitted, then the stream completes. That holds for a
   * REPLAYED entry too (TASK-1001 F5): a late joiner of a finished feed is handed the terminal and
   * the stream ends there, so a caller whose late join may contain one should put it LAST.
   */
  isTerminal?: (raw: string) => boolean;
  /**
   * Tag each frame's SSE `type` from the relayed payload's OWN `event` field (opt-in).
   *
   * A channel that multiplexes several kinds of payload behind one JSON discriminator can say so
   * in the transport instead: Nest's `SseStream` writes `event: <type>` for a `MessageEvent.type`,
   * so `{"event":"section.patch",…}` arrives as a named frame that
   * `EventSource.addEventListener('section.patch', …)` receives and `onmessage` does not. A
   * payload carrying no string `event` — the undiscriminated whole-document snapshot, the
   * terminal `closed: true` — keeps the default `message` type, and so does everything on a
   * channel whose caller did not opt in. The JSON is never rewritten.
   *
   * Backward compatible for a consumer that folds `onmessage` payloads: it stops SEEING exactly
   * the payloads a discriminator told it to skip, and still receives every undiscriminated one.
   */
  tagFrameTypeFromPayload?: boolean;
  /**
   * What a relayed message becomes, after `isDuplicateOfSnapshot` (opt-in): every entry is emitted in
   * order, none drops it. For a caller that has to answer a message with another frame first.
   */
  relayFrames?: (raw: string) => string[];
  /**
   * What each keep-alive tick emits, in place of `{type:'heartbeat', ts}` (opt-in). Must not reject.
   * A tick is skipped while the previous one is still being read, so a slow read cannot pile up and
   * this runs at most once per `heartbeatMs`.
   */
  heartbeatFrames?: () => Promise<string[]>;
  /**
   * End the stream with `setupErrorPayload` when the channel subscription completes (opt-in), since
   * nothing can arrive after that. A channel completes when the gateway shuts down or has no Redis
   * configured, not during a Redis outage, which a subscription survives. Otherwise the stream stays
   * open on heartbeats alone.
   */
  endOnChannelComplete?: boolean;
  /** Serialized payload emitted (then completed) when setup fails. */
  setupErrorPayload: string;
  /** Context merged into the setup-failure log line. */
  logContext: Record<string, unknown>;
}

/**
 * One SSE relay over a shared, refcounted Redis pub/sub channel.
 *
 * Extracted because five hand-copied instances of this shape all carried the
 * same teardown race: the channel subscription is only assigned AFTER an
 * `await`, and RxJS runs the Observable teardown the instant a subscriber
 * leaves — so an aborted request (StrictMode double-mount, navigation during
 * load, EventSource reconnect) left the refcount incremented by
 * `subscribeToChannel` permanently held, pinning a Subject and a live Redis
 * SUBSCRIBE. The `cancelled` flag below is checked after every await and
 * releases whatever was just created.
 *
 * Teardown relies EXCLUSIVELY on the refcounted `finalize` inside
 * `subscribeToChannel`. Never call `unsubscribeFromChannel` from a relay: it
 * force-completes the SHARED per-channel Subject and starves every other
 * concurrent viewer.
 */
export function sseFromRedisChannel(
  redisSubscriber: RedisChannelSubscriber,
  logger: Logger,
  options: RedisChannelSseOptions,
): Observable<MessageEvent> {
  const {
    channel,
    heartbeatMs,
    loadSnapshot,
    isDuplicateOfSnapshot,
    isTerminal,
    tagFrameTypeFromPayload,
    relayFrames,
    heartbeatFrames,
    endOnChannelComplete,
    setupErrorPayload,
    logContext,
  } = options;

  // Replayed entries and relayed messages go through the SAME builder: a late joiner's cached
  // `presummary` must arrive on the same named frame as a live one, or a consumer listening by
  // event name would receive the live event and miss the replay.
  const toEvent = (raw: string): MessageEvent => {
    const type = tagFrameTypeFromPayload ? frameTypeOf(raw) : undefined;
    return (type === undefined ? { data: raw } : { data: raw, type }) as MessageEvent;
  };

  return new Observable<MessageEvent>((subscriber) => {
    let cancelled = false;
    let inner: Subscription | null = null;
    let bridgeSub: Subscription | null = null;

    const releaseIfCancelled = (): boolean => {
      if (!cancelled) return false;
      inner?.unsubscribe();
      bridgeSub?.unsubscribe();
      return true;
    };

    (async () => {
      const messages$ = await redisSubscriber.subscribeToChannel(channel);
      // Subscribe immediately: the refcount is already incremented, and only a
      // subscription to this observable can release it.
      const bridge = holdUntilRelayed(messages$);
      bridgeSub = bridge.source;
      if (releaseIfCancelled()) return;

      let emitted: string[] = [];
      if (loadSnapshot) {
        const loaded = await loadSnapshot();
        if (releaseIfCancelled()) return;
        // An empty entry is dropped rather than emitted as a blank frame — same as the
        // single-value `if (snapshot)` guard this replaces.
        emitted = (Array.isArray(loaded) ? loaded : [loaded]).filter((entry): entry is string => typeof entry === 'string' && entry !== '');
        for (const entry of emitted) {
          subscriber.next(toEvent(entry));
          // TASK-1001 F5 — a REPLAYED terminal ends the stream exactly as a relayed one does (the
          // `takeWhile` below). A finished feed caches its terminal as its last snapshot, so a
          // reconnect after it finished used to be handed `closed` and then parked on heartbeats
          // for as long as the client held the socket. Completing runs the teardown, which releases
          // the refcounted channel subscription; nothing after the terminal is emitted, the same
          // "terminal is last" rule the relay keeps. A caller with no `isTerminal` is untouched.
          if (isTerminal?.(entry)) {
            subscriber.complete();
            return;
          }
        }
        // Nothing reads the entries again, so a long-lived stream must not hold a large replay.
        if (!isDuplicateOfSnapshot) emitted = [];
      }

      const relay$ = bridge.messages$.pipe(
        filter((raw: string) => !(isDuplicateOfSnapshot?.(raw, emitted[0] ?? null, emitted) ?? false)),
        mergeMap((raw: string) => relayFrames?.(raw) ?? [raw]),
        map(toEvent),
      );

      const heartbeat$ = heartbeatFrames
        ? interval(heartbeatMs).pipe(
            exhaustMap(() => heartbeatFrames()),
            mergeMap((frames) => frames),
            map(toEvent),
          )
        : interval(heartbeatMs).pipe(
            map((): MessageEvent => ({ data: JSON.stringify({ type: 'heartbeat', ts: new Date().toISOString() }) }) as MessageEvent),
          );

      // Compared by identity: this exact event can only come from the channel completing.
      const channelEnded = endOnChannelComplete ? ({ data: setupErrorPayload } as MessageEvent) : null;
      const endsStream = (event: MessageEvent): boolean => event === channelEnded || (isTerminal?.(event.data as string) ?? false);

      // takeWhile sits on the MERGED stream (not just the relay) so the terminal
      // event completes the whole SSE stream — the infinite heartbeat interval
      // would otherwise keep `merge` alive.
      const merged$ = merge(channelEnded ? relay$.pipe(endWith(channelEnded)) : relay$, heartbeat$);
      const stream$ =
        isTerminal || channelEnded
          ? merged$.pipe(takeWhile((event: MessageEvent) => !endsStream(event), true)) // include the terminal event
          : merged$;

      inner = stream$.subscribe({
        next: (event) => subscriber.next(event),
        error: (err) => subscriber.error(err),
        complete: () => subscriber.complete(),
      });
      releaseIfCancelled();
    })().catch((error) => {
      logger.error({
        message: 'Failed to initialise SSE subscription',
        channel,
        ...logContext,
        error: error instanceof Error ? error.message : String(error),
      });
      subscriber.next({ data: setupErrorPayload } as MessageEvent);
      subscriber.complete();
    });

    return () => {
      cancelled = true;
      inner?.unsubscribe();
      // Releasing the bridge drives the refcounted channel cleanup (last viewer
      // out tears the Redis subscription down).
      bridgeSub?.unsubscribe();
    };
  });
}

/**
 * Subscribes now and holds what arrives until `messages$` is subscribed, which relays it and then gets
 * each message straight through, holding nothing. One subscriber only. A stream can run for hours, so
 * the buffer must end at the handover: a `ReplaySubject` here kept every message for the stream's life.
 */
function holdUntilRelayed(channel$: Observable<string>): { source: Subscription; messages$: Observable<string> } {
  let held: string[] = [];
  let relay: Observer<string> | null = null;
  let ended: ((observer: Observer<string>) => void) | null = null;

  const source = channel$.subscribe({
    next: (raw) => (relay ? relay.next(raw) : held.push(raw)),
    error: (error: unknown) => {
      ended = (observer) => observer.error(error);
      if (relay) ended(relay);
    },
    complete: () => {
      ended = (observer) => observer.complete();
      if (relay) ended(relay);
    },
  });

  const messages$ = new Observable<string>((subscriber) => {
    // Synchronous, so no message can land between the last held one and the switch to `relay`. A
    // terminal among them closes the subscriber, and whatever follows it is dropped.
    for (let i = 0; i < held.length && !subscriber.closed; i += 1) subscriber.next(held[i]);
    held = [];
    if (subscriber.closed) return;
    if (ended) {
      ended(subscriber);
      return;
    }
    relay = subscriber;
    return () => {
      relay = null;
    };
  });

  return { source, messages$ };
}

/**
 * The SSE frame type a payload names for itself: its own `event` field, when that is a non-empty
 * string. `undefined` for anything else — a payload with no discriminator, a non-string one, and
 * a message that is not JSON at all — all of which stay on the default `message` type.
 */
function frameTypeOf(raw: string): string | undefined {
  try {
    const event = (JSON.parse(raw) as { event?: unknown }).event;
    return typeof event === 'string' && event !== '' ? event : undefined;
  } catch {
    return undefined;
  }
}

/** `closed: true` terminal predicate shared by the consultation feeds. */
export function closedFlagTerminal(raw: string): boolean {
  try {
    return (JSON.parse(raw) as { closed?: boolean }).closed === true;
  } catch {
    return false;
  }
}

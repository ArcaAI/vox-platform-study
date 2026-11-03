/**
 * TASK-932 wave 4 lane L — the shared SSE relay's late-join contract.
 *
 * This helper is the ONE relay every live consumer of a consultation reaches through, the
 * published `@arcaai/vox` 3.1.0 included, so its contract is widened additively and pinned here
 * rather than only at a call site.
 *
 * **L-1 — a late joiner may be owed MORE THAN ONE cached entry.** `loadSnapshot` widens from
 * `string` to `string | string[]`: the live-summary lane hands back the whole-document snapshot
 * AND the last `presummary` event, in that order, because they are cached under different keys
 * and a warm start published before the console subscribed is otherwise lost forever (measured
 * live: `degraded` at +29 ms, subscribe at +56 ms). A single-string caller — `harness-progress`,
 * `harness-assurance`, `harness-live-assist` — must behave EXACTLY as it did before, which is
 * what the third test asserts.
 *
 * **L-2 — the frame TYPE is tagged from the payload's own `event` field**, opt-in per caller.
 * `section.patch` / `presummary` become named SSE frames; the undiscriminated whole-document
 * snapshot and the terminal `closed: true` stay on the default `message` type. Nest's `SseStream`
 * writes `event: <type>` for a `MessageEvent.type`, so a named frame reaches
 * `EventSource.addEventListener('section.patch', …)` and NOT `onmessage` — which is exactly what
 * SDK 3.1.0's hook already does with these payloads (it folds a default `message` with no string
 * `event` as a snapshot and returns early on everything else). The JSON payload is byte-identical
 * either way, and a caller that does not opt in relays exactly as it does today.
 */
import v8 from 'node:v8';
import vm from 'node:vm';
import { Logger, type MessageEvent } from '@nestjs/common';
import { EMPTY, Observable, Subject, finalize } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { sseFromRedisChannel, type RedisChannelSseOptions } from '../redis-channel-sse';

const CHANNEL = 'consultation:live-summary:c-1';
const tick = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

/** A refcount-free stand-in for `RedisSubscriberService` — enough to relay and to tear down. */
function makeSubscriber() {
  const subject = new Subject<string>();
  return {
    subscribeToChannel: vi.fn(async (): Promise<Observable<string>> => subject.asObservable()),
    publish: (message: string) => subject.next(message),
  };
}

function subscribe(options: Partial<RedisChannelSseOptions> = {}) {
  const subscriber = makeSubscriber();
  const events: MessageEvent[] = [];
  const stream = sseFromRedisChannel(subscriber, new Logger('test'), {
    channel: CHANNEL,
    // Long enough that no heartbeat can interleave with the assertions.
    heartbeatMs: 60_000,
    setupErrorPayload: JSON.stringify({ error: 'setup failed' }),
    logContext: {},
    ...options,
  });
  const sub = stream.subscribe((event) => events.push(event));
  return { subscriber, events, sub };
}

const SNAPSHOT = JSON.stringify({ consultationId: 'c-1', runningSummary: 'note', sections: [], entities: [], updatedAt: '2026-09-09T00:00:00.000Z' });
const PRESUMMARY = JSON.stringify({
  event: 'presummary',
  consultationId: 'c-1',
  status: 'degraded',
  error: 'no_case_notes',
  updatedAt: '2026-09-09T00:00:01.000Z',
});
const PATCH = JSON.stringify({ event: 'section.patch', consultationId: 'c-1', sectionKey: 's', revision: 1, updatedAt: '2026-09-09T00:00:02.000Z' });

describe('L-1 — `loadSnapshot` may answer with several entries', () => {
  it('emits every entry of a `string[]` snapshot, in the order given, BEFORE the relay', async () => {
    const { subscriber, events, sub } = subscribe({ loadSnapshot: async () => [SNAPSHOT, PRESUMMARY] });
    await tick();

    subscriber.publish(PATCH);
    await tick();

    expect(events.map((event) => event.data)).toEqual([SNAPSHOT, PRESUMMARY, PATCH]);
    sub.unsubscribe();
  });

  it('drops empty entries rather than emitting a blank frame', async () => {
    const { events, sub } = subscribe({ loadSnapshot: async () => ['', SNAPSHOT] });
    await tick();

    expect(events.map((event) => event.data)).toEqual([SNAPSHOT]);
    sub.unsubscribe();
  });

  it('a SINGLE string behaves exactly as today — one frame, then the relay', async () => {
    const { subscriber, events, sub } = subscribe({ loadSnapshot: async () => SNAPSHOT });
    await tick();

    subscriber.publish(PATCH);
    await tick();

    expect(events.map((event) => event.data)).toEqual([SNAPSHOT, PATCH]);
    sub.unsubscribe();
  });

  it('hands the predicate the FIRST entry as `snapshot` and EVERY entry as `emitted`', async () => {
    const seen: Array<[string, string | null | undefined, readonly string[]]> = [];
    const { subscriber, sub } = subscribe({
      loadSnapshot: async () => [SNAPSHOT, PRESUMMARY],
      isDuplicateOfSnapshot: (raw, snapshot, emitted) => {
        seen.push([raw, snapshot, emitted]);
        return false;
      },
    });
    await tick();

    subscriber.publish(PATCH);
    await tick();

    expect(seen).toEqual([[PATCH, SNAPSHOT, [SNAPSHOT, PRESUMMARY]]]);
    sub.unsubscribe();
  });
});

describe('L-2 — the frame type is tagged from the payload`s own `event`', () => {
  it('tags a discriminated payload with its `event` value, leaving the JSON byte-identical', async () => {
    const { subscriber, events, sub } = subscribe({ tagFrameTypeFromPayload: true });
    await tick();

    subscriber.publish(PATCH);
    subscriber.publish(PRESUMMARY);
    await tick();

    expect(events.map((event) => [event.type, event.data])).toEqual([
      ['section.patch', PATCH],
      ['presummary', PRESUMMARY],
    ]);
    sub.unsubscribe();
  });

  it('leaves an UNDISCRIMINATED payload on the default `message` type — the snapshot and `closed` still reach `onmessage`', async () => {
    const closed = JSON.stringify({ consultationId: 'c-1', closed: true, updatedAt: '2026-09-09T00:00:03.000Z' });
    const { subscriber, events, sub } = subscribe({ tagFrameTypeFromPayload: true, loadSnapshot: async () => SNAPSHOT });
    await tick();

    subscriber.publish(closed);
    await tick();

    expect(events.map((event) => event.type)).toEqual([undefined, undefined]);
    expect(events.map((event) => event.data)).toEqual([SNAPSHOT, closed]);
    sub.unsubscribe();
  });

  it('tags a REPLAYED cached entry too — a late joiner`s pre-summary must arrive on the same named frame as a live one', async () => {
    const { events, sub } = subscribe({ tagFrameTypeFromPayload: true, loadSnapshot: async () => [SNAPSHOT, PRESUMMARY] });
    await tick();

    expect(events.map((event) => [event.type, event.data])).toEqual([
      [undefined, SNAPSHOT],
      ['presummary', PRESUMMARY],
    ]);
    sub.unsubscribe();
  });

  it('never tags a non-JSON or empty-`event` message', async () => {
    const { subscriber, events, sub } = subscribe({ tagFrameTypeFromPayload: true });
    await tick();

    subscriber.publish('not json at all');
    subscriber.publish(JSON.stringify({ event: '', consultationId: 'c-1' }));
    subscriber.publish(JSON.stringify({ event: 42, consultationId: 'c-1' }));
    await tick();

    expect(events.map((event) => event.type)).toEqual([undefined, undefined, undefined]);
    sub.unsubscribe();
  });

  it('does NOT tag when the caller did not opt in — the three harness relays are untouched by construction', async () => {
    const { subscriber, events, sub } = subscribe();
    await tick();

    subscriber.publish(PATCH);
    await tick();

    expect(events.map((event) => [event.type, event.data])).toEqual([[undefined, PATCH]]);
    sub.unsubscribe();
  });
});

/**
 * TASK-1001 F5 — a REPLAYED terminal entry ends the stream, exactly as a RELAYED one does.
 *
 * The relay has always completed on a terminal event (`takeWhile(…, true)` on the merged stream),
 * but the late-join replay loop only ever called `next`. Every consumer with a terminal caches it
 * as its last snapshot — the live-summary `…:last` key's final write IS the `closed: true` payload,
 * and the harness-progress / harness-assurance folds cache theirs the same way — so a reconnect
 * after the feed finished was handed the terminal marker and then parked on heartbeats for as long
 * as the client kept the socket open: a zombie per late joiner of a finished consultation.
 *
 * A caller that declares no `isTerminal` (the trajectory and loop feeds) is untouched, and a
 * non-terminal replay still hands over to the relay exactly as before.
 */
describe('F5 — a replayed terminal entry completes the stream', () => {
  const CLOSED = JSON.stringify({ consultationId: 'c-1', closed: true, updatedAt: '2026-09-09T00:00:03.000Z' });
  const isTerminal = (raw: string): boolean => {
    try {
      return (JSON.parse(raw) as { closed?: boolean }).closed === true;
    } catch {
      return false;
    }
  };

  /** A subscriber that counts how many relays still hold the channel. */
  function trackedSubscriber() {
    const subject = new Subject<string>();
    let held = 0;
    return {
      subscribeToChannel: vi.fn(async (): Promise<Observable<string>> => {
        held += 1;
        return subject.asObservable().pipe(
          finalize(() => {
            held -= 1;
          }),
        );
      }),
      publish: (message: string) => subject.next(message),
      held: () => held,
    };
  }

  function run(options: Partial<RedisChannelSseOptions>) {
    const subscriber = trackedSubscriber();
    const events: MessageEvent[] = [];
    let completed = false;
    const sub = sseFromRedisChannel(subscriber, new Logger('test'), {
      channel: CHANNEL,
      // SHORT on purpose: a stream that wrongly stays open shows up as heartbeat frames.
      heartbeatMs: 5,
      setupErrorPayload: JSON.stringify({ error: 'setup failed' }),
      logContext: {},
      isTerminal,
      ...options,
    }).subscribe({
      next: (event) => events.push(event),
      complete: () => {
        completed = true;
      },
    });
    return { subscriber, events, sub, completed: () => completed };
  }

  it('emits the replayed terminal entry, then completes — no heartbeat, no relay, and the channel is released', async () => {
    const { subscriber, events, sub, completed } = run({ loadSnapshot: async () => CLOSED });
    await tick(30); // several heartbeat periods

    subscriber.publish(PATCH);
    await tick();

    expect(events.map((event) => event.data)).toEqual([CLOSED]);
    expect(completed()).toBe(true);
    // The refcounted channel subscription is what a zombie pinned; completing must release it.
    expect(subscriber.held()).toBe(0);
    sub.unsubscribe();
  });

  it('emits every entry BEFORE a terminal one, and nothing after it — the terminal is always last', async () => {
    const { events, sub, completed } = run({ loadSnapshot: async () => [PATCH, CLOSED, PRESUMMARY] });
    await tick(30);

    expect(events.map((event) => event.data)).toEqual([PATCH, CLOSED]);
    expect(completed()).toBe(true);
    sub.unsubscribe();
  });

  it('a NON-terminal replay still hands over to the relay and stays open', async () => {
    const { subscriber, events, sub, completed } = run({ loadSnapshot: async () => SNAPSHOT, heartbeatMs: 60_000 });
    await tick();

    subscriber.publish(PATCH);
    await tick();

    expect(events.map((event) => event.data)).toEqual([SNAPSHOT, PATCH]);
    expect(completed()).toBe(false);
    expect(subscriber.held()).toBe(1);
    sub.unsubscribe();
  });

  it('a caller with NO terminal predicate is untouched — a `closed: true` replay is just an entry', async () => {
    const { subscriber, events, sub, completed } = run({ loadSnapshot: async () => CLOSED, isTerminal: undefined, heartbeatMs: 60_000 });
    await tick();

    subscriber.publish(PATCH);
    await tick();

    expect(events.map((event) => event.data)).toEqual([CLOSED, PATCH]);
    expect(completed()).toBe(false);
    sub.unsubscribe();
  });
});

/**
 * TASK-1143 F2 — a stream lives for hours, so the late-join buffer must end at the handover. It used
 * to be a `ReplaySubject` that kept every message for the life of the stream.
 */
describe('the late-join buffer ends at the handover', () => {
  v8.setFlagsFromString('--expose-gc');
  const gc = vm.runInNewContext('gc') as () => void;

  /** Frames a relay passes through without inspecting, so a WeakRef can watch them die. */
  async function aliveAfterRelaying(frames: object[], publish: (message: string) => void): Promise<number> {
    const refs = frames.splice(0).map((frame) => {
      publish(frame as unknown as string);
      return new WeakRef(frame);
    });
    await new Promise((resolve) => setImmediate(resolve));
    gc();
    return refs.filter((ref) => ref.deref() !== undefined).length;
  }

  it('retains no message relayed after the snapshot', async () => {
    const received: number[] = [];
    const subscriber = makeSubscriber();
    const sub = sseFromRedisChannel(subscriber, new Logger('test'), {
      channel: CHANNEL,
      heartbeatMs: 60_000,
      setupErrorPayload: '{}',
      logContext: {},
      loadSnapshot: async () => SNAPSHOT,
    }).subscribe(() => received.push(1));
    await tick();

    const alive = await aliveAfterRelaying(
      Array.from({ length: 200 }, (_, i) => ({ i })),
      subscriber.publish,
    );

    expect(received).toHaveLength(201);
    // Not asserted as exactly 0: the last frame may still sit on a stack slot.
    expect(alive).toBeLessThan(5);
    sub.unsubscribe();
  });

  it('retains no message that arrived while the snapshot loaded, once it is handed over', async () => {
    const subscriber = makeSubscriber();
    let release!: (value: string) => void;
    const received: unknown[] = [];
    const sub = sseFromRedisChannel(subscriber, new Logger('test'), {
      channel: CHANNEL,
      heartbeatMs: 60_000,
      setupErrorPayload: '{}',
      logContext: {},
      loadSnapshot: () => new Promise<string>((resolve) => (release = resolve)),
    }).subscribe((event) => received.push(event.data));
    await tick();

    const alive = (async () => {
      const refs = Array.from({ length: 200 }, (_, i) => {
        const frame = { i };
        subscriber.publish(frame as unknown as string);
        return new WeakRef(frame);
      });
      await tick();
      release(SNAPSHOT);
      await tick();
      received.length = 0;
      gc();
      return refs.filter((ref) => ref.deref() !== undefined).length;
    })();

    expect(await alive).toBeLessThan(5);
    sub.unsubscribe();
  });
});

describe('the handover loses nothing and repeats nothing', () => {
  function withSlowSnapshot(options: Partial<RedisChannelSseOptions> = {}) {
    let release!: (value: string) => void;
    const started = subscribe({ loadSnapshot: () => new Promise<string>((resolve) => (release = resolve)), ...options });
    return { ...started, release: (value: string) => release(value), data: () => started.events.map((event) => event.data) };
  }

  it('emits the snapshot, then what arrived during it, then live, in order and once each', async () => {
    const { subscriber, release, data, sub } = withSlowSnapshot();
    await tick();
    subscriber.publish('during-1');
    subscriber.publish('during-2');
    release('snapshot');
    await tick();
    subscriber.publish('after-1');
    subscriber.publish('after-2');
    expect(data()).toEqual(['snapshot', 'during-1', 'during-2', 'after-1', 'after-2']);
    sub.unsubscribe();
  });

  it('applies the duplicate predicate to what arrived during the snapshot', async () => {
    const { subscriber, release, data, sub } = withSlowSnapshot({ isDuplicateOfSnapshot: (raw) => raw === 'snapshot' });
    await tick();
    subscriber.publish('snapshot');
    subscriber.publish('newer');
    release('snapshot');
    await tick();
    expect(data()).toEqual(['snapshot', 'newer']);
    sub.unsubscribe();
  });

  it('ends at a terminal that arrived during the snapshot, and emits nothing after it', async () => {
    const { subscriber, release, data, sub } = withSlowSnapshot({ isTerminal: (raw) => raw === 'end' });
    let completed = false;
    sub.add(() => (completed = true));
    await tick();
    subscriber.publish('a');
    subscriber.publish('end');
    subscriber.publish('after-end');
    release('snapshot');
    await tick();
    expect(data()).toEqual(['snapshot', 'a', 'end']);
    expect(completed).toBe(true);
  });

  it('still relays what arrived before a channel that completed during the snapshot', async () => {
    const channel = new Subject<string>();
    const subscriber = { subscribeToChannel: vi.fn(async () => channel.asObservable()) };
    let release!: (value: string) => void;
    const received: unknown[] = [];
    const sub = sseFromRedisChannel(subscriber, new Logger('test'), {
      channel: CHANNEL,
      heartbeatMs: 60_000,
      setupErrorPayload: '{}',
      logContext: {},
      loadSnapshot: () => new Promise<string>((resolve) => (release = resolve)),
    }).subscribe((event) => received.push(event.data));
    await tick();
    channel.next('during');
    channel.complete();
    release('snapshot');
    await tick();
    expect(received).toEqual(['snapshot', 'during']);
    sub.unsubscribe();
  });

  it('relays what arrived before a channel that failed during the snapshot, then the error', async () => {
    const channel = new Subject<string>();
    const subscriber = { subscribeToChannel: vi.fn(async () => channel.asObservable()) };
    let release!: (value: string) => void;
    const received: unknown[] = [];
    let failure: unknown;
    const sub = sseFromRedisChannel(subscriber, new Logger('test'), {
      channel: CHANNEL,
      heartbeatMs: 60_000,
      setupErrorPayload: '{}',
      logContext: {},
      loadSnapshot: () => new Promise<string>((resolve) => (release = resolve)),
    }).subscribe({ next: (event) => received.push(event.data), error: (error) => (failure = error) });
    await tick();
    channel.next('during');
    channel.error(new Error('gone'));
    release('snapshot');
    await tick();
    expect(received).toEqual(['snapshot', 'during']);
    expect(failure).toEqual(new Error('gone'));
    sub.unsubscribe();
  });

  it('releases the channel when the client leaves during the snapshot', async () => {
    let released = 0;
    const channel = new Subject<string>();
    const subscriber = { subscribeToChannel: vi.fn(async () => channel.pipe(finalize(() => (released += 1)))) };
    let release!: (value: string) => void;
    const sub = sseFromRedisChannel(subscriber, new Logger('test'), {
      channel: CHANNEL,
      heartbeatMs: 60_000,
      setupErrorPayload: '{}',
      logContext: {},
      loadSnapshot: () => new Promise<string>((resolve) => (release = resolve)),
    }).subscribe();
    await tick();
    sub.unsubscribe();
    release('snapshot');
    await tick();
    expect(released).toBe(1);
  });
});

/** TASK-1143 F4 — what a heartbeat says, and what a dead channel does, are the caller's to opt into. */
describe('heartbeat and channel-end options', () => {
  const END = JSON.stringify({ type: 'resync', seq: 0 });

  it('without the options, a completed channel leaves heartbeats running (every existing caller)', async () => {
    const subscriber = { subscribeToChannel: vi.fn(async () => EMPTY as Observable<string>) };
    const received: unknown[] = [];
    let completed = false;
    const sub = sseFromRedisChannel(subscriber, new Logger('test'), {
      channel: CHANNEL,
      heartbeatMs: 5,
      setupErrorPayload: END,
      logContext: {},
    }).subscribe({ next: (event) => received.push(event.data), complete: () => (completed = true) });
    await tick(30);
    expect(completed).toBe(false);
    expect(JSON.parse(received[0] as string)).toMatchObject({ type: 'heartbeat', ts: expect.any(String) });
    sub.unsubscribe();
  });

  it('endOnChannelComplete: a channel that completes at once ends the stream with the setup-error frame', async () => {
    const subscriber = { subscribeToChannel: vi.fn(async () => EMPTY as Observable<string>) };
    const received: unknown[] = [];
    let completed = false;
    sseFromRedisChannel(subscriber, new Logger('test'), {
      channel: CHANNEL,
      heartbeatMs: 5,
      setupErrorPayload: END,
      logContext: {},
      loadSnapshot: async () => 'snapshot',
      endOnChannelComplete: true,
    }).subscribe({ next: (event) => received.push(event.data), complete: () => (completed = true) });
    await tick(30);
    expect(received).toEqual(['snapshot', END]);
    expect(completed).toBe(true);
  });

  it('endOnChannelComplete: a channel that completes later ends the stream, and heartbeats with it', async () => {
    const channel = new Subject<string>();
    const subscriber = { subscribeToChannel: vi.fn(async () => channel.asObservable()) };
    const received: unknown[] = [];
    let completed = false;
    sseFromRedisChannel(subscriber, new Logger('test'), {
      channel: CHANNEL,
      heartbeatMs: 60_000,
      setupErrorPayload: END,
      logContext: {},
      endOnChannelComplete: true,
    }).subscribe({ next: (event) => received.push(event.data), complete: () => (completed = true) });
    await tick();
    channel.next('frame');
    channel.complete();
    expect(received).toEqual(['frame', END]);
    expect(completed).toBe(true);
  });

  it('heartbeatFrames: replaces the default keep-alive and emits every entry of a tick in order', async () => {
    const { events, sub } = subscribe({ heartbeatMs: 5, heartbeatFrames: async () => ['one', 'two'] });
    await tick(12);
    sub.unsubscribe();
    expect(events.slice(0, 2).map((event) => event.data)).toEqual(['one', 'two']);
  });

  it('heartbeatFrames: skips a tick while the previous one is still being read, so reads stay bounded', async () => {
    let reads = 0;
    let finish!: (frames: string[]) => void;
    const { events, sub } = subscribe({
      heartbeatMs: 2,
      heartbeatFrames: () => {
        reads += 1;
        return new Promise<string[]>((resolve) => (finish = resolve));
      },
    });
    await tick(30);
    expect(reads).toBe(1);
    finish(['late']);
    await tick(1);
    expect(events[0]?.data).toBe('late');
    sub.unsubscribe();
  });

  it('relayFrames: replaces a relayed message with what the caller returns, nothing included', async () => {
    const { subscriber, events, sub } = subscribe({
      relayFrames: (raw) => (raw === 'drop' ? [] : raw === 'split' ? ['first', 'second'] : [raw]),
    });
    await tick();
    subscriber.publish('drop');
    subscriber.publish('split');
    subscriber.publish('keep');
    expect(events.map((event) => event.data)).toEqual(['first', 'second', 'keep']);
    sub.unsubscribe();
  });
});

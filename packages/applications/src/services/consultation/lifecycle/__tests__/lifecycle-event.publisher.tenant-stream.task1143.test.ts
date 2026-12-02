/**
 * TASK-1143 AC-2, AC-3, AC-4, AC-5, AC-7 — the tenant live stream beside the per-consultation one.
 *
 * The Lua itself runs against a real Redis in
 * `integration/lifecycle-tenant-stream.integration.test.ts`; this file pins what the publisher hands it.
 */
import { SysEventType } from '@arcaai/domains';
import { EMPTY, firstValueFrom, Subject, take, toArray } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConsultationPipelineEvent } from '../../events/consultation.events';
import {
  CONSULTATION_LIVE_REPLAY_SIZE,
  ConsultationLifecycleEventPublisher,
  lifecycleChannel,
  LIFECYCLE_REPLAY_SIZE,
  liveChannel,
  liveReplayKey,
  liveSeqKey,
  planLiveReplay,
  replayKey,
  seqKey,
} from '../lifecycle-event.publisher';
import { keyHashSlot } from '../../../baseServices/redis/connection/redis-slot';

const subject = {
  id: 'c-1',
  tenantId: 'tenant-a',
  status: 'RECORDING',
  processing: 'RUNNING',
  processingReason: 'NOTE_GENERATING',
  currentEncounterSeq: 2,
  version: 3,
};

const FRAME_KEYS = ['at', 'closedReason', 'consultationId', 'encounterSeq', 'processing', 'processingReason', 'status', 'type', 'version'];

const eventEmitter = { emit: vi.fn() };
const clsService = { get: vi.fn((key: string) => (key === 'tenantId' ? 'tenant-a' : undefined)) };
const cache = { incr: vi.fn(), eval: vi.fn() };
const subscriber = { subscribeToChannel: vi.fn() };

function make() {
  return new ConsultationLifecycleEventPublisher(eventEmitter as never, clsService as never, cache as never, subscriber as never);
}

type EvalCall = { script: string; numKeys: number; keys: string[]; argv: unknown[]; frames: Array<Record<string, unknown>> };

function parseCall(call: unknown[]): EvalCall {
  const [script, numKeys, ...args] = call as [string, number, ...unknown[]];
  const argv = args.slice(numKeys);
  return {
    script,
    numKeys,
    keys: args.slice(0, numKeys) as string[],
    argv,
    frames: argv.filter((a) => typeof a === 'string' && a.startsWith('{')).map((a) => JSON.parse(a as string)),
  };
}

/**
 * TASK-1184 W5b — what a lifecycle publish hands Redis: one script per Cluster slot, the
 * consultation half then the tenant half, merged here in that order (frames[0] = consultation,
 * frames[1] = tenant). A single-stream publish (activity, governing run) is the tenant call alone.
 */
function publishCall(): EvalCall & { calls: EvalCall[] } {
  const calls = cache.eval.mock.calls.map(parseCall).filter((call) => call.frames.length > 0);
  return {
    calls,
    script: calls.map((c) => c.script).join('\n'),
    numKeys: calls.reduce((n, c) => n + c.numKeys, 0),
    keys: calls.flatMap((c) => c.keys),
    argv: calls.flatMap((c) => c.argv),
    frames: calls.flatMap((c) => c.frames),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  cache.incr.mockResolvedValue(7);
  cache.eval.mockResolvedValue(1);
});

// Updated by TASK-1184 W5b: TASK-1143 wrote both streams in ONE script, which a Cluster refuses
// (consultation keys and tenant keys hash to different slots). Each stream now has its own script,
// keyed on one slot, and each is best-effort on its own.
describe('publish: consultation and tenant frames, one script per slot', () => {
  it('writes both channels and both buffers, each script on one Cluster slot', async () => {
    await make().publish(subject, 'started');
    const { calls, script, keys, argv } = publishCall();
    expect(calls).toHaveLength(2);
    expect(script.match(/'PUBLISH'/g)).toHaveLength(2);
    expect(script.match(/'RPUSH'/g)).toHaveLength(2);
    expect(calls[0].keys).toEqual([replayKey('c-1'), seqKey('c-1')]);
    expect(calls[1].keys).toEqual([liveReplayKey('tenant-a'), liveSeqKey('tenant-a')]);
    for (const call of calls) expect(new Set(call.keys.map((k) => keyHashSlot(k))).size).toBe(1);
    expect(argv).toContain(lifecycleChannel('c-1'));
    expect(argv).toContain(-LIFECYCLE_REPLAY_SIZE);
    expect(argv).toContain(liveChannel('tenant-a'));
    expect(argv).toContain(-CONSULTATION_LIVE_REPLAY_SIZE);
    expect(keys.filter((key) => key.includes('tenant-a'))).toHaveLength(2);
    expect(keys.filter((key) => key.includes('c-1'))).toHaveLength(2);
  });

  it('still publishes the tenant frame when the consultation half fails, and the reverse', async () => {
    cache.eval.mockRejectedValueOnce(new Error('consultation slot down'));
    await make().publish(subject, 'started');
    expect(publishCall().calls.map((c) => c.keys[0])).toEqual([replayKey('c-1'), liveReplayKey('tenant-a')]);

    cache.eval.mockReset();
    cache.eval.mockResolvedValueOnce(1).mockRejectedValueOnce(new Error('tenant slot down'));
    await expect(make().publish(subject, 'stopped')).resolves.toMatchObject({ type: 'stopped' });
  });

  it('gives the tenant frame its own sequence, allocated inside the script', async () => {
    await make().publish(subject, 'started');
    const { calls, frames } = publishCall();
    // The tenant seq is not in the frame the publisher hands over: Redis numbers it, so frames
    // can never reach the buffer out of order.
    expect(frames[1]).not.toHaveProperty('seq');
    expect(calls[1].script).toContain("redis.call('INCR', KEYS[2])");
    expect(calls[1].keys[1]).toBe(liveSeqKey('tenant-a'));
    // Exactly the one per-consultation seq was allocated outside it.
    expect(cache.incr).toHaveBeenCalledTimes(1);
    expect(frames[0].seq).toBe(7);
  });

  it('leaves the per-consultation frame byte for byte what it was', async () => {
    const event = await make().publish(subject, 'started', { captureHeld: true, noticeId: 'n-1' });
    const { frames } = publishCall();
    expect(frames[0]).toEqual(JSON.parse(JSON.stringify(event)));
    expect(frames[0]).toMatchObject({ captureHeld: true, noticeId: 'n-1', seq: 7 });
  });

  it('carries state and ids only on the tenant frame (AC-4)', async () => {
    await make().publish(
      { ...subject, patientName: 'Asha Menon', doctorName: 'Dr Rao', transcript: 'chest pain' } as never,
      'started',
      { captureHeld: true, noticeId: 'n-1', userId: 'u-1' },
    );
    const { frames, argv } = publishCall();
    expect(Object.keys(frames[1]).sort()).toEqual(FRAME_KEYS);
    expect(frames[1]).toMatchObject({
      type: 'started',
      consultationId: 'c-1',
      status: 'RECORDING',
      processing: 'RUNNING',
      processingReason: 'NOTE_GENERATING',
      closedReason: null,
      encounterSeq: 2,
      version: 3,
    });
    expect(JSON.stringify(argv)).not.toMatch(/Asha|Rao|chest pain|u-1/);
  });

  it('reports an absent reason as null, so a row can clear the one it shows', async () => {
    await make().publish({ ...subject, processingReason: null }, 'stopped');
    expect(publishCall().frames[1].processingReason).toBeNull();
  });

  it('sends a change another service announced down the same scripts, for that payload`s tenant', async () => {
    await make().onLifecycleChanged({
      consultationId: 'c-1',
      tenantId: 'tenant-b',
      timestamp: 'now',
      event: { type: 'opened', consultationId: 'c-1', status: 'OPEN', processing: 'IDLE', encounterSeq: 1, version: 1, at: 'now', seq: 0 },
    } as never);
    const { frames, argv } = publishCall();
    expect(argv).toContain(liveChannel('tenant-b'));
    expect(frames[1]).toMatchObject({ type: 'opened', consultationId: 'c-1' });
  });

  it('puts capture frames on the tenant stream and still emits no sys-event for them', async () => {
    await make().publish(subject, 'capture_taken_over');
    expect(publishCall().frames[1].type).toBe('capture_taken_over');
    expect(eventEmitter.emit.mock.calls.filter(([type]) => type === SysEventType.ResourceUpdated)).toHaveLength(0);
  });

  it('emits exactly one lifecycle sys-event per change (no second webhook)', async () => {
    await make().publish(subject, 'started');
    expect(eventEmitter.emit.mock.calls.filter(([type]) => type === SysEventType.ResourceUpdated)).toHaveLength(1);
  });

  it('never raises when Redis is down: the change has already committed', async () => {
    cache.eval.mockRejectedValue(new Error('redis down'));
    await expect(make().publish(subject, 'started')).resolves.toMatchObject({ type: 'started', seq: 7 });
  });
});

describe('the lifecycle audit row', () => {
  it('names the processing reason, for the timeline', async () => {
    await make().publish(subject, 'processing_changed');
    const [, payload] = eventEmitter.emit.mock.calls.find(([type]) => type === SysEventType.ResourceUpdated) as [string, { data: Record<string, unknown> }];
    expect(payload.data).toMatchObject({ action: 'lifecycle', event: 'processing_changed', processingReason: 'NOTE_GENERATING' });
  });

  it('omits the reason when there is none', async () => {
    await make().publish({ ...subject, processingReason: null }, 'started');
    const [, payload] = eventEmitter.emit.mock.calls.find(([type]) => type === SysEventType.ResourceUpdated) as [string, { data: Record<string, unknown> }];
    expect(payload.data).not.toHaveProperty('processingReason');
  });
});

describe('activity frames (AC-7)', () => {
  const stored = {
    consultationId: 'c-1',
    tenantId: 'tenant-a',
    timestamp: '2026-11-04T10:00:00.000Z',
    status: 'RECORDING',
    processing: 'IDLE',
    processingReason: null,
    closedReason: null,
    encounterSeq: 2,
    version: 3,
  };

  // Updated by TASK-1184 W5b: the throttle marker (consultation key) and the tenant frame (tenant
  // keys) are two slots, so the marker is taken first and the frame follows only if it was taken.
  it('throttles per consultation, then numbers the frame on the tenant stream only', async () => {
    cache.eval.mockResolvedValueOnce('OK').mockResolvedValueOnce(1);
    await make().onSegmentsStored(stored as never);
    const throttle = parseCall(cache.eval.mock.calls[0]);
    expect(throttle.script).toContain("'SET', KEYS[1], '1', 'NX', 'PX'");
    expect(throttle.keys).toEqual(['consultation:live:activity:c-1']);
    const { calls, argv, frames } = publishCall();
    expect(calls).toHaveLength(1);
    expect(calls[0].keys).toEqual([liveReplayKey('tenant-a'), liveSeqKey('tenant-a')]);
    expect(argv).toContain(liveChannel('tenant-a'));
    expect(argv).not.toContain(lifecycleChannel('c-1'));
    expect(frames).toHaveLength(1);
    expect(Object.keys(frames[0]).sort()).toEqual(FRAME_KEYS);
    expect(frames[0]).toMatchObject({ type: 'activity', consultationId: 'c-1', at: stored.timestamp });
  });

  it('publishes nothing inside the throttle window', async () => {
    cache.eval.mockResolvedValueOnce(null);
    await make().onSegmentsStored(stored as never);
    expect(cache.eval).toHaveBeenCalledTimes(1);
  });

  it('allocates no per-consultation seq and emits no sys-event', async () => {
    await make().onSegmentsStored(stored as never);
    expect(cache.incr).not.toHaveBeenCalled();
    expect(eventEmitter.emit).not.toHaveBeenCalled();
  });

  it('never raises when Redis is down', async () => {
    cache.eval.mockRejectedValue(new Error('redis down'));
    await expect(make().onSegmentsStored(stored as never)).resolves.toBeUndefined();
  });

  it('names the event the transcript service emits', () => {
    expect(ConsultationPipelineEvent.SegmentsStored).toBe('consultation.segments.stored');
  });
});

describe('planLiveReplay (AC-5)', () => {
  const frame = (seq: number) => ({ type: 'started', consultationId: 'c-1', seq }) as never;
  const at = '2026-11-04T10:00:00.000Z';

  it('replays every frame after `since` when the buffer covers the gap', () => {
    const plan = planLiveReplay({ head: 5, frames: [frame(3), frame(4), frame(5)] }, 3, at);
    expect(plan.frames.map((f) => f.seq)).toEqual([4, 5]);
    expect(plan.deliveredUpTo).toBe(5);
  });

  it('replays nothing when the client is at the head', () => {
    expect(planLiveReplay({ head: 5, frames: [frame(5)] }, 5, at)).toEqual({ frames: [], deliveredUpTo: 5 });
  });

  it('asks for a re-read when the buffer no longer reaches back to `since`', () => {
    const plan = planLiveReplay({ head: 1500, frames: [frame(501), frame(1500)] }, 10, at);
    expect(plan).toEqual({ frames: [{ type: 'resync', seq: 1500, at }], deliveredUpTo: 1500 });
  });

  it('asks for a re-read when the buffer has expired', () => {
    expect(planLiveReplay({ head: 9, frames: [] }, 3, at)).toEqual({ frames: [{ type: 'resync', seq: 9, at }], deliveredUpTo: 9 });
  });

  it('asks for a re-read when the sequence restarted below `since`', () => {
    expect(planLiveReplay({ head: 2, frames: [frame(1), frame(2)] }, 900, at)).toEqual({ frames: [{ type: 'resync', seq: 2, at }], deliveredUpTo: 2 });
  });

  it('asks for a re-read when `since` is 0 and the buffer has rolled past the start', () => {
    expect(planLiveReplay({ head: 2000, frames: [frame(1001), frame(2000)] }, 0, at).frames[0]).toMatchObject({ type: 'resync' });
  });

  it('starts live with no replay when `since` is absent', () => {
    expect(planLiveReplay({ head: 5, frames: [frame(5)] }, undefined, at)).toEqual({ frames: [], deliveredUpTo: 5 });
  });

  it('asks for a re-read when the buffer could not be read at all', () => {
    expect(planLiveReplay(null, 3, at)).toEqual({ frames: [{ type: 'resync', seq: 0, at }], deliveredUpTo: 0 });
    expect(planLiveReplay(null, undefined, at)).toEqual({ frames: [], deliveredUpTo: 0 });
  });
});

describe('subscribeTenant', () => {
  const lines = (values: unknown[]) => values.map((value) => JSON.stringify(value));

  it('relays the replay, then live frames, dropping a live frame the replay already delivered', async () => {
    const live = new Subject<string>();
    subscriber.subscribeToChannel.mockResolvedValue(live.asObservable());
    cache.eval.mockResolvedValue(['2', lines([{ seq: 1 }, { seq: 2 }])]);

    const received = firstValueFrom(make().subscribeTenant('tenant-a', 0).pipe(take(3), toArray()));
    await vi.waitFor(() => expect(cache.eval).toHaveBeenCalled());
    await new Promise((resolve) => setImmediate(resolve));
    live.next(JSON.stringify({ seq: 2 }));
    live.next(JSON.stringify({ seq: 3 }));

    expect((await received).map((event) => JSON.parse(event.data as string).seq)).toEqual([1, 2, 3]);
    expect(subscriber.subscribeToChannel).toHaveBeenCalledWith(liveChannel('tenant-a'));
  });

  it('subscribes to the channel of the tenant it was given, and no other', async () => {
    subscriber.subscribeToChannel.mockResolvedValue(new Subject<string>().asObservable());
    cache.eval.mockResolvedValue(['0', []]);
    const subscription = make().subscribeTenant('tenant-b').subscribe();
    await vi.waitFor(() => expect(subscriber.subscribeToChannel).toHaveBeenCalledTimes(1));
    expect(subscriber.subscribeToChannel).toHaveBeenCalledWith(liveChannel('tenant-b'));
    subscription.unsubscribe();
  });

  it('asks for a re-read when the buffer cannot be read', async () => {
    subscriber.subscribeToChannel.mockResolvedValue(new Subject<string>().asObservable());
    cache.eval.mockRejectedValue(new Error('redis down'));
    const first = await firstValueFrom(make().subscribeTenant('tenant-a', 4));
    expect(JSON.parse(first.data as string)).toMatchObject({ type: 'resync', seq: 0 });
  });
});

describe('governing run frames (F1)', () => {
  const ended = { tenantId: 'tenant-a', consultationId: 'c-1', governingRunStatus: 'FAILED', at: '2026-11-04T10:00:00.000Z' };

  it('numbers, buffers and publishes one state-only frame in one script, on the tenant stream only', async () => {
    await make().publishGoverningRun({ ...ended, patientName: 'Asha Menon', reason: 'chest pain' } as never);
    const { script, keys, argv, frames } = publishCall();
    expect(script).toContain("redis.call('INCR', KEYS[2])");
    expect(script.match(/'PUBLISH'/g)).toHaveLength(1);
    expect(keys).toEqual([liveReplayKey('tenant-a'), liveSeqKey('tenant-a')]);
    expect(argv).toContain(liveChannel('tenant-a'));
    expect(argv).toContain(-CONSULTATION_LIVE_REPLAY_SIZE);
    expect(argv).not.toContain(lifecycleChannel('c-1'));
    expect(frames).toEqual([{ type: 'governing_run', consultationId: 'c-1', governingRunStatus: 'FAILED', at: ended.at }]);
    expect(JSON.stringify(argv)).not.toMatch(/Asha|chest pain/);
  });

  it('is no lifecycle event: no sys-event, so no webhook and no audit row, and no per-consultation seq', async () => {
    await make().publishGoverningRun(ended);
    expect(eventEmitter.emit).not.toHaveBeenCalled();
    expect(cache.incr).not.toHaveBeenCalled();
  });

  it('never raises when Redis is down: the outcome is already on the row', async () => {
    cache.eval.mockRejectedValue(new Error('redis down'));
    await expect(make().publishGoverningRun(ended)).resolves.toBeUndefined();
  });
});

describe('subscribeTenant when Redis restarts or goes away (F4)', () => {
  const HEARTBEAT_MS = 15_000;
  const line = (seq: number, extra: object = {}) => JSON.stringify({ type: 'started', consultationId: 'c-1', seq, ...extra });

  /** `head` and `entries` answer the buffer read; `headRead` answers the heartbeat's. */
  function start(options: { head: number; entries?: string[]; headRead?: () => Promise<unknown>; since?: number }) {
    const live = new Subject<string>();
    subscriber.subscribeToChannel.mockResolvedValue(live.asObservable());
    cache.eval.mockImplementation(async (_script: string, numKeys: number) =>
      numKeys === 2 ? [String(options.head), options.entries ?? []] : options.headRead ? options.headRead() : String(options.head),
    );
    const frames: Array<Record<string, unknown>> = [];
    let completed = false;
    const subscription = make()
      .subscribeTenant('tenant-a', options.since)
      .subscribe({ next: (event) => frames.push(JSON.parse(event.data as string)), complete: () => (completed = true) });
    return { live, frames, subscription, completed: () => completed };
  }

  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-11-04T10:00:00.000Z') });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('delivers a frame a restart numbered lower, after a resync that makes it the next one', async () => {
    const { live, frames, subscription } = start({ head: 100, entries: [line(100)] });
    await vi.advanceTimersByTimeAsync(1);

    live.next(line(1));
    live.next(line(2));

    expect(frames).toEqual([
      { type: 'resync', seq: 0, at: '2026-11-04T10:00:00.001Z' },
      { type: 'started', consultationId: 'c-1', seq: 1 },
      { type: 'started', consultationId: 'c-1', seq: 2 },
    ]);
    subscription.unsubscribe();
  });

  it('still drops a frame the list or replay already covered, when it arrives just after the handover', async () => {
    const { live, frames, subscription } = start({ head: 3, since: 2, entries: [line(1), line(2), line(3)] });
    await vi.advanceTimersByTimeAsync(1);

    // Published before the buffer was read, delivered after: pub/sub is another connection.
    live.next(line(2));
    live.next(line(3));
    live.next(line(4));

    expect(frames.map((frame) => [frame.type, frame.seq])).toEqual([
      ['started', 3],
      ['started', 4],
    ]);
    subscription.unsubscribe();
  });

  it('tells a restarted frame from a repeat even when the number is the same', async () => {
    const { live, frames, subscription } = start({ head: 1, entries: [line(1, { at: 'before' })] });
    await vi.advanceTimersByTimeAsync(1);

    live.next(line(1, { at: 'after the restart' }));

    expect(frames.map((frame) => frame.type)).toEqual(['resync', 'started']);
    expect(frames[1]).toMatchObject({ seq: 1, at: 'after the restart' });
    subscription.unsubscribe();
  });

  it('heartbeats carry the head, read once per heartbeat', async () => {
    const { frames, subscription } = start({ head: 41 });
    await vi.advanceTimersByTimeAsync(1);
    cache.eval.mockClear();
    cache.eval.mockResolvedValue('42');

    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);

    expect(frames).toEqual([{ type: 'heartbeat', seq: 42, at: expect.any(String) }]);
    expect(cache.eval).toHaveBeenCalledTimes(1);
    expect(cache.eval.mock.calls[0]).toContain(liveSeqKey('tenant-a'));
    subscription.unsubscribe();
  });

  it('a heartbeat that finds the head lowered sends a resync first, once', async () => {
    const { live, frames, subscription } = start({ head: 41, headRead: async () => '0' });
    await vi.advanceTimersByTimeAsync(1);

    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
    live.next(line(1));

    expect(frames.map((frame) => [frame.type, frame.seq])).toEqual([
      ['resync', 0],
      ['heartbeat', 0],
      ['heartbeat', 0],
      ['started', 1],
    ]);
    subscription.unsubscribe();
  });

  it('reads an unreadable head as no news, not as a restart', async () => {
    const { frames, subscription } = start({ head: 41, headRead: async () => null });
    await vi.advanceTimersByTimeAsync(1);

    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);

    expect(frames).toEqual([{ type: 'heartbeat', seq: 41, at: expect.any(String) }]);
    subscription.unsubscribe();
  });

  it('a frame delivered during the head read is neither a restart nor ahead of the heartbeat', async () => {
    let answer!: (head: string) => void;
    const { live, frames, subscription } = start({ head: 41, headRead: () => new Promise((resolve) => (answer = resolve)) });
    await vi.advanceTimersByTimeAsync(1);

    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
    live.next(line(42));
    answer('41');
    await vi.advanceTimersByTimeAsync(1);

    expect(frames.map((frame) => [frame.type, frame.seq])).toEqual([
      ['started', 42],
      ['heartbeat', 42],
    ]);
    subscription.unsubscribe();
  });

  it('a restart the relay already answered during the head read gets no second resync', async () => {
    let answer!: (head: string) => void;
    const { live, frames, subscription } = start({ head: 41, headRead: () => new Promise((resolve) => (answer = resolve)) });
    await vi.advanceTimersByTimeAsync(1);

    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
    live.next(line(1));
    answer('1');
    await vi.advanceTimersByTimeAsync(1);

    expect(frames.map((frame) => [frame.type, frame.seq])).toEqual([
      ['resync', 0],
      ['started', 1],
      ['heartbeat', 1],
    ]);
    subscription.unsubscribe();
  });

  it('after the first heartbeat a frame numbered at or below the delivered one is a restart, whatever its bytes', async () => {
    const { live, frames, subscription } = start({ head: 41, entries: [line(41)] });
    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
    frames.length = 0;

    live.next(line(41));

    expect(frames.map((frame) => [frame.type, frame.seq])).toEqual([
      ['resync', 40],
      ['started', 41],
    ]);
    subscription.unsubscribe();
  });

  it('a subscribe during a disconnect ends the stream instead of leaving only heartbeats', async () => {
    const { frames, completed } = (() => {
      subscriber.subscribeToChannel.mockResolvedValue(EMPTY);
      cache.eval.mockResolvedValue(null);
      const collected: Array<Record<string, unknown>> = [];
      let done = false;
      make()
        .subscribeTenant('tenant-a', 4)
        .subscribe({ next: (event) => collected.push(JSON.parse(event.data as string)), complete: () => (done = true) });
      return { frames: collected, completed: () => done };
    })();
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS * 2);

    expect(frames.every((frame) => frame.type === 'resync')).toBe(true);
    expect(frames.length).toBeGreaterThan(0);
    expect(completed()).toBe(true);
  });

  it('a channel that completes later ends the stream too', async () => {
    const { live, frames, completed, subscription } = start({ head: 5 });
    await vi.advanceTimersByTimeAsync(1);

    live.complete();

    expect(frames).toEqual([expect.objectContaining({ type: 'resync' })]);
    expect(completed()).toBe(true);
    subscription.unsubscribe();
  });
});

describe('currentLiveSeq', () => {
  it('reads the head of the tenant stream', async () => {
    cache.eval.mockResolvedValue('41');
    await expect(make().currentLiveSeq('tenant-a')).resolves.toBe(41);
    expect(cache.eval.mock.calls[0]).toContain(liveSeqKey('tenant-a'));
  });

  it('is 0 before anything was published', async () => {
    cache.eval.mockResolvedValue(null);
    await expect(make().currentLiveSeq('tenant-a')).resolves.toBe(0);
  });

  it('is 0 when Redis is down, which makes the client re-read rather than miss a frame', async () => {
    cache.eval.mockRejectedValue(new Error('redis down'));
    await expect(make().currentLiveSeq('tenant-a')).resolves.toBe(0);
  });
});

/**
 * TASK-1143 AC-2, AC-3, AC-4, AC-5, AC-7 — the tenant live stream beside the per-consultation one.
 *
 * The Lua itself runs against a real Redis in
 * `integration/lifecycle-tenant-stream.integration.test.ts`; this file pins what the publisher hands it.
 */
import { SysEventType } from '@arcaai/domains';
import { firstValueFrom, Subject, take, toArray } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConsultationPipelineEvent } from '../../events/consultation.events';
import {
  CONSULTATION_LIVE_REPLAY_SIZE,
  ConsultationLifecycleEventPublisher,
  lifecycleChannel,
  LIFECYCLE_REPLAY_SIZE,
  liveChannel,
  planLiveReplay,
} from '../lifecycle-event.publisher';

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

/** The arguments of the one script a lifecycle publish runs. */
function publishCall() {
  expect(cache.eval).toHaveBeenCalledTimes(1);
  const [script, numKeys, ...args] = cache.eval.mock.calls[0] as [string, number, ...unknown[]];
  const keys = args.slice(0, numKeys) as string[];
  const argv = args.slice(numKeys);
  return { script, numKeys, keys, argv, frames: argv.filter((a) => typeof a === 'string' && a.startsWith('{')).map((a) => JSON.parse(a as string)) };
}

beforeEach(() => {
  vi.clearAllMocks();
  cache.incr.mockResolvedValue(7);
  cache.eval.mockResolvedValue(1);
});

describe('publish: consultation and tenant frames go out in one script', () => {
  it('writes both channels and both buffers atomically, with one eval', async () => {
    await make().publish(subject, 'started');
    const { script, keys, argv } = publishCall();
    expect(script.match(/'PUBLISH'/g)).toHaveLength(2);
    expect(script.match(/'RPUSH'/g)).toHaveLength(2);
    expect(argv).toContain(lifecycleChannel('c-1'));
    expect(argv).toContain(-LIFECYCLE_REPLAY_SIZE);
    expect(argv).toContain(liveChannel('tenant-a'));
    expect(argv).toContain(-CONSULTATION_LIVE_REPLAY_SIZE);
    expect(keys.filter((key) => key.includes('tenant-a'))).toHaveLength(2);
    expect(keys.filter((key) => key.includes('c-1'))).toHaveLength(2);
  });

  it('gives the tenant frame its own sequence, allocated inside the script', async () => {
    await make().publish(subject, 'started');
    const { script, frames, keys } = publishCall();
    // The tenant seq is not in the frame the publisher hands over: Redis numbers it, so frames
    // can never reach the buffer out of order.
    expect(frames[1]).not.toHaveProperty('seq');
    expect(script).toContain("redis.call('INCR', KEYS[4])");
    expect(keys[3]).toContain('tenant-a');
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

  it('sends a change another service announced down the same script, for that payload`s tenant', async () => {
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

  it('throttles per consultation inside one script, on the tenant stream only', async () => {
    await make().onSegmentsStored(stored as never);
    const { script, keys, argv, frames } = publishCall();
    expect(script).toContain("'SET', KEYS[1], '1', 'NX', 'PX'");
    expect(keys[0]).toContain('c-1');
    expect(argv).toContain(liveChannel('tenant-a'));
    expect(argv).not.toContain(lifecycleChannel('c-1'));
    expect(frames).toHaveLength(1);
    expect(Object.keys(frames[0]).sort()).toEqual(FRAME_KEYS);
    expect(frames[0]).toMatchObject({ type: 'activity', consultationId: 'c-1', at: stored.timestamp });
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

describe('currentLiveSeq', () => {
  it('reads the head of the tenant stream', async () => {
    cache.eval.mockResolvedValue('41');
    await expect(make().currentLiveSeq('tenant-a')).resolves.toBe(41);
    expect(cache.eval.mock.calls[0]).toContain(`${liveChannel('tenant-a')}:seq`);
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

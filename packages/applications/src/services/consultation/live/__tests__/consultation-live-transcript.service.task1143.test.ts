/**
 * TASK-1143 AC-15, AC-16, OD-7, OD-8 — the live transcript stream.
 *
 *  - replay what is stored after `afterSeq`, then follow, in order, with no gap and no duplicate;
 *  - finalized segments only: raw STT frames are not a source;
 *  - no plaintext in Redis: the wake-up carries ids, and text is read per connected reader;
 *  - one audit row per stream opened, ids only;
 *  - ends with a frame saying why, keeps the last utterances a stop flushes, and is bounded.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { NotFoundException } from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import { Subject, type Subscription } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SysEventType } from '@arcaai/domains';
import type { ConsultationLiveTranscriptFrame, ConsultationTranscriptSegment } from '@arcaai/types';
import { lifecycleChannel } from '../../lifecycle/lifecycle-event.publisher';
import {
  CONSULTATION_LIVE_FINAL_GRACE_MS,
  CONSULTATION_LIVE_RECONCILE_EVERY,
  ConsultationLiveTranscriptService,
  liveTranscriptChannel,
} from '../consultation-live-transcript.service';

const TENANT = 'tenant-a';
const CID = 'cons-1';
const HEARTBEAT_MS = 15_000;

function segment(idx: number, overrides: Partial<ConsultationTranscriptSegment> = {}): ConsultationTranscriptSegment {
  return { id: `seg-${idx}`, idx, encounterSeq: 1, offsetMs: idx * 1000, durationMs: 900, speaker: 'doctor', text: `PHI text ${idx}`, ...overrides };
}

function make(options: { status?: string; processing?: string; stored?: number[]; head?: number } = {}) {
  const state = {
    status: options.status ?? 'RECORDING',
    processing: options.processing ?? 'IDLE',
    stored: (options.stored ?? []).map((idx) => segment(idx)),
    head: options.head ?? Math.max(0, ...(options.stored ?? [])),
    missing: false,
  };
  const cls = new ClsService(new AsyncLocalStorage() as never);
  const seenTenants: unknown[] = [];

  const consultations = {
    findByIdOrNull: vi.fn(async (id: string) => {
      seenTenants.push(cls.get('tenantId' as never));
      return state.missing ? null : { id, tenantId: TENANT, status: state.status, processing: state.processing, segmentSeqHead: state.head };
    }),
  };
  const history = {
    readSegmentRange: vi.fn(async (_tenantId: string, _consultationId: string, from: number, to: number) => {
      seenTenants.push(cls.get('tenantId' as never));
      return state.stored.filter((item) => item.idx >= from && item.idx <= to);
    }),
  };
  const channels = new Map<string, Subject<string>>();
  const redis = {
    subscribeToChannel: vi.fn(async (channel: string) => {
      const subject = channels.get(channel) ?? new Subject<string>();
      channels.set(channel, subject);
      return subject.asObservable();
    }),
  };
  const events = { emit: vi.fn() };
  const cache = { publish: vi.fn(async () => undefined) };
  const service = new ConsultationLiveTranscriptService(
    consultations as never,
    history as never,
    events as never,
    cls as never,
    cache as never,
    redis as never,
  );

  const frames: ConsultationLiveTranscriptFrame[] = [];
  const outcome = { completed: false };
  let subscription: Subscription | undefined;

  const open = (afterSeq?: number, user: unknown = { id: 'admin-1' }) =>
    cls.runWith({ tenantId: TENANT, user } as never, () => {
      subscription = service.openStream(CID, afterSeq).subscribe({
        next: (event) => frames.push(JSON.parse(event.data as string) as ConsultationLiveTranscriptFrame),
        complete: () => {
          outcome.completed = true;
        },
      });
    });

  const store = (...indexes: number[]) => {
    state.stored.push(...indexes.map((idx) => segment(idx)));
    state.head = Math.max(state.head, ...indexes);
  };
  const wake = () => channels.get(liveTranscriptChannel(CID))?.next(JSON.stringify({ type: 'segments_stored', consultationId: CID }));
  const lifecycle = () => channels.get(lifecycleChannel(CID))?.next(JSON.stringify({ type: 'stopped', consultationId: CID, seq: 1 }));
  const indexes = () => frames.flatMap((frame) => (frame.type === 'segment' ? [frame.idx] : []));
  const last = () => frames[frames.length - 1];

  return {
    service,
    state,
    cls,
    seenTenants,
    consultations,
    history,
    redis,
    channels,
    events,
    cache,
    frames,
    outcome,
    open,
    store,
    wake,
    lifecycle,
    indexes,
    last,
    close: () => subscription?.unsubscribe(),
  };
}

const settle = async () => {
  for (let tick = 0; tick < 25; tick += 1) await new Promise((resolve) => setImmediate(resolve));
};

const viewed = (events: { emit: ReturnType<typeof vi.fn> }) =>
  events.emit.mock.calls.filter(([type]) => type === SysEventType.ResourceViewed).map(([, event]) => event as Record<string, unknown>);

afterEach(() => vi.useRealTimers());

describe('replay, then follow', () => {
  it('replays what is stored after `afterSeq`, in the transcript read`s shape', async () => {
    const harness = make({ stored: [1, 2, 3] });
    harness.open(1);
    await settle();
    expect(harness.indexes()).toEqual([2, 3]);
    expect(harness.frames[0]).toEqual({ type: 'segment', ...segment(2) });
    harness.close();
  });

  it('replays everything without `afterSeq`', async () => {
    const harness = make({ stored: [1, 2] });
    harness.open();
    await settle();
    expect(harness.indexes()).toEqual([1, 2]);
    harness.close();
  });

  it('follows new segments without a gap or a duplicate', async () => {
    const harness = make({ stored: [1] });
    harness.open();
    await settle();
    harness.store(2, 3);
    harness.wake();
    await settle();
    harness.store(4);
    harness.wake();
    harness.wake();
    await settle();
    expect(harness.indexes()).toEqual([1, 2, 3, 4]);
    harness.close();
  });

  it('subscribes to both channels BEFORE its first read, so a segment stored while it connects is not lost', async () => {
    const harness = make({ stored: [1] });
    const order: string[] = [];
    harness.redis.subscribeToChannel.mockImplementation(async (channel: string) => {
      order.push(channel);
      const subject = harness.channels.get(channel) ?? new Subject<string>();
      harness.channels.set(channel, subject);
      return subject.asObservable();
    });
    harness.consultations.findByIdOrNull.mockImplementation(async (id: string) => {
      order.push('read');
      return { id, tenantId: TENANT, status: 'RECORDING', processing: 'IDLE', segmentSeqHead: harness.state.head };
    });
    harness.open();
    await settle();
    expect(order.slice(0, 2).sort()).toEqual([lifecycleChannel(CID), liveTranscriptChannel(CID)].sort());
    expect(order.lastIndexOf('read')).toBeGreaterThan(1);
    expect(harness.indexes()).toEqual([1]);
    harness.close();
  });

  it('a wake during a read is not lost, and reads never overlap', async () => {
    const harness = make({ stored: [1] });
    harness.open();
    await settle();

    let release: () => void = () => undefined;
    let running = 0;
    let most = 0;
    const original = harness.history.readSegmentRange.getMockImplementation()!;
    harness.history.readSegmentRange.mockImplementation(async (...args: Parameters<typeof original>) => {
      running += 1;
      most = Math.max(most, running);
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      running -= 1;
      return original(...args);
    });

    harness.store(2);
    harness.wake();
    await settle();
    harness.store(3);
    harness.wake();
    harness.wake();
    await settle();
    release();
    await settle();
    release();
    await settle();

    expect(most).toBe(1);
    expect(harness.indexes()).toEqual([1, 2, 3]);
    harness.close();
  });

  it('reads a backlog in bounded pages and skips a missing number', async () => {
    const stored = Array.from({ length: 250 }, (_, i) => i + 1).filter((idx) => idx !== 120);
    const harness = make({ stored, head: 250 });
    harness.open();
    await settle();
    expect(harness.indexes()).toEqual(stored);
    const widths = harness.history.readSegmentRange.mock.calls.map(([, , from, to]) => to - from + 1);
    expect(Math.max(...widths)).toBeLessThanOrEqual(100);
    harness.close();
  });

  it('keeps the cross-mic flag the transcript read reports', async () => {
    const harness = make();
    harness.state.stored.push(segment(1, { crossMicDuplicate: true }));
    harness.state.head = 1;
    harness.open();
    await settle();
    expect(harness.frames[0]).toMatchObject({ idx: 1, crossMicDuplicate: true });
    harness.close();
  });

  it('runs its reads in the reader`s tenant, though a wake arrives outside the request', async () => {
    const harness = make({ stored: [1] });
    harness.open();
    await settle();
    harness.seenTenants.length = 0;
    harness.store(2);
    harness.wake();
    await settle();
    expect(harness.seenTenants.length).toBeGreaterThan(0);
    expect(new Set(harness.seenTenants)).toEqual(new Set([TENANT]));
    harness.close();
  });

  it('retries from the same place when a read fails', async () => {
    const harness = make({ stored: [1] });
    harness.open();
    await settle();
    harness.store(2);
    harness.history.readSegmentRange.mockRejectedValueOnce(new Error('db down'));
    harness.wake();
    await settle();
    expect(harness.indexes()).toEqual([1]);
    expect(harness.outcome.completed).toBe(false);
    harness.wake();
    await settle();
    expect(harness.indexes()).toEqual([1, 2]);
    harness.close();
  });
});

describe('finalized segments only', () => {
  it('listens to its wake-up and the lifecycle, never to raw STT frames', async () => {
    const harness = make({ stored: [1] });
    harness.open();
    await settle();
    const channels = harness.redis.subscribeToChannel.mock.calls.map(([channel]) => channel);
    expect(channels.sort()).toEqual([lifecycleChannel(CID), liveTranscriptChannel(CID)].sort());
    expect(channels.some((channel) => channel.startsWith('stt:'))).toBe(false);
    harness.close();
  });

  it('never relays a channel payload as a frame: a partial on the channel reaches no reader', async () => {
    const harness = make({ stored: [1] });
    harness.open();
    await settle();
    harness.channels.get(liveTranscriptChannel(CID))?.next(JSON.stringify({ type: 'segment', idx: 99, text: 'partial words', isFinal: false }));
    await settle();
    expect(harness.indexes()).toEqual([1]);
    expect(JSON.stringify(harness.frames)).not.toContain('partial words');
    harness.close();
  });
});

describe('no plaintext in Redis', () => {
  it('publishes ids only when segments are stored', async () => {
    const harness = make();
    await harness.service.onSegmentsStored({
      consultationId: CID,
      tenantId: TENANT,
      timestamp: '2026-11-04T10:00:00.000Z',
      status: 'RECORDING',
      processing: 'IDLE',
      processingReason: null,
      closedReason: null,
      encounterSeq: 1,
      version: 1,
    });
    expect(harness.cache.publish).toHaveBeenCalledTimes(1);
    const [channel, message] = harness.cache.publish.mock.calls[0] as unknown as [string, string];
    expect(channel).toBe(liveTranscriptChannel(CID));
    expect(JSON.parse(message)).toEqual({ type: 'segments_stored', consultationId: CID });
  });

  it('a stream never writes to Redis, however much text it delivers', async () => {
    const harness = make({ stored: [1, 2] });
    harness.open();
    await settle();
    harness.store(3);
    harness.wake();
    await settle();
    expect(harness.frames.some((frame) => frame.type === 'segment' && frame.text === 'PHI text 3')).toBe(true);
    expect(harness.cache.publish).not.toHaveBeenCalled();
    harness.close();
  });

  it('a Redis failure on the wake-up never reaches ingest', async () => {
    const harness = make();
    harness.cache.publish.mockRejectedValueOnce(new Error('redis down'));
    await expect(
      harness.service.onSegmentsStored({
        consultationId: CID,
        tenantId: TENANT,
        timestamp: 'x',
        status: 'RECORDING',
        processing: 'IDLE',
        processingReason: null,
        closedReason: null,
        encounterSeq: 1,
        version: 1,
      }),
    ).resolves.toBeUndefined();
  });
});

describe('audit', () => {
  it('writes exactly one row per stream opened, however many lines it delivers', async () => {
    const harness = make({ stored: [1, 2, 3] });
    harness.open(1);
    await settle();
    harness.store(4);
    harness.wake();
    await settle();
    const rows = viewed(harness.events);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      resourceId: CID,
      forceAuditLog: true,
      responsibleEntityId: 'admin-1',
      tenantId: TENANT,
      data: { action: 'consultation_live_transcript_opened', consultationId: CID, afterSeq: 1 },
    });
    expect(JSON.stringify(rows)).not.toContain('PHI text');
    expect(JSON.stringify(rows)).not.toContain('doctor');
    harness.close();
  });

  it('records `afterSeq: 0` for a stream from the start', async () => {
    const harness = make();
    harness.open();
    await settle();
    expect(viewed(harness.events)[0].data).toMatchObject({ afterSeq: 0 });
    harness.close();
  });

  it('a reconnect is a new open, so a new row', async () => {
    const harness = make({ stored: [1] });
    harness.open();
    await settle();
    harness.close();
    harness.open(1);
    await settle();
    expect(viewed(harness.events)).toHaveLength(2);
    harness.close();
  });

  it('writes the row before any text can leave', async () => {
    const harness = make({ stored: [1] });
    harness.open();
    expect(viewed(harness.events)).toHaveLength(1);
    expect(harness.frames).toEqual([]);
    await settle();
    harness.close();
  });
});

describe('closing', () => {
  it('ends with a frame when recording has stopped and its final landed', async () => {
    const harness = make({ stored: [1] });
    harness.open();
    await settle();
    harness.store(2);
    harness.state.status = 'STOPPED';
    harness.lifecycle();
    await settle();
    expect(harness.indexes()).toEqual([1, 2]);
    expect(harness.last()).toMatchObject({ type: 'closed', reason: 'stopped', status: 'STOPPED', lastSeq: 2 });
    expect(harness.outcome.completed).toBe(true);
  });

  it.each(['APPROVED', 'CLOSED_COMPLETE', 'CLOSED_INCOMPLETE'])('ends with `terminal` on %s', async (status) => {
    const harness = make({ stored: [1] });
    harness.open();
    await settle();
    harness.state.status = status;
    harness.lifecycle();
    await settle();
    expect(harness.last()).toMatchObject({ type: 'closed', reason: 'terminal', status });
    expect(harness.outcome.completed).toBe(true);
  });

  it('replays then ends at once when opened on a finished session', async () => {
    const harness = make({ status: 'CLOSED_COMPLETE', stored: [1, 2] });
    harness.open();
    await settle();
    expect(harness.indexes()).toEqual([1, 2]);
    expect(harness.last()).toMatchObject({ type: 'closed', reason: 'terminal', lastSeq: 2 });
    expect(harness.outcome.completed).toBe(true);
  });

  it('ends with `not_recording` on a session that never started', async () => {
    const harness = make({ status: 'OPEN' });
    harness.open();
    await settle();
    expect(harness.last()).toMatchObject({ type: 'closed', reason: 'not_recording', status: 'OPEN', lastSeq: 0 });
    expect(harness.outcome.completed).toBe(true);
  });

  it('ends when the consultation is gone', async () => {
    const harness = make({ stored: [1] });
    harness.open();
    await settle();
    harness.state.missing = true;
    harness.lifecycle();
    await settle();
    expect(harness.last()).toMatchObject({ type: 'closed', reason: 'terminal', status: null, lastSeq: 1 });
    expect(harness.outcome.completed).toBe(true);
  });

  it('stays open through a pause', async () => {
    const harness = make({ stored: [1] });
    harness.open();
    await settle();
    harness.state.status = 'PAUSED';
    harness.lifecycle();
    await settle();
    expect(harness.outcome.completed).toBe(false);
    harness.state.status = 'RECORDING';
    harness.store(2);
    harness.wake();
    await settle();
    expect(harness.indexes()).toEqual([1, 2]);
    harness.close();
  });

  it('stays open while the stop finalizes, delivers what it flushes, then ends on the final', async () => {
    const harness = make({ stored: [1] });
    harness.open();
    await settle();
    harness.state.status = 'STOPPED';
    harness.state.processing = 'FINALIZING_TRANSCRIPT';
    harness.lifecycle();
    await settle();
    expect(harness.outcome.completed).toBe(false);

    harness.store(2);
    harness.wake();
    await settle();
    expect(harness.indexes()).toEqual([1, 2]);
    expect(harness.outcome.completed).toBe(false);

    harness.state.processing = 'IDLE';
    harness.lifecycle();
    await settle();
    expect(harness.last()).toMatchObject({ type: 'closed', reason: 'stopped', lastSeq: 2 });
    expect(harness.outcome.completed).toBe(true);
  });

  it('delivers nothing after its closing frame', async () => {
    const harness = make({ stored: [1] });
    harness.open();
    await settle();
    harness.state.status = 'CLOSED_COMPLETE';
    harness.lifecycle();
    await settle();
    const before = harness.frames.length;
    harness.store(2);
    harness.wake();
    await settle();
    expect(harness.frames).toHaveLength(before);
  });
});

describe('bounded resources', () => {
  /** Advance fake time through the helper's timers and the promises they start. */
  const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);

  it('keeps the connection alive once per interval, not once per channel', async () => {
    vi.useFakeTimers();
    const harness = make({ stored: [] });
    harness.open();
    await advance(HEARTBEAT_MS);
    expect(harness.frames.filter((frame) => frame.type === 'heartbeat')).toHaveLength(1);
    await advance(HEARTBEAT_MS);
    expect(harness.frames.filter((frame) => frame.type === 'heartbeat')).toHaveLength(2);
    harness.close();
  });

  it('does not read while nothing happens, but for one slow reconcile', async () => {
    vi.useFakeTimers();
    const harness = make({ stored: [1] });
    harness.open();
    await advance(1);
    const afterOpen = harness.consultations.findByIdOrNull.mock.calls.length;
    await advance(HEARTBEAT_MS * (CONSULTATION_LIVE_RECONCILE_EVERY - 1));
    expect(harness.consultations.findByIdOrNull.mock.calls.length).toBe(afterOpen);
    await advance(HEARTBEAT_MS);
    expect(harness.consultations.findByIdOrNull.mock.calls.length).toBe(afterOpen + 1);
    expect(harness.history.readSegmentRange).toHaveBeenCalledTimes(1);
    harness.close();
  });

  it('a reconcile picks up a stop and a segment whose signals were lost', async () => {
    vi.useFakeTimers();
    const harness = make({ stored: [1] });
    harness.open();
    await advance(1);
    harness.store(2);
    harness.state.status = 'STOPPED';
    await advance(HEARTBEAT_MS * CONSULTATION_LIVE_RECONCILE_EVERY);
    expect(harness.indexes()).toEqual([1, 2]);
    expect(harness.last()).toMatchObject({ type: 'closed', reason: 'stopped', lastSeq: 2 });
    expect(harness.outcome.completed).toBe(true);
  });

  it('gives up waiting for a final that never lands', async () => {
    vi.useFakeTimers();
    const harness = make({ status: 'STOPPED', processing: 'FINALIZING_TRANSCRIPT', stored: [1] });
    harness.open();
    await advance(1);
    expect(harness.outcome.completed).toBe(false);
    await advance(CONSULTATION_LIVE_FINAL_GRACE_MS + HEARTBEAT_MS * CONSULTATION_LIVE_RECONCILE_EVERY);
    expect(harness.last()).toMatchObject({ type: 'closed', reason: 'stopped', status: 'STOPPED', lastSeq: 1 });
    expect(harness.outcome.completed).toBe(true);
  });

  it('releases both channels and reads nothing more on disconnect', async () => {
    const harness = make({ stored: [1] });
    harness.open();
    await settle();
    expect([...harness.channels.values()].every((subject) => subject.observed)).toBe(true);
    harness.close();
    expect([...harness.channels.values()].some((subject) => subject.observed)).toBe(false);
    const reads = harness.consultations.findByIdOrNull.mock.calls.length;
    harness.store(2);
    harness.wake();
    await settle();
    expect(harness.consultations.findByIdOrNull.mock.calls.length).toBe(reads);
    expect(harness.indexes()).toEqual([1]);
  });

  it('releases both channels after its closing frame', async () => {
    const harness = make({ status: 'CLOSED_COMPLETE' });
    harness.open();
    await settle();
    expect(harness.outcome.completed).toBe(true);
    expect([...harness.channels.values()].some((subject) => subject.observed)).toBe(false);
  });

  it('stops reading a backlog when the reader leaves', async () => {
    const harness = make({ stored: Array.from({ length: 300 }, (_, i) => i + 1) });
    const original = harness.history.readSegmentRange.getMockImplementation()!;
    let pages = 0;
    harness.history.readSegmentRange.mockImplementation(async (...args: Parameters<typeof original>) => {
      pages += 1;
      if (pages === 1) harness.close();
      return original(...args);
    });
    harness.open();
    await settle();
    expect(pages).toBe(1);
  });

  it('frames a Redis setup failure and ends', async () => {
    const harness = make();
    harness.redis.subscribeToChannel.mockRejectedValue(new Error('redis down'));
    harness.open();
    await settle();
    expect(harness.frames).toEqual([{ type: 'error', consultationId: CID, message: expect.any(String) }]);
    expect(harness.outcome.completed).toBe(true);
  });
});

describe('assertInTenant', () => {
  it('passes a consultation of the working tenant', async () => {
    const harness = make();
    await expect(harness.service.assertInTenant(CID, TENANT)).resolves.toBeUndefined();
  });

  it('answers 404 for another tenant`s consultation', async () => {
    const harness = make();
    await expect(harness.service.assertInTenant(CID, 'tenant-b')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('answers 404 for an unknown one', async () => {
    const harness = make();
    harness.state.missing = true;
    await expect(harness.service.assertInTenant(CID, TENANT)).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('openStream', () => {
  it('refuses to open with no working tenant, and writes no row', () => {
    const harness = make();
    expect(() => harness.cls.runWith({ user: { id: 'sa' } } as never, () => harness.service.openStream(CID))).toThrow();
    expect(viewed(harness.events)).toHaveLength(0);
  });
});

import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TextProxyController } from '../text-proxy.controller';

/**
 * TASK-1184 W8 F6 (OD-W7-44) — lab E-20 node2b.
 *
 * When the NODE running a text pod dies, the relayed upstream socket goes silent (no FIN/RST) and the
 * client used to hear only the gateway's own heartbeats until TCP broke (69–71 s; up to the 300 s
 * read timeout if the node never returns). A live text pod sends a byte at least every 15 s, so the
 * relay now ends the stream with the terminal `UPSTREAM_STREAM_ERROR` frame after the governed idle
 * period (`textStreaming.upstreamIdleTimeoutMs`) with no upstream byte. The client resumes with
 * Last-Event-ID on a live pod, whose lease check answers `GENERATION_PRODUCER_LOST`.
 *
 * It must DESTROY its own upstream subscription and never call the cancel route: the producer may
 * be alive elsewhere.
 */

const KEY = 'textStreaming.upstreamIdleTimeoutMs';
const DEFAULT_IDLE_MS = 45_000;

function makeResponse() {
  const written: string[] = [];
  const res = new EventEmitter() as any;
  res.written = written;
  res.setHeader = vi.fn();
  res.flushHeaders = vi.fn();
  res.write = vi.fn((chunk: Buffer | string) => {
    written.push(typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
    return true;
  });
  res.end = vi.fn(() => {
    res.writableEnded = true;
  });
  res.status = vi.fn(() => res);
  res.json = vi.fn();
  res.writableEnded = false;
  res.headersSent = true;
  return res;
}

function build(effectiveSettings?: { resolveEffective: ReturnType<typeof vi.fn> }) {
  const upstream = new EventEmitter() as EventEmitter & { destroy: ReturnType<typeof vi.fn> };
  upstream.destroy = vi.fn();
  const http = { axiosRef: { get: vi.fn(async () => ({ data: upstream })), post: vi.fn() } };
  const cls = { get: vi.fn((key: string) => (key === 'tenantId' ? 'tenant-1' : null)), getId: vi.fn(() => 'corr') };
  const ctrl = new TextProxyController(
    http as never,
    { fetchByCodeName: vi.fn() } as never,
    cls as never,
    { findById: vi.fn() } as never,
    { findById: vi.fn() } as never,
    { findById: vi.fn() } as never,
    { findById: vi.fn() } as never,
    { findById: vi.fn() } as never,
    { getObject: vi.fn() } as never,
    { getConfigValue: vi.fn(() => 'http://text') } as never,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    { recordUsage: vi.fn().mockResolvedValue({ outboxIds: [], events: 0 }) } as never,
    undefined,
    effectiveSettings as never,
  );
  const logger = { warn: vi.fn(), error: vi.fn(), log: vi.fn(), debug: vi.fn() };
  (ctrl as unknown as { logger: typeof logger }).logger = logger;
  return { ctrl, upstream, logger, http };
}

const settingOf = (value: unknown) => ({
  resolveEffective: vi.fn(async (key: string) => ({ key, tier: 'global-kv', value, sourceScope: 'system' })),
});

const errorFrames = (res: { written: string[] }) => res.written.filter((chunk) => chunk.startsWith('event: error'));

describe('TextProxyController.streamTaskEvents — upstream idle timeout (TASK-1184 W8 F6)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('ends a silent upstream with UPSTREAM_STREAM_ERROR after the governed idle period, destroying (not cancelling) it', async () => {
    const settings = settingOf(30_000);
    const { ctrl, upstream, logger, http } = build(settings);
    const res = makeResponse();

    await ctrl.streamTaskEvents('task-7', undefined, res as never);
    expect(settings.resolveEffective).toHaveBeenCalledTimes(1);
    expect(settings.resolveEffective).toHaveBeenCalledWith(KEY, expect.objectContaining({ tenantId: 'tenant-1' }));

    upstream.emit('data', Buffer.from('id: 1\nevent: chunk\ndata: {"text":"a"}\n\n'));
    await vi.advanceTimersByTimeAsync(29_999);
    expect(errorFrames(res)).toHaveLength(0);
    expect(upstream.destroy).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    const frames = errorFrames(res);
    expect(frames).toHaveLength(1);
    expect(frames[0]).toContain('UPSTREAM_STREAM_ERROR');
    expect(upstream.destroy).toHaveBeenCalled();
    expect(res.end).toHaveBeenCalled();
    // Never the cancel route: the producer may be alive on another pod.
    expect(http.axiosRef.post).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ taskId: 'task-7', idleMs: 30_000 }));
    // Every timer is gone: no heartbeat into an ended response, no second idle fire.
    expect(vi.getTimerCount()).toBe(0);
  });

  it('the gateway`s OWN heartbeats do not count as upstream bytes', async () => {
    const { ctrl } = build(settingOf(DEFAULT_IDLE_MS));
    const res = makeResponse();

    await ctrl.streamTaskEvents('task-7', undefined, res as never);
    await vi.advanceTimersByTimeAsync(DEFAULT_IDLE_MS - 1);
    // Heartbeats at 15 s and 30 s went out, yet the idle clock kept running.
    expect(res.written.filter((chunk: string) => chunk === ':keepalive\n\n').length).toBeGreaterThanOrEqual(2);
    expect(errorFrames(res)).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(1);
    expect(errorFrames(res)).toHaveLength(1);
  });

  it('an upstream that sends text`s keepalive comment every 15 s never trips it', async () => {
    const { ctrl, upstream } = build(settingOf(DEFAULT_IDLE_MS));
    const res = makeResponse();

    await ctrl.streamTaskEvents('task-7', undefined, res as never);
    for (let i = 0; i < 40; i += 1) {
      await vi.advanceTimersByTimeAsync(15_000);
      upstream.emit('data', Buffer.from(': ping\n\n'));
    }

    expect(errorFrames(res)).toHaveLength(0);
    expect(upstream.destroy).not.toHaveBeenCalled();
    expect(res.end).not.toHaveBeenCalled();
  });

  it('a setting read failure falls back to the 45 000 ms default', async () => {
    const settings = { resolveEffective: vi.fn().mockRejectedValue(new Error('kv down')) };
    const { ctrl, upstream } = build(settings);
    const res = makeResponse();

    await ctrl.streamTaskEvents('task-7', undefined, res as never);
    await vi.advanceTimersByTimeAsync(DEFAULT_IDLE_MS - 1);
    expect(errorFrames(res)).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(1);
    expect(errorFrames(res)).toHaveLength(1);
    expect(upstream.destroy).toHaveBeenCalled();
  });

  it('an unusable stored value falls back to the default too', async () => {
    const { ctrl } = build(settingOf('soon'));
    const res = makeResponse();

    await ctrl.streamTaskEvents('task-7', undefined, res as never);
    await vi.advanceTimersByTimeAsync(DEFAULT_IDLE_MS - 1);
    expect(errorFrames(res)).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(errorFrames(res)).toHaveLength(1);
  });

  it('clears the idle timer on normal completion', async () => {
    const { ctrl, upstream } = build(settingOf(DEFAULT_IDLE_MS));
    const res = makeResponse();

    await ctrl.streamTaskEvents('task-7', undefined, res as never);
    upstream.emit('data', Buffer.from('id: 1\nevent: done\ndata: {}\n\n'));
    upstream.emit('end');

    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(errorFrames(res)).toHaveLength(0);
  });

  it('clears the idle timer when the upstream errors', async () => {
    const { ctrl, upstream } = build(settingOf(DEFAULT_IDLE_MS));
    const res = makeResponse();

    await ctrl.streamTaskEvents('task-7', undefined, res as never);
    upstream.emit('error', new Error('socket hang up'));

    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    // Exactly the one frame from the error path, never a second from the idle timer.
    expect(errorFrames(res)).toHaveLength(1);
  });

  it('clears the idle timer when the client hangs up', async () => {
    const { ctrl, upstream } = build(settingOf(DEFAULT_IDLE_MS));
    const res = makeResponse();

    await ctrl.streamTaskEvents('task-7', undefined, res as never);
    res.emit('close');

    expect(vi.getTimerCount()).toBe(0);
    expect(upstream.destroy).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(errorFrames(res)).toHaveLength(0);
  });

  it('with no settings service wired, the default governs', async () => {
    const { ctrl } = build(undefined);
    const res = makeResponse();

    await ctrl.streamTaskEvents('task-7', undefined, res as never);
    await vi.advanceTimersByTimeAsync(DEFAULT_IDLE_MS - 1);
    expect(errorFrames(res)).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(errorFrames(res)).toHaveLength(1);
  });
});

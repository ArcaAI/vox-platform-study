/** BUG-103 — the sweep stops and drains what nobody will stop, through the clinician's own Stop sequence. */
import { describe, expect, it, vi } from 'vitest';
import { ConsultationTimeoutSweepService } from '../consultation-timeout-sweep.service';

vi.mock('cron', () => ({ CronJob: class {} }));

function build(opts: { paused?: string[]; overlong?: string[]; failStop?: string; values?: Record<string, number>; wired?: boolean } = {}) {
  const toRows = (ids: string[] = []) => ids.map((id) => ({ id, tenantId: 't-1' }));
  const repo = {
    findStalePaused: vi.fn(async () => toRows(opts.paused)),
    findOverlongRecording: vi.fn(async () => toRows(opts.overlong)),
  };
  const calls: string[] = [];
  const lifecycle = {
    stop: vi.fn(async (id: string) => {
      calls.push(`transition:${id}`);
      if (id === opts.failStop) throw new Error('illegal');
      return {};
    }),
  };
  const live = {
    markHandoffPending: vi.fn(async (id: string) => void calls.push(`handoff:${id}`)),
    stop: vi.fn(async (id: string) => void calls.push(`drain:${id}`)),
  };
  const loop = { signalConsultationEnding: vi.fn(async (id: string) => void calls.push(`signal:${id}`)) };
  const cls = { run: (...args: unknown[]) => (args[args.length - 1] as () => unknown)(), set: vi.fn(), get: vi.fn() };
  const settings = { getValueWithDefault: vi.fn((key: string, fallback: unknown) => opts.values?.[key] ?? fallback) };
  const wired = opts.wired ?? true;
  const service = new ConsultationTimeoutSweepService(
    repo as never,
    cls as never,
    settings as never,
    {} as never,
    lifecycle as never,
    {} as never,
    undefined,
    wired ? (live as never) : undefined,
    wired ? (loop as never) : undefined,
  );
  return { service, repo, lifecycle, live, loop, calls };
}

describe('sweepAutoStop', () => {
  it('runs the same sequence as a manual Stop: handoff, transition, drain, loop signal', async () => {
    const { service, calls, lifecycle } = build({ paused: ['c-1'] });
    await expect(service.sweepAutoStop()).resolves.toEqual({ eligible: 1, stopped: 1, failed: 0 });
    expect(calls).toEqual(['handoff:c-1', 'transition:c-1', 'drain:c-1', 'signal:c-1']);
    expect(lifecycle.stop).toHaveBeenCalledWith('c-1', { waitForFinal: false, autoReason: 'auto_stop_stale' });
  });

  it('names the ceiling as the reason for an overlong recording', async () => {
    const { service, lifecycle } = build({ overlong: ['c-2'] });
    await service.sweepAutoStop();
    expect(lifecycle.stop).toHaveBeenCalledWith('c-2', { waitForFinal: false, autoReason: 'auto_stop_max_duration' });
  });

  it('reads both windows from settings, defaulting to 60 and 240 minutes', async () => {
    const { service, repo } = build();
    const before = Date.now();
    await service.sweepAutoStop();
    const [paused] = repo.findStalePaused.mock.calls[0] as unknown as [Date];
    const [overlong] = repo.findOverlongRecording.mock.calls[0] as unknown as [Date];
    expect(Math.round((before - paused.getTime()) / 60_000)).toBe(60);
    expect(Math.round((before - overlong.getTime()) / 60_000)).toBe(240);
  });

  it('a platform admin setting a window to 0 turns that leg off', async () => {
    const { service, repo } = build({ values: { 'consultation.state.pausedAutoStopMinutes': 0, 'consultation.state.recordingMaxMinutes': 0 } });
    await service.sweepAutoStop();
    expect(repo.findStalePaused).not.toHaveBeenCalled();
    expect(repo.findOverlongRecording).not.toHaveBeenCalled();
  });

  it('one failing row does not stop the rest, and is not signalled as ended', async () => {
    const { service, loop } = build({ paused: ['bad', 'good'], failStop: 'bad' });
    await expect(service.sweepAutoStop()).resolves.toEqual({ eligible: 2, stopped: 1, failed: 1 });
    expect(loop.signalConsultationEnding).toHaveBeenCalledTimes(1);
    expect(loop.signalConsultationEnding.mock.calls[0]?.[0]).toBe('good');
  });

  it('stands down rather than stop without the drain', async () => {
    const { service, lifecycle } = build({ paused: ['c-1'], wired: false });
    await expect(service.sweepAutoStop()).resolves.toEqual({ eligible: 0, stopped: 0, failed: 0 });
    expect(lifecycle.stop).not.toHaveBeenCalled();
  });
});

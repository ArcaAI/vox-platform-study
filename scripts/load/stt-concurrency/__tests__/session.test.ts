import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSessionState, runSession, type SessionPlan } from '../session';
import { FakeApi, type FakeBehaviour } from './fake-socket';

const frames = (count: number) => Array.from({ length: count }, () => new Uint8Array(2560));

function plan(count: number, overrides: Partial<SessionPlan> = {}): SessionPlan {
  return {
    index: 0,
    frames: frames(count),
    frameMs: 80,
    connectTimeoutMs: 1000,
    readyTimeoutMs: 1000,
    finalizeTimeoutMs: 2000,
    closeTimeoutMs: 500,
    ...overrides,
  };
}

async function run(behaviour: FakeBehaviour, sessionPlan: SessionPlan, signal: AbortSignal = new AbortController().signal) {
  const api = new FakeApi(() => behaviour);
  const state = createSessionState(sessionPlan);
  const done = runSession(state, sessionPlan, api, signal);
  await vi.runAllTimersAsync();
  await done;
  return { api, state, record: state.record, socket: api.sockets[0] };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('a session that runs to the end', () => {
  it('sends every frame, gets its tail and closes without a server-side delete', async () => {
    const { record, api, socket } = await run({ finals: [{ endTime: 0.8, delayMs: 300 }] }, plan(10));
    expect(record.outcome).toBe('completed');
    expect(record.reason).toBeNull();
    expect(record.framesPlanned).toBe(10);
    expect(record.framesSent).toBe(10);
    expect(record.allFramesAccepted).toBe(true);
    expect(record.finalCount).toBe(1);
    expect(record.closeCode).toBe(1000);
    expect(record.closeReason).toBe('Session closed by client');
    expect(record.teardown).toBe('clean');
    expect(socket?.stopSent).toBe(1);
    expect(api.removed).toEqual([]);
  });

  it('waits for ready before audio and records connect and ready times', async () => {
    const { record } = await run({}, plan(2));
    expect(record.connectMs).not.toBeNull();
    expect(record.readyMs).toBe(5);
  });

  it('paces frames at real time: ten 80 ms frames take 800 ms and leave on schedule', async () => {
    const { record, state } = await run({}, plan(10));
    expect(record.audioMs).toBe(800);
    expect(state.samples.pacingLagMs).toHaveLength(10);
    expect(Math.max(...state.samples.pacingLagMs)).toBeLessThanOrEqual(1);
  });

  it('measures end of audio to the last final', async () => {
    const { record } = await run(
      {
        finals: [
          { endTime: 0.4, delayMs: 100 },
          { endTime: 0.8, delayMs: 900 },
        ],
      },
      plan(10),
    );
    expect(record.finalCount).toBe(2);
    expect(record.endOfAudioToLastFinalMs).toBe(900);
  });

  it('measures end-of-utterance to final against the frame that carried endTime', async () => {
    // Frame 4 (the 5th) holds the audio ending at 0.4 s, and the fake answers 200 ms after sending it.
    const { record, state } = await run(
      { liveFinalAtFrame: { frame: 4, endTime: 0.4 }, partialAtFrame: { frame: 2, endTime: 0.24 }, finals: [{ endTime: 0.8, delayMs: 100 }] },
      plan(10),
    );
    expect(state.samples.eouToFinalMs).toEqual([200, 100]);
    expect(state.samples.partialLatencyMs).toEqual([30]);
    expect(record.partialCount).toBe(1);
    expect(record.finalCount).toBe(2);
  });

  it('does not count a gloss as a final', async () => {
    const sessionPlan = plan(2);
    const api = new FakeApi(() => ({ finals: [{ endTime: 0.16, delayMs: 100 }] }));
    const state = createSessionState(sessionPlan);
    const done = runSession(state, sessionPlan, api, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(50);
    api.sockets[0]?.emit('transcript', { type: 'gloss', resultType: 'gloss', text: 'x', startTime: 0, endTime: 0.08, isFinal: true });
    await vi.runAllTimersAsync();
    await done;
    expect(state.record.finalCount).toBe(1);
  });

  it('keeps no transcript text anywhere in what it records', async () => {
    const { state } = await run({ finals: [{ endTime: 0.16, delayMs: 100, text: 'PATIENT-WORDS-XYZ' }] }, plan(2));
    expect(JSON.stringify(state)).not.toContain('PATIENT-WORDS-XYZ');
  });
});

describe('a session the server drops', () => {
  it('reports it as lost, with the frames it got out and the close code and reason', async () => {
    const { record, socket } = await run({ dropAfterFrames: 4, dropCode: 1011, dropReason: 'TENANT_LOCK_UNAVAILABLE' }, plan(10));
    expect(record.outcome).toBe('lost');
    expect(record.reason).toBe('closed-mid-stream');
    expect(record.framesPlanned).toBe(10);
    expect(record.framesSent).toBe(4);
    expect(record.allFramesAccepted).toBe(false);
    expect(record.closeCode).toBe(1011);
    expect(record.closeReason).toBe('TENANT_LOCK_UNAVAILABLE');
    expect(record.closeRequested).toBe(false);
    expect(socket?.stopSent).toBe(0);
  });

  it('asks the server to end a dropped session, so a lost socket does not leave one open', async () => {
    const { record, api } = await run({ dropAfterFrames: 4 }, plan(10));
    expect(api.removed).toEqual(['session-0']);
    expect(record.teardown).toBe('removed');
  });

  it('calls it lost when the drop comes during the tail', async () => {
    const sessionPlan = plan(2);
    const api = new FakeApi(() => ({ noTerminalStatus: true }));
    const state = createSessionState(sessionPlan);
    const done = runSession(state, sessionPlan, api, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(200);
    api.sockets[0]?.drop();
    await vi.runAllTimersAsync();
    await done;
    expect(state.record.outcome).toBe('lost');
    expect(state.record.reason).toBe('closed-during-tail');
    expect(state.record.framesSent).toBe(2);
  });

  it('calls it lost when a session never reaches its terminal status', async () => {
    const { record } = await run({ noTerminalStatus: true, finals: [{ endTime: 0.16, delayMs: 10 }] }, plan(2));
    expect(record.outcome).toBe('lost');
    expect(record.reason).toBe('no-terminal-status');
  });

  it('calls it lost when voiced audio yields no final at all', async () => {
    const { record } = await run({ finals: [] }, plan(2));
    expect(record.outcome).toBe('lost');
    expect(record.reason).toBe('no-finals');
  });

  it('calls it lost when ready never comes, and sends no audio', async () => {
    const { record, socket } = await run({ neverReady: true }, plan(2));
    expect(record.outcome).toBe('lost');
    expect(record.reason).toBe('no-ready');
    expect(record.framesSent).toBe(0);
    expect(socket?.closeCalls).toBeGreaterThan(0);
  });

  it('does not call frames accepted when the gateway says it failed to forward them', async () => {
    const { record } = await run({ bridgeErrorFrames: [1, 3] }, plan(5));
    expect(record.outcome).toBe('completed');
    expect(record.framesSent).toBe(5);
    expect(record.allFramesAccepted).toBe(false);
    expect(record.errorFrames).toEqual({ BRIDGE_ERROR: 2 });
  });
});

describe('a session that does not start', () => {
  it('reports a refused create by status and code, with nothing to clean up', async () => {
    const error = Object.assign(new Error('Too many sessions'), { status: 429, code: 'QUOTA_EXCEEDED' });
    const { record, api } = await run({ createError: error }, plan(2));
    expect(record.outcome).toBe('not-started');
    expect(record.reason).toBe('create-http-429');
    expect(record.detail).toContain('QUOTA_EXCEEDED');
    expect(record.teardown).toBe('none');
    expect(api.removed).toEqual([]);
  });

  it('reports a failed handshake and ends the session it had already created', async () => {
    const { record, api } = await run({ connectError: new Error('failed to open') }, plan(2));
    expect(record.outcome).toBe('not-started');
    expect(record.reason).toBe('connect-failed');
    expect(api.removed).toEqual(['session-0']);
  });

  it('strips a ticket from a failure it keeps', async () => {
    const { record } = await run({ createError: new Error('wss://x/ws/stt/stream?sessionId=a&ticket=SECRET-TICKET failed') }, plan(2));
    expect(JSON.stringify(record)).not.toContain('SECRET-TICKET');
  });
});

describe('ending early', () => {
  it('ends the session cleanly when the operator interrupts mid-stream', async () => {
    const controller = new AbortController();
    const { record, socket, api } = await run({ onFrame: (i) => void (i === 3 && controller.abort('interrupted')) }, plan(10), controller.signal);
    expect(record.outcome).toBe('aborted');
    expect(record.reason).toBe('interrupted');
    expect(record.framesSent).toBe(4);
    expect(socket?.closeCalls).toBeGreaterThan(0);
    expect(socket?.ended).toBe(true);
    expect(api.removed).toEqual(['session-0']);
    expect(record.teardown).toBe('removed');
  });

  it('does not open a session after the run was already stopped', async () => {
    const controller = new AbortController();
    controller.abort('hard-limit');
    const { record, api } = await run({}, plan(2), controller.signal);
    expect(record.outcome).toBe('not-started');
    expect(record.reason).toBe('hard-limit');
    expect(api.opened).toEqual([]);
  });

  it('force-closes the transport when the socket will not report its close', async () => {
    const { record, socket } = await run({ closeDelayMs: 60_000 }, plan(2));
    expect(socket?.wasForced).toBe(true);
    expect(record.teardown).toBe('removed');
  });

  it('names the sessions it could not end', async () => {
    const { record } = await run({ dropAfterFrames: 1, removeError: new Error('503') }, plan(3));
    expect(record.teardown).toBe('remove-failed');
    expect(record.sessionId).toBe('session-0');
  });
});

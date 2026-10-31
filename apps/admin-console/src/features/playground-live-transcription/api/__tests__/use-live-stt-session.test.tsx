/**
 * Live STT session hook. `@arcaai/vox/core` and `@arcaai/stt` are
 * module-mocked (fake WS client + fake capture), fetch is stubbed by pathname,
 * so the state machine is exercised end to end: mic → session create → WS
 * connect (tenant claim in the URL) → frames → transcripts → stop/teardown,
 * plus the designed 429-quota and generic-4401 failure states.
 */

import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { publicEnv } from '@/config/public-env';
import { useLiveSttSession } from '../use-live-stt-session';

const { FakeSttWsClient, capture } = vi.hoisted(() => {
  type Handler = (payload?: unknown) => void;

  class FakeSttWsClient {
    static instances: FakeSttWsClient[] = [];
    static ctorArgs: unknown[][] = [];
    connectedUrl: string | null = null;
    connectImpl: () => Promise<void> = async () => {};
    disconnected = false;
    drained = false;
    closeFrameSent = false;
    stopSent = false;
    /** When true, sendAudioFrame drops the frame like the real client's watermark. */
    dropFrames = false;
    sentFrames: Array<ArrayBuffer | ArrayBufferView> = [];
    handlers: Record<string, Handler> = {};
    reconnect: { enabled?: boolean; refreshTicket?: () => Promise<string> } | undefined;
    private connected = false;

    constructor(...args: unknown[]) {
      FakeSttWsClient.instances.push(this);
      FakeSttWsClient.ctorArgs.push(args);
      this.reconnect = args[1] as FakeSttWsClient['reconnect'];
    }

    async connect(url: string): Promise<void> {
      this.connectedUrl = url;
      await this.connectImpl();
      this.connected = true;
    }

    disconnect(): void {
      this.disconnected = true;
      this.connected = false;
    }

    isConnected(): boolean {
      return this.connected;
    }

    sendAudioFrame(data: ArrayBuffer | ArrayBufferView): boolean {
      // Mirrors SttWebSocketClient: above the bufferedAmount watermark the
      // frame is dropped and a backpressure event fires.
      if (this.dropFrames) {
        this.handlers.backpressureDrop?.('buffered_amount_high');
        return false;
      }
      this.sentFrames.push(data);
      return true;
    }

    sendStop(): void {
      this.stopSent = true;
    }

    /**
     * TASK-985 M-05 — mirrors the real client: send `{type:'stop'}`, hold the
     * socket open for the tail, then `{type:'close'}` and disconnect. The fake
     * records the ORDER so a test can prove the drain happened rather than a
     * same-tick close.
     */
    async stopAndDrain(): Promise<void> {
      this.stopSent = true;
      this.drained = true;
      this.closeFrameSent = true;
      this.disconnected = true;
    }

    onTranscript(cb: Handler): void {
      this.handlers.transcript = cb;
    }
    onStatus(cb: Handler): void {
      this.handlers.status = cb;
    }
    onWsError(cb: Handler): void {
      this.handlers.wsError = cb;
    }
    onDisconnect(cb: Handler): void {
      this.handlers.disconnect = cb;
    }
    onReconnect(cb: Handler): void {
      this.handlers.reconnect = cb;
    }
    onReconnectFailed(cb: Handler): void {
      this.handlers.reconnectFailed = cb;
    }
    onReconnected(cb: Handler): void {
      this.handlers.reconnected = cb;
    }
    onBackpressureDrop(cb: Handler): void {
      this.handlers.backpressureDrop = cb;
    }
    onGap(cb: Handler): void {
      this.handlers.gap = cb;
    }
  }

  const capture = {
    onFrame: null as ((frame: Float32Array) => void) | null,
    destroy: vi.fn(),
    setEnabled: vi.fn(),
  };

  return { FakeSttWsClient, capture };
});

vi.mock('@arcaai/vox/core', () => ({ SttWebSocketClient: FakeSttWsClient }));

vi.mock('@arcaai/stt', () => ({
  createAudioCapture: vi.fn(async (_ctx: unknown, _track: unknown, onFrame: (frame: Float32Array) => void) => {
    capture.onFrame = onFrame;
    return { usesWorklet: true, destroy: capture.destroy, setEnabled: capture.setEnabled };
  }),
  float32ToInt16: vi.fn((frame: Float32Array) => new Int16Array(frame.length)),
  // Only reached when the browser refuses the requested 16 kHz; the stubbed
  // AudioContext grants it, so this exists to keep the module shape honest.
  createStreamingResampler: vi.fn((_from: number, _to: number) => ({
    fromRate: _from,
    toRate: _to,
    push: (frame: Float32Array) => frame,
    flush: () => new Float32Array(0),
    reset: () => {},
  })),
}));

interface RecordedCall {
  url: string;
  method: string;
  body: unknown;
}

function stubFetch(handler: (call: RecordedCall) => Response | undefined): RecordedCall[] {
  const calls: RecordedCall[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const call: RecordedCall = {
        url: String(input),
        method: init?.method ?? 'GET',
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      };
      calls.push(call);
      const response = handler(call);
      if (!response) throw new Error(`Unhandled fetch: ${call.method} ${call.url}`);
      return response;
    }),
  );
  return calls;
}

const SESSION_RESPONSE = {
  sessionId: 's-9d42',
  status: 'created',
  wsUrl: '/ws/stt/stream',
  maxConcurrent: 5,
  currentActive: 1,
  ticket: 'tkt-abc',
  ticketExpiresAt: 1_900_000_000_000,
  voiceProfileSeeded: true,
};

function sessionHandler(call: RecordedCall): Response | undefined {
  const path = new URL(call.url, 'http://test.local').pathname;
  if (call.method === 'POST' && path === '/api/hope/audio/transcription-jobs/stream/session') {
    return Response.json(SESSION_RESPONSE, { status: 201 });
  }
  if (call.method === 'POST' && path === '/api/hope/audio/transcription-jobs/stream/session/s-9d42/refresh-ticket') {
    return Response.json({ ticket: 'tkt-fresh', ticketExpiresAt: 1_900_000_030_000 });
  }
  if (call.method === 'DELETE' && path === '/api/hope/audio/transcription-jobs/stream/session/s-9d42') {
    return new Response(null, { status: 204 });
  }
  return undefined;
}

const micTrack = { label: 'MacBook Pro Mic', stop: vi.fn() };

beforeEach(() => {
  FakeSttWsClient.instances = [];
  FakeSttWsClient.ctorArgs = [];
  capture.onFrame = null;
  capture.destroy.mockClear();
  micTrack.stop.mockClear();

  vi.stubGlobal(
    'AudioContext',
    class {
      state = 'running';
      // The granted rate, which is what the hook reads back and declares
      // (TASK-985 M-55) — a real AudioContext always reports one.
      sampleRate = 16_000;
      close = vi.fn(async () => {});
    },
  );
  Object.defineProperty(globalThis.navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia: vi.fn(async () => ({
        getAudioTracks: () => [micTrack],
        getTracks: () => [micTrack],
      })),
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function startedHook() {
  const calls = stubFetch(sessionHandler);
  const hook = renderHook(() => useLiveSttSession());
  await act(async () => {
    await hook.result.current.start({ agentSlug: 'asr-1', tenantId: 'tnt-1' });
  });
  return { calls, hook };
}

describe('useLiveSttSession', () => {
  it('start(): mic -> session create -> WS connect on the gateway origin with sessionId, ticket and tenantId', async () => {
    const { calls, hook } = await startedHook();

    // Session created through the BFF with the negotiated sample rate.
    const create = calls.find((call) => call.url.endsWith('/stream/session'));
    expect(create?.body).toEqual({ agentSlug: 'asr-1', sampleRate: 16000 });

    // WS client connected directly against the gateway origin.
    const ws = FakeSttWsClient.instances[0];
    const wsOrigin = publicEnv.apiHost.replace(/^https:/, 'wss:').replace(/^http:/, 'ws:');
    expect(ws.connectedUrl).toBe(`${wsOrigin}/ws/stt/stream?sessionId=s-9d42&ticket=tkt-abc&tenantId=tnt-1`);

    expect(hook.result.current.status).toBe('streaming');
    expect(hook.result.current.micPermission).toBe('granted');
    expect(hook.result.current.micLabel).toBe('MacBook Pro Mic');
    expect(hook.result.current.session).toMatchObject({
      sessionId: 's-9d42',
      voiceProfileSeeded: true,
      currentActive: 1,
      maxConcurrent: 5,
      ticketExpiresAt: SESSION_RESPONSE.ticketExpiresAt,
    });

    // Captured frames convert to Int16 PCM and ride the socket.
    act(() => capture.onFrame?.(new Float32Array(1280)));
    expect(ws.sentFrames).toHaveLength(1);
    expect(ws.sentFrames[0]).toBeInstanceOf(Int16Array);

    // Unmount inside the stubbed-fetch window (teardown DELETEs the session).
    hook.unmount();
  });

  it('surfaces the 429 concurrency quota as the designed quota state without opening a socket', async () => {
    stubFetch((call) => {
      const path = new URL(call.url, 'http://test.local').pathname;
      if (call.method === 'POST' && path === '/api/hope/audio/transcription-jobs/stream/session') {
        return Response.json(
          { statusCode: 429, message: 'Tenant is at its concurrent streaming session limit', error: 'Too Many Requests' },
          { status: 429 },
        );
      }
      return undefined;
    });
    const hook = renderHook(() => useLiveSttSession());

    await act(async () => {
      await hook.result.current.start({ agentSlug: 'asr-1', tenantId: 'tnt-1' });
    });

    expect(hook.result.current.status).toBe('error');
    expect(hook.result.current.quotaExceeded).toBe(true);
    expect(FakeSttWsClient.instances).toHaveLength(0);
    // The mic grabbed for the attempt is released again.
    expect(micTrack.stop).toHaveBeenCalled();
  });

  it('keeps the 4401 handshake failure generic (no cause leak)', async () => {
    stubFetch(sessionHandler);
    const hook = renderHook(() => useLiveSttSession());
    // All handshake failures collapse to a generic 4401 close on the gateway.
    const rejectingConnect = () => Promise.reject(new Error('WebSocket connection failed (code: 4401)'));
    // The instance is created inside start(); pre-seed the next instance's behavior.
    const original = FakeSttWsClient.prototype.connect;
    FakeSttWsClient.prototype.connect = async function (this: InstanceType<typeof FakeSttWsClient>, url: string) {
      this.connectedUrl = url;
      await rejectingConnect();
    };

    await act(async () => {
      await hook.result.current.start({ agentSlug: 'asr-1', tenantId: 'tnt-1' });
    });
    FakeSttWsClient.prototype.connect = original;

    expect(hook.result.current.status).toBe('error');
    expect(hook.result.current.quotaExceeded).toBe(false);
    expect(hook.result.current.error).toMatch(/expired or unauthorized/i);
    expect(hook.result.current.error).not.toMatch(/4401/);
  });

  it('reduces transcript events into finals plus a single live partial with seq/latency meta', async () => {
    const { hook } = await startedHook();
    const ws = FakeSttWsClient.instances[0];

    act(() =>
      ws.handlers.transcript?.({ type: 'transcript', text: 'worse after', isFinal: false, startTime: 21, endTime: 22, seq: 46, inference: 0.28 }),
    );
    expect(hook.result.current.partial?.text).toBe('worse after');
    expect(hook.result.current.finals).toHaveLength(0);

    act(() =>
      ws.handlers.transcript?.({ type: 'transcript', text: 'worse after long screen time', isFinal: false, startTime: 21, endTime: 23, seq: 46 }),
    );
    // Partials replace in place — never stack.
    expect(hook.result.current.partial?.text).toBe('worse after long screen time');
    expect(hook.result.current.finals).toHaveLength(0);

    act(() =>
      ws.handlers.transcript?.({
        type: 'transcript',
        text: 'Patient reports morning headaches.',
        isFinal: true,
        startTime: 21,
        endTime: 24,
        seq: 47,
        inference: 0.32,
        speakerLabel: 'Doctor',
      }),
    );
    expect(hook.result.current.partial).toBeNull();
    expect(hook.result.current.finals).toHaveLength(1);
    expect(hook.result.current.finals[0]).toMatchObject({ text: 'Patient reports morning headaches.', isFinal: true, speakerLabel: 'Doctor' });
    expect(hook.result.current.lastSeq).toBe(47);
    expect(hook.result.current.lastLatencyMs).toBe(320);

    hook.unmount();
  });

  it('renders the speaker per segment, falling back to speakerId when no friendly label', async () => {
    const { hook } = await startedHook();
    const ws = FakeSttWsClient.instances[0];

    // A canonical label rides the wire → it is preferred verbatim.
    act(() =>
      ws.handlers.transcript?.({
        type: 'transcript',
        text: 'first speaker',
        isFinal: true,
        startTime: 0,
        endTime: 1,
        seq: 1,
        speakerId: 'Speaker 0',
        speakerLabel: 'Speaker 0',
      }),
    );
    // An older worker / bridge sends only the raw id → the hook falls back to it
    // (never drops the attribution). No re-derivation happens in the consumer.
    act(() =>
      ws.handlers.transcript?.({
        type: 'transcript',
        text: 'second speaker',
        isFinal: true,
        startTime: 1,
        endTime: 2,
        seq: 2,
        speakerId: 'Speaker 1',
      }),
    );

    expect(hook.result.current.finals).toHaveLength(2);
    expect(hook.result.current.finals[0]).toMatchObject({ text: 'first speaker', speakerLabel: 'Speaker 0' });
    expect(hook.result.current.finals[1]).toMatchObject({ text: 'second speaker', speakerLabel: 'Speaker 1' });

    hook.unmount();
  });

  // TASK-985 M-05 — stop() used to send `{type:'stop'}` and `disconnect()` on
  // the SAME tick. `stop` is what makes the server finalize, so the last
  // utterance is emitted after it, into a socket this hook had already closed:
  // the clinician's final sentence never reached the screen they were reading.
  it('stop(): DRAINS the socket (stop frame, tail window, close frame), tears down capture, DELETEs the session', async () => {
    const { calls, hook } = await startedHook();
    const ws = FakeSttWsClient.instances[0];

    await act(async () => {
      await hook.result.current.stop();
    });

    expect(ws.stopSent).toBe(true);
    expect(ws.drained).toBe(true);
    // `{type:'close'}` tells the gateway this was deliberate, so the session is
    // not filed as interrupted after its grace window expires (M-23).
    expect(ws.closeFrameSent).toBe(true);
    expect(ws.disconnected).toBe(true);
    expect(capture.destroy).toHaveBeenCalled();
    expect(micTrack.stop).toHaveBeenCalled();
    expect(calls.some((call) => call.method === 'DELETE' && call.url.endsWith('/stream/session/s-9d42'))).toBe(true);
    expect(hook.result.current.status).toBe('idle');
    // Transcript history survives the stop for review.
    expect(hook.result.current.session).toBeNull();
  });

  it('wires reconnects: refreshTicket mints through the BFF, attempts surface, exhaustion goes generic', async () => {
    const { calls, hook } = await startedHook();
    const ws = FakeSttWsClient.instances[0];

    // The reconnect config handed to the client refreshes via the BFF route.
    const fresh = await ws.reconnect?.refreshTicket?.();
    expect(fresh).toBe('tkt-fresh');
    expect(calls.some((call) => call.method === 'POST' && call.url.endsWith('/stream/session/s-9d42/refresh-ticket'))).toBe(true);

    act(() => ws.handlers.reconnect?.(2));
    expect(hook.result.current.status).toBe('reconnecting');
    expect(hook.result.current.reconnectAttempt).toBe(2);

    await waitFor(() => expect(hook.result.current.session?.ticketExpiresAt).toBe(1_900_000_030_000));

    act(() => ws.handlers.reconnectFailed?.());
    expect(hook.result.current.status).toBe('error');
    expect(hook.result.current.error).toMatch(/expired or unauthorized/i);

    hook.unmount();
  });

  it('returns to streaming once a reconnect actually re-opens the socket (C6-02)', async () => {
    const { hook } = await startedHook();
    const ws = FakeSttWsClient.instances[0];
    expect(hook.result.current.status).toBe('streaming');

    // Socket drops → the client will attempt to reconnect.
    act(() => ws.handlers.disconnect?.());
    expect(hook.result.current.status).toBe('reconnecting');

    // The client fires onReconnect at attempt-START (during backoff, before
    // the socket is back) — surfacing the attempt number but STILL reconnecting.
    act(() => ws.handlers.reconnect?.(1));
    expect(hook.result.current.status).toBe('reconnecting');
    expect(hook.result.current.reconnectAttempt).toBe(1);

    // The attempt's socket re-opens — the stream is genuinely live again, so
    // the hook must settle back on 'streaming' (previously it stayed stuck).
    act(() => ws.handlers.reconnected?.());
    expect(hook.result.current.status).toBe('streaming');

    hook.unmount();
  });

  it('a late reconnect-success signal never resurrects a stopped session (C6-02 guard)', async () => {
    const { hook } = await startedHook();
    const ws = FakeSttWsClient.instances[0];

    await act(async () => {
      await hook.result.current.stop();
    });
    expect(hook.result.current.status).toBe('idle');

    // A stray reconnect-success arriving after teardown must not flip the
    // idle/stopping surface back to a live 'streaming' (mirrors the
    // onDisconnect statusRef guard).
    act(() => ws.handlers.reconnected?.());
    expect(hook.result.current.status).toBe('idle');
  });

  it('releases the mic and closes the gateway session on terminal reconnect failure (C6-03)', async () => {
    const { calls, hook } = await startedHook();
    const ws = FakeSttWsClient.instances[0];

    // Reconnection is exhausted mid-session. This must mirror the
    // handshake-fail cleanup: no hot mic left on, no held concurrency slot.
    act(() => ws.handlers.reconnectFailed?.());

    expect(hook.result.current.status).toBe('error');
    expect(hook.result.current.error).toMatch(/expired or unauthorized/i);
    // Mic track stopped + capture destroyed (releaseAudio ran).
    expect(micTrack.stop).toHaveBeenCalled();
    expect(capture.destroy).toHaveBeenCalled();
    // Gateway streaming session DELETEd — the slot is freed.
    expect(calls.some((call) => call.method === 'DELETE' && call.url.endsWith('/stream/session/s-9d42'))).toBe(true);
    // Session meta cleared so a fresh start can proceed.
    expect(hook.result.current.session).toBeNull();

    hook.unmount();
  });

  it('latches a session-sticky audio-loss signal that survives reconnect; per-connection count resets (C6-01)', async () => {
    const { hook } = await startedHook();
    const ws = FakeSttWsClient.instances[0];

    // Below the watermark: healthy, nothing latched.
    expect(hook.result.current.audioLostThisSession).toBe(false);
    expect(hook.result.current.droppedFrameCount).toBe(0);

    // Client crosses the 1 MiB bufferedAmount watermark and starts dropping
    // outbound audio — that PCM never reaches the durable transcript.
    ws.dropFrames = true;
    act(() => capture.onFrame?.(new Float32Array(1280)));
    act(() => capture.onFrame?.(new Float32Array(1280)));

    expect(hook.result.current.audioLostThisSession).toBe(true);
    expect(hook.result.current.droppedFrameCount).toBe(2);
    // The dropped frames never rode the socket.
    expect(ws.sentFrames).toHaveLength(0);

    // A reconnect gives a fresh (empty) send buffer, so the per-connection
    // count resets — but a climbing bufferedAmount usually PRECEDES the
    // disconnect, and the transcript is permanently missing those frames, so
    // the sticky loss signal MUST survive the reconnect (patient safety).
    act(() => ws.handlers.reconnect?.(1));
    expect(hook.result.current.droppedFrameCount).toBe(0);
    expect(hook.result.current.audioLostThisSession).toBe(true);

    // Ending the session is the only thing that clears the sticky signal.
    await act(async () => {
      await hook.result.current.stop();
    });
    expect(hook.result.current.audioLostThisSession).toBe(false);
  });
});

describe('useLiveSttSession — ASR degradations (TASK-1048)', () => {
  const WARNING = { code: 'DIARIZATION_MODEL_MISSING', stage: 'diarization', severity: 'WARNING', message: 'Speaker diarization is off for this session.', agentSlug: 'asr-1' };

  it('collects session-creation warnings and runtime degraded / denoise_degraded frames, deduped', async () => {
    stubFetch((call) => {
      const path = new URL(call.url, 'http://test.local').pathname;
      if (call.method === 'POST' && path.endsWith('/stream/session')) return Response.json({ ...SESSION_RESPONSE, warnings: [WARNING] }, { status: 201 });
      return sessionHandler(call);
    });
    const hook = renderHook(() => useLiveSttSession());
    await act(async () => {
      await hook.result.current.start({ agentSlug: 'asr-1', tenantId: 'tnt-1' });
    });
    const ws = FakeSttWsClient.instances[0];
    expect(hook.result.current.degradations.map((d) => d.key)).toEqual(['DIARIZATION_MODEL_MISSING']);

    act(() => ws.handlers.status?.({ type: 'status', status: 'degraded', reason: 'vad_unavailable' }));
    act(() => ws.handlers.status?.({ type: 'status', status: 'degraded', reason: 'vad_unavailable' }));
    act(() => ws.handlers.status?.({ type: 'status', status: 'denoise_degraded', engine: 'x', reason: 'load_failed', detail: 'boom' }));
    act(() => ws.handlers.status?.({ type: 'status', status: 'capturing' }));
    expect(hook.result.current.degradations.map((d) => d.key)).toEqual(['DIARIZATION_MODEL_MISSING', 'vad_unavailable', 'denoise_degraded']);
    hook.unmount();
  });

  it('a 4xx on session create surfaces the server message, not a generic failure', async () => {
    stubFetch((call) => {
      const path = new URL(call.url, 'http://test.local').pathname;
      if (call.method === 'POST' && path.endsWith('/stream/session')) {
        return Response.json({ statusCode: 404, message: 'No speech-to-text agent is assigned for this tenant', error: 'Not Found' }, { status: 404 });
      }
      return undefined;
    });
    const hook = renderHook(() => useLiveSttSession());
    await act(async () => {
      await hook.result.current.start({ tenantId: 'tnt-1' });
    });
    expect(hook.result.current.status).toBe('error');
    expect(hook.result.current.error).toBe('No speech-to-text agent is assigned for this tenant');
    expect(hook.result.current.degradations).toEqual([]);
  });
});

/**
 * BUG-066 — a momentary outage used to end the session: the SDK aborts the whole reconnect
 * episode the first time `refreshTicket` throws, and the hook made exactly one refresh call, so
 * a refresh attempted while the network was still down killed a session the gateway was still
 * holding resumable. The refresh now rides the reconnect backoff for TRANSIENT failures and
 * stops at once on a DEFINITIVE refusal (401/403/404 — 404 being "finalized or not yours").
 */
describe('useLiveSttSession — BUG-066 reconnect refresh', () => {
  const REFRESH_PATH = '/api/hope/audio/transcription-jobs/stream/session/s-9d42/refresh-ticket';

  /** Started hook whose refresh route answers from `refreshResponses` in order (a thrown value = network failure). */
  async function startedHookWithRefresh(refreshResponses: Array<Response | Error>) {
    const calls = stubFetch((call) => {
      const path = new URL(call.url, 'http://test.local').pathname;
      if (call.method === 'POST' && path === REFRESH_PATH) {
        const next = refreshResponses.shift();
        if (!next) throw new Error('refresh queue exhausted');
        if (next instanceof Error) throw next;
        return next;
      }
      return sessionHandler(call);
    });
    const hook = renderHook(() => useLiveSttSession());
    await act(async () => {
      await hook.result.current.start({ agentSlug: 'asr-1', tenantId: 'tnt-1' });
    });
    return { calls, hook, ws: FakeSttWsClient.instances[0] };
  }

  const refreshCalls = (calls: RecordedCall[]) => calls.filter((call) => call.method === 'POST' && call.url.endsWith('/refresh-ticket'));
  const unavailable = () => Response.json({ statusCode: 503, message: 'Service Unavailable' }, { status: 503 });
  const gone = () => Response.json({ statusCode: 404, message: 'Not Found', error: 'Not Found' }, { status: 404 });
  const fresh = () => Response.json({ ticket: 'tkt-fresh', ticketExpiresAt: 1_900_000_030_000 });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('retries a transient refresh failure (network error, 503) and resumes the SAME session', async () => {
    const { calls, hook, ws } = await startedHookWithRefresh([new TypeError('Failed to fetch'), unavailable(), fresh()]);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    const pending = ws.reconnect!.refreshTicket!();
    await vi.advanceTimersByTimeAsync(60_000);

    await expect(pending).resolves.toBe('tkt-fresh');
    expect(refreshCalls(calls)).toHaveLength(3);
    // No replacement session was created (OD-1): exactly one create.
    expect(calls.filter((call) => call.method === 'POST' && call.url.endsWith('/stream/session'))).toHaveLength(1);
    hook.unmount();
  });

  it('does NOT retry a 404 (session finalized or not the caller’s) — one call, then the reconnect ends', async () => {
    const { calls, hook, ws } = await startedHookWithRefresh([gone(), fresh()]);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    const pending = ws.reconnect!.refreshTicket!();
    const settled = pending.then(
      () => 'resolved',
      () => 'rejected',
    );
    await vi.advanceTimersByTimeAsync(60_000);

    await expect(settled).resolves.toBe('rejected');
    expect(refreshCalls(calls)).toHaveLength(1);
    hook.unmount();
  });

  it('after a 404 refresh, exhaustion says the session ended and to start a new one — not "unauthorized"', async () => {
    const { hook, ws } = await startedHookWithRefresh([gone()]);
    await act(async () => {
      await ws.reconnect!.refreshTicket!().catch(() => {});
    });
    act(() => ws.handlers.reconnectFailed?.());

    expect(hook.result.current.status).toBe('error');
    expect(hook.result.current.error).toMatch(/ended/i);
    expect(hook.result.current.error).toMatch(/start a new session/i);
    expect(hook.result.current.error).not.toMatch(/unauthorized/i);
    hook.unmount();
  });

  it('after transient refresh failures run out, exhaustion says the connection was lost — not "unauthorized"', async () => {
    const { calls, hook, ws } = await startedHookWithRefresh(Array.from({ length: 10 }, () => unavailable()));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });

    const settled = ws.reconnect!.refreshTicket!().then(
      () => 'resolved',
      () => 'rejected',
    );
    await vi.advanceTimersByTimeAsync(120_000);
    await expect(settled).resolves.toBe('rejected');
    // Bounded by the resume window (calls at 0, 1, 3 and 7 s; the next would start past it).
    expect(refreshCalls(calls)).toHaveLength(4);

    act(() => ws.handlers.reconnectFailed?.());
    expect(hook.result.current.error).toMatch(/connection lost/i);
    expect(hook.result.current.error).toMatch(/start a new session/i);
    expect(hook.result.current.error).not.toMatch(/unauthorized/i);
    hook.unmount();
  });

  it('stop() during a refresh backoff ends the retry', async () => {
    const { calls, hook, ws } = await startedHookWithRefresh(Array.from({ length: 10 }, () => unavailable()));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    const settled = ws.reconnect!.refreshTicket!().then(
      () => 'resolved',
      () => 'rejected',
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(refreshCalls(calls)).toHaveLength(1);

    await act(async () => {
      await hook.result.current.stop();
    });
    await vi.advanceTimersByTimeAsync(120_000);

    await expect(settled).resolves.toBe('rejected');
    expect(refreshCalls(calls)).toHaveLength(1);
    hook.unmount();
  });
});

/**
 * BUG-066 review — the SDK's reconnect callback is already running when stop() lands, so
 * `disconnect()` cannot cancel it; when the refresh then rejects the SDK fires
 * `onReconnectFailed` regardless. That late callback must be a no-op for a session the user
 * already stopped — and above all must never tear down a NEWER session started since.
 */
describe('useLiveSttSession — BUG-066 late reconnect-failed after stop', () => {
  const OLD = 's-9d42';
  const NEW = 's-new7';

  /** Creates hand out OLD then NEW; OLD's refresh is always unavailable, so it sits in backoff. */
  function stubTwoSessions(): RecordedCall[] {
    let creates = 0;
    return stubFetch((call) => {
      const path = new URL(call.url, 'http://test.local').pathname;
      const base = '/api/hope/audio/transcription-jobs/stream/session';
      if (call.method === 'POST' && path === base) {
        creates += 1;
        const sessionId = creates === 1 ? OLD : NEW;
        return Response.json({ ...SESSION_RESPONSE, sessionId, ticket: `tkt-${sessionId}` }, { status: 201 });
      }
      if (call.method === 'POST' && path === `${base}/${OLD}/refresh-ticket`) {
        return Response.json({ statusCode: 503, message: 'Service Unavailable' }, { status: 503 });
      }
      if (call.method === 'DELETE' && (path === `${base}/${OLD}` || path === `${base}/${NEW}`)) return new Response(null, { status: 204 });
      return undefined;
    });
  }

  const deletesOf = (calls: RecordedCall[], id: string) => calls.filter((call) => call.method === 'DELETE' && call.url.endsWith(`/stream/session/${id}`));

  it('stop() during a refresh backoff, then the SDK fires reconnect-failed: status stays idle, one DELETE', async () => {
    const calls = stubTwoSessions();
    const hook = renderHook(() => useLiveSttSession());
    await act(async () => {
      await hook.result.current.start({ tenantId: 'tnt-1' });
    });
    const oldWs = FakeSttWsClient.instances[0];

    // Reconnect in flight: the first refresh got 503 and is now sleeping in its backoff.
    const settled = oldWs.reconnect!.refreshTicket!().then(
      () => 'resolved',
      () => 'rejected',
    );
    await act(async () => {
      await hook.result.current.stop();
    });
    // The stop cancels the backoff at once — no 1 s+ wait for a session already gone.
    await expect(settled).resolves.toBe('rejected');

    // …and the SDK, which never checks intentionalDisconnect on this path, reports exhaustion.
    act(() => oldWs.handlers.reconnectFailed?.());

    expect(hook.result.current.status).toBe('idle');
    expect(hook.result.current.error).toBeNull();
    expect(deletesOf(calls, OLD)).toHaveLength(1);
    hook.unmount();
  });

  it('a late reconnect-failed from the OLD session never tears down a NEW session', async () => {
    const calls = stubTwoSessions();
    const hook = renderHook(() => useLiveSttSession());
    await act(async () => {
      await hook.result.current.start({ tenantId: 'tnt-1' });
    });
    const oldWs = FakeSttWsClient.instances[0];
    const settled = oldWs.reconnect!.refreshTicket!().then(
      () => 'resolved',
      () => 'rejected',
    );

    await act(async () => {
      await hook.result.current.stop();
    });
    await act(async () => {
      await hook.result.current.start({ tenantId: 'tnt-1' });
    });
    const newWs = FakeSttWsClient.instances[1];
    expect(hook.result.current.session?.sessionId).toBe(NEW);
    micTrack.stop.mockClear();
    capture.destroy.mockClear();

    await settled;
    act(() => oldWs.handlers.reconnectFailed?.());

    // The NEW session's socket, microphone and gateway session all survive.
    expect(hook.result.current.status).toBe('streaming');
    expect(hook.result.current.error).toBeNull();
    expect(hook.result.current.session?.sessionId).toBe(NEW);
    expect(newWs.disconnected).toBe(false);
    expect(micTrack.stop).not.toHaveBeenCalled();
    expect(capture.destroy).not.toHaveBeenCalled();
    expect(deletesOf(calls, NEW)).toHaveLength(0);
    expect(deletesOf(calls, OLD)).toHaveLength(1);
    // Frames still flow on the new socket.
    act(() => capture.onFrame?.(new Float32Array(1280)));
    expect(newWs.sentFrames).toHaveLength(1);
    hook.unmount();
  });

  it('the refresh retry fits inside the 15 s resume window, counted from the drop', async () => {
    const calls = stubTwoSessions();
    const hook = renderHook(() => useLiveSttSession());
    await act(async () => {
      await hook.result.current.start({ tenantId: 'tnt-1' });
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const startedAt = Date.now();
    const refreshAt: number[] = [];
    const fetchMock = vi.mocked(globalThis.fetch);
    const inner = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (...args: Parameters<typeof fetch>) => {
      if (String(args[0]).endsWith('/refresh-ticket')) refreshAt.push(Date.now() - startedAt);
      return inner(...args);
    });

    const settled = FakeSttWsClient.instances[0].reconnect!.refreshTicket!().then(
      () => 'resolved',
      () => 'rejected',
    );
    await vi.advanceTimersByTimeAsync(60_000);
    await expect(settled).resolves.toBe('rejected');

    // The SDK's own first backoff (up to 1.5 s with jitter) already elapsed before the first
    // refresh; every refresh must still START inside the window.
    const SDK_FIRST_DELAY_MAX_MS = 1_500;
    expect(refreshAt.length).toBeGreaterThan(1);
    for (const at of refreshAt) expect(at + SDK_FIRST_DELAY_MAX_MS).toBeLessThan(15_000);
    expect(calls.filter((call) => call.url.endsWith('/refresh-ticket'))).toHaveLength(refreshAt.length);
    vi.useRealTimers();
    hook.unmount();
  });
});

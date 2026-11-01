/**
 * TASK-1100 review B — the gateway's clock marks across a capture pause, and clock-frame abuse.
 *
 *  - Fix 2: a client mark placed WHILE paused sits at the frozen audio offset. `resume-capture` drops
 *    every mark at or after the pause offset, so the gateway's resume mark (or the client's fresh
 *    post-resume clock) dates the post-resume audio, never the paused instant.
 *  - Fix 6: an accepted client clock frame rewrites the session's marks record, so frames are
 *    rate-limited per session: one is accepted when it is the first since the handshake or the last
 *    resume, or when CLOCK_FRAME_MIN_INTERVAL_MS has passed on the gateway clock OR on the audio
 *    clock since the last accepted one; others are ignored silently. An UNGROUPED session ignores
 *    clock frames altogether (its marks never feed a wall time).
 */
import { Logger } from '@nestjs/common';
import { Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SttWsGateway } from '../stt-ws.gateway';

/* eslint-disable @typescript-eslint/no-explicit-any */

const GROUP = '0193a000-0000-7000-8000-0000000000a0';
const T0 = 1_793_012_000_000;
const LABELS = { CLINICIAN: 'Dr', PATIENT: 'Pt', ATTENDANT: 'Nurse', OTHER: 'Other' };

const createMockSocket = () => ({ send: vi.fn(), close: vi.fn(), on: vi.fn(), readyState: 1, OPEN: 1 });
const buildReq = (sessionId: string) => ({ url: `/ws/stt/stream?sessionId=${sessionId}&ticket=valid-ticket` });
const framesOn = (client: ReturnType<typeof createMockSocket>) => client.send.mock.calls.map((call: unknown[]) => JSON.parse(String(call[0])));

/** `ms` of 16 kHz PCM16 mono. */
const pcm = (ms: number) => Buffer.alloc(Math.round((ms / 1000) * 32_000));

describe('TASK-1100 review B — SttWsGateway resume marks and clock-frame limits', () => {
  let gateway: SttWsGateway;
  let results: Map<string, Subject<unknown>>;
  let bridgeService: any;
  let sessionBinding: any;
  let streamTicketService: any;
  let tenantSettings: any;
  let metaBySession: Record<string, Record<string, unknown>>;
  let marksBySession: Record<string, unknown>;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    results = new Map();
    metaBySession = {};
    marksBySession = {};
    bridgeService = {
      connect: vi.fn(),
      writeAudioFrame: vi.fn().mockResolvedValue(undefined),
      writeControlCommand: vi.fn().mockResolvedValue(undefined),
      subscribeToResults: vi.fn((sessionId: string) => {
        const subject = new Subject<unknown>();
        results.set(sessionId, subject);
        return subject.asObservable();
      }),
      unsubscribeFromResults: vi.fn(),
    };
    sessionBinding = {
      bind: vi.fn().mockResolvedValue(undefined),
      bindSessionMeta: vi.fn().mockResolvedValue(undefined),
      bindMetadataMarks: vi.fn().mockResolvedValue(undefined),
      lookup: vi.fn().mockResolvedValue('tenant-abc'),
      lookupBinding: vi.fn().mockResolvedValue({ tenantId: 'tenant-abc', userId: 'user-123' }),
      lookupSessionMeta: vi.fn(async (sid: string) => metaBySession[sid] ?? { sampleRate: 16000 }),
      lookupMetadataMarks: vi.fn(async (sid: string) => marksBySession[sid] ?? { spans: [], audioSec: 0 }),
      clear: vi.fn().mockResolvedValue(undefined),
    };
    streamTicketService = { issueTicket: vi.fn(), consumeTicket: vi.fn() };
    tenantSettings = {
      resolve: vi.fn((key: string) => {
        if (key === 'consultation.speakerRoles.displayLabels') return { key, value: LABELS, source: 'tenant' };
        if (key === 'stt.clock.maxSkewMs') return { key, value: 120_000, source: 'default' };
        return { key, value: undefined, source: 'code-default' };
      }),
    };

    gateway = new SttWsGateway(
      { getSessionStatus: vi.fn(), removeSession: vi.fn().mockResolvedValue(undefined) } as any,
      bridgeService,
      streamTicketService,
      sessionBinding,
      { enqueue: vi.fn() } as any,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      tenantSettings,
    );

    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    vi.spyOn(Logger.prototype, 'debug').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const grouped = (sid: string, micId: string, speakerRole = 'CLINICIAN') => {
    metaBySession[sid] = { sampleRate: 16000, captureGroupId: GROUP, micId, speakerRole };
  };

  const connect = async (sessionId: string) => {
    streamTicketService.consumeTicket.mockResolvedValueOnce({
      userId: 'user-123',
      tenantId: 'tenant-abc',
      scope: `stt_session:${sessionId}`,
      exp: Date.now() + 30_000,
      impersonatedBy: null,
    });
    const client = createMockSocket();
    await gateway.handleConnection(client as any, buildReq(sessionId) as any);
    return client;
  };
  const sendJson = (client: ReturnType<typeof createMockSocket>, payload: unknown) =>
    gateway.handleMessage(client as any, JSON.stringify(payload), false);
  const sendPcm = (client: ReturnType<typeof createMockSocket>, buffer: Buffer) => gateway.handleMessage(client as any, buffer, true);
  /** Push one STT transcript for `sid` and return the frame the client received. */
  const transcript = (client: ReturnType<typeof createMockSocket>, sid: string, startTime: number, endTime: number) => {
    results.get(sid)!.next({ type: 'transcript', text: 'hello', startTime, endTime, isFinal: true, utteranceIndex: startTime });
    return framesOn(client)
      .filter((f) => f.type === 'transcript')
      .at(-1);
  };
  const subscribeOptions = (sid: string) => [...bridgeService.subscribeToResults.mock.calls].reverse().find((c: unknown[]) => c[0] === sid)![1];

  it('fix 2 — a client mark taken while paused does not date the post-resume audio', async () => {
    grouped('sess-pause', 'usb-left');
    const client = await connect('sess-pause');

    await sendJson(client, { type: 'clock', captureMs: T0 });
    await sendPcm(client, pcm(2_000));
    vi.setSystemTime(T0 + 2_000);
    await sendJson(client, { type: 'pause' });
    // The agent's periodic clock fires during the pause, at the frozen offset 2.0 s.
    vi.setSystemTime(T0 + 12_000);
    await sendJson(client, { type: 'clock', captureMs: T0 + 12_000 });
    vi.setSystemTime(T0 + 40_000);
    await sendJson(client, { type: 'resume-capture' });
    vi.setSystemTime(T0 + 40_020);
    await sendPcm(client, pcm(20)); // the first byte after the resume: captured ~T0+40 000

    const echo = subscribeOptions('sess-pause').sessionEcho;
    expect(echo.wallClock(0.5, 1)).toEqual({ wallStartMs: T0 + 500, wallEndMs: T0 + 1_000 });
    expect(echo.wallClock(2, 2.02)).toEqual({ wallStartMs: T0 + 40_000, wallEndMs: T0 + 40_020 });
    expect(sessionBinding.bindMetadataMarks).toHaveBeenLastCalledWith(
      'sess-pause',
      expect.objectContaining({
        clock: [
          { audioSec: 0, wallMs: T0, source: 'client' },
          { audioSec: 2, wallMs: T0 + 40_000, source: 'gateway' },
        ],
      }),
    );
  });

  it('fix 2 — a fresh client clock after the resume wins at that offset, even right after the previous one', async () => {
    grouped('sess-pause2', 'usb-left');
    const client = await connect('sess-pause2');

    await sendJson(client, { type: 'clock', captureMs: T0 });
    await sendPcm(client, pcm(1_000));
    await sendJson(client, { type: 'pause' });
    vi.setSystemTime(T0 + 1_500);
    await sendJson(client, { type: 'resume-capture' });
    await sendJson(client, { type: 'clock', captureMs: T0 + 1_480 });
    vi.setSystemTime(T0 + 1_520);
    await sendPcm(client, pcm(20));

    expect(subscribeOptions('sess-pause2').sessionEcho.wallClock(1, 1.02)).toEqual({ wallStartMs: T0 + 1_480, wallEndMs: T0 + 1_500 });
  });

  it('fix 6 — clock frames are rate-limited: a burst at one offset writes the marks record once', async () => {
    grouped('sess-burst', 'usb-left');
    const client = await connect('sess-burst');

    await sendJson(client, { type: 'clock', captureMs: T0 });
    for (let i = 1; i <= 50; i++) await sendJson(client, { type: 'clock', captureMs: T0 + i });
    expect(sessionBinding.bindMetadataMarks).toHaveBeenCalledTimes(1);
    expect(framesOn(client).filter((f) => f.type === 'error')).toHaveLength(0);

    // A clock per 20 ms audio frame is held to one per CLOCK_FRAME_MIN_INTERVAL_MS of audio.
    for (let ms = 20; ms <= 4_000; ms += 20) {
      await sendPcm(client, pcm(20));
      await sendJson(client, { type: 'clock', captureMs: T0 + ms });
    }
    expect(sessionBinding.bindMetadataMarks.mock.calls.length).toBeLessThanOrEqual(3);
    // Once the gateway clock moved on by the interval, the next frame is accepted again.
    vi.setSystemTime(T0 + 10_000);
    const before = sessionBinding.bindMetadataMarks.mock.calls.length;
    await sendJson(client, { type: 'clock', captureMs: T0 + 9_990 });
    expect(sessionBinding.bindMetadataMarks.mock.calls.length).toBe(before + 1);
  });

  it('fix 6 — an ungrouped session ignores clock frames: no marks write, no error', async () => {
    const client = await connect('sess-solo-clock');
    await sendJson(client, { type: 'clock', captureMs: T0 });
    await sendJson(client, { type: 'clock', captureMs: 'garbage' });
    await sendPcm(client, pcm(1_000));
    await sendJson(client, { type: 'clock', captureMs: T0 + 1_000 });
    expect(sessionBinding.bindMetadataMarks).not.toHaveBeenCalled();
    expect(framesOn(client).filter((f) => f.type === 'error')).toHaveLength(0);
    expect(bridgeService.writeAudioFrame).toHaveBeenCalledTimes(1);
  });

  it('fix 3 — an UNGROUPED session that declared a role writes it on its marks record once, at the handshake', async () => {
    metaBySession['sess-role'] = { sampleRate: 16000, speakerRole: 'PATIENT' };
    const client = await connect('sess-role');
    expect(sessionBinding.bindMetadataMarks).toHaveBeenCalledTimes(1);
    expect(sessionBinding.bindMetadataMarks).toHaveBeenLastCalledWith('sess-role', { spans: [], audioSec: 0, speakerRole: 'PATIENT' });
    // A later metadata change keeps carrying it.
    await sendPcm(client, pcm(500));
    await sendJson(client, { type: 'metadata', metadata: { mic_id: 'm1' } });
    expect(sessionBinding.bindMetadataMarks).toHaveBeenLastCalledWith('sess-role', expect.objectContaining({ speakerRole: 'PATIENT' }));
  });

  it('fix 3 — a reconnect whose marks already carry the role writes nothing; a grouped session never writes it top-level', async () => {
    metaBySession['sess-role2'] = { sampleRate: 16000, speakerRole: 'CLINICIAN' };
    marksBySession['sess-role2'] = { spans: [], audioSec: 3, speakerRole: 'CLINICIAN' };
    await connect('sess-role2');
    expect(sessionBinding.bindMetadataMarks).not.toHaveBeenCalled();

    grouped('sess-g', 'usb-left', 'CLINICIAN');
    const client = await connect('sess-g');
    await sendPcm(client, pcm(20));
    expect(sessionBinding.bindMetadataMarks).toHaveBeenCalledTimes(1);
    expect(sessionBinding.bindMetadataMarks.mock.calls[0][1]).not.toHaveProperty('speakerRole');
  });
});

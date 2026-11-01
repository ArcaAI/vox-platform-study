/**
 * TASK-1100 AC-6 / OD-6 / US-22-AC2 — the gateway's clock marks and the grouped transcript wire.
 *
 *  - `{type:'clock', captureMs}` places a CLIENT mark at the session's current audio offset (bytes
 *    forwarded), bounded by `stt.clock.maxSkewMs`; a malformed or skewed frame is ignored with the
 *    non-fatal `CLOCK_INVALID` and the session keeps streaming.
 *  - A grouped session gets GATEWAY fallback marks (receipt time) at its first forwarded byte and at
 *    the first byte after each `resume-capture`.
 *  - A grouped transcript carries `captureGroupId`, `micId`, `wallStartMs`, `wallEndMs`; an
 *    ungrouped one carries none of them, and its marks record is never written for a clock.
 *  - ≤ 50 ms alignment between two mics on one agent clock, whatever each socket's network jitter:
 *    the clock frame travels IN BAND, so the offset it lands at is exact, and the wall time is the
 *    agent's, not the gateway's receipt time.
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

describe('TASK-1100 — SttWsGateway clock marks and the grouped transcript', () => {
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
      markAudioForwarded: vi.fn().mockResolvedValue(undefined),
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

  it('a clock frame is recorded at the current byte offset and stamps the wall window on the grouped transcript', async () => {
    grouped('sess-doc', 'usb-left');
    const client = await connect('sess-doc');

    await sendJson(client, { type: 'clock', captureMs: T0 - 500 });
    await sendPcm(client, pcm(2_000));
    // A periodic mark 2 s in: placed at offset 2.0 s, wherever its wall time says.
    await sendJson(client, { type: 'clock', captureMs: T0 + 1_520 });
    await sendPcm(client, pcm(2_000));

    expect(transcript(client, 'sess-doc', 0.5, 1.25)).toMatchObject({
      captureGroupId: GROUP,
      micId: 'usb-left',
      wallStartMs: T0 - 500 + 500,
      wallEndMs: T0 - 500 + 1_250,
    });
    expect(transcript(client, 'sess-doc', 3, 3.5)).toMatchObject({ wallStartMs: T0 + 1_520 + 1_000, wallEndMs: T0 + 1_520 + 1_500 });
    // The same accessor rides on the session echo, per the contract.
    expect(subscribeOptions('sess-doc').sessionEcho.wallClock(0.5, 1.25)).toEqual({ wallStartMs: T0, wallEndMs: T0 + 750 });

    // Persisted with the capture identity, so the transcript record can stamp ingested segments.
    expect(sessionBinding.bindMetadataMarks).toHaveBeenLastCalledWith('sess-doc', {
      spans: [],
      audioSec: 2,
      clock: [
        { audioSec: 0, wallMs: T0 - 500, source: 'client' },
        { audioSec: 2, wallMs: T0 + 1_520, source: 'client' },
      ],
      capture: { captureGroupId: GROUP, micId: 'usb-left', speakerRole: 'CLINICIAN' },
    });
  });

  it('CLOCK_INVALID is non-fatal: a skewed or malformed frame is ignored and audio keeps flowing', async () => {
    grouped('sess-skew', 'usb-left');
    const client = await connect('sess-skew');

    await sendJson(client, { type: 'clock', captureMs: T0 + 120_001 });
    await sendJson(client, { type: 'clock', captureMs: 'yesterday' });
    await sendJson(client, { type: 'clock' });
    await sendPcm(client, pcm(1_000));

    const errors = framesOn(client).filter((f) => f.type === 'error');
    expect(errors.map((e) => e.code)).toEqual(['CLOCK_INVALID', 'CLOCK_INVALID', 'CLOCK_INVALID']);
    expect(client.close).not.toHaveBeenCalled();
    expect(bridgeService.writeAudioFrame).toHaveBeenCalledTimes(1);
    // No client mark was placed: the wall time is the gateway's fallback (receipt of the first byte).
    expect(transcript(client, 'sess-skew', 0, 0.5)).toMatchObject({ wallStartMs: T0 - 1_000, wallEndMs: T0 - 500 });
  });

  it('stt.clock.maxSkewMs is the governed bound', async () => {
    tenantSettings.resolve.mockImplementation((key: string) =>
      key === 'stt.clock.maxSkewMs' ? { key, value: 5_000, source: 'system' } : { key, value: undefined, source: 'code-default' },
    );
    grouped('sess-tight', 'usb-left');
    const client = await connect('sess-tight');

    await sendJson(client, { type: 'clock', captureMs: T0 - 6_000 });
    await sendJson(client, { type: 'clock', captureMs: T0 - 4_000 });

    expect(framesOn(client).filter((f) => f.type === 'error')).toHaveLength(1);
    expect(subscribeOptions('sess-tight').sessionEcho.wallClock(0, 1)).toEqual({ wallStartMs: T0 - 4_000, wallEndMs: T0 - 3_000 });
  });

  it('gateway fallback marks: the first forwarded byte, and the first byte after each resume-capture', async () => {
    grouped('sess-fallback', 'usb-right', 'PATIENT');
    const client = await connect('sess-fallback');

    vi.setSystemTime(T0 + 100);
    await sendPcm(client, pcm(40)); // received at T0+100, so its first sample was captured ~T0+60
    await sendPcm(client, pcm(1_960));
    await sendJson(client, { type: 'pause' });
    vi.setSystemTime(T0 + 30_000);
    await sendJson(client, { type: 'resume-capture' });
    vi.setSystemTime(T0 + 30_250);
    await sendPcm(client, pcm(20)); // the first byte after the resume

    const echo = subscribeOptions('sess-fallback').sessionEcho;
    expect(echo.wallClock(1, 1.5)).toEqual({ wallStartMs: T0 + 60 + 1_000, wallEndMs: T0 + 60 + 1_500 });
    // The pause is in the wall clock, not in the audio clock: offset 2.0 s is T0+30 230.
    expect(echo.wallClock(2, 2.02)).toEqual({ wallStartMs: T0 + 30_230, wallEndMs: T0 + 30_250 });
  });

  it('an ungrouped session: no capture fields on the wire and no clock write for its audio', async () => {
    const client = await connect('sess-solo');
    await sendPcm(client, pcm(1_000));
    const frame = transcript(client, 'sess-solo', 0, 0.5);
    for (const key of ['captureGroupId', 'micId', 'wallStartMs', 'wallEndMs', 'speakerRole']) expect(frame).not.toHaveProperty(key);
    expect(sessionBinding.bindMetadataMarks).not.toHaveBeenCalled();
    expect(subscribeOptions('sess-solo').sessionEcho).not.toHaveProperty('wallClock');
  });

  it('passes the tenant role labels and the declared role to the captions reader (L2 follow-up)', async () => {
    grouped('sess-labels', 'usb-left', 'ATTENDANT');
    await connect('sess-labels');
    const options = subscribeOptions('sess-labels');
    expect(options.speakerRoleDisplayLabels).toEqual(LABELS);
    expect(options.sessionEcho).toMatchObject({ speakerRole: 'ATTENDANT', captureGroupId: GROUP, micId: 'usb-left' });
    expect(tenantSettings.resolve).toHaveBeenCalledWith('consultation.speakerRoles.displayLabels', 'tenant-abc');
  });

  it('a cross-instance reconnect rebuilds the clock marks with the spans; no second first-byte mark', async () => {
    grouped('sess-moved', 'usb-left');
    marksBySession['sess-moved'] = { spans: [], audioSec: 5, clock: [{ audioSec: 0, wallMs: T0 - 5_000, source: 'client' }] };
    const client = await connect('sess-moved');
    await sendPcm(client, pcm(500));

    expect(transcript(client, 'sess-moved', 5, 5.25)).toMatchObject({ wallStartMs: T0, wallEndMs: T0 + 250 });
    expect(sessionBinding.bindMetadataMarks).not.toHaveBeenCalled();
  });

  it('US-22-AC2 — two mics on one agent clock align within 50 ms whatever each socket’s jitter', async () => {
    grouped('mic-doc', 'usb-left', 'CLINICIAN');
    grouped('mic-pat', 'usb-right', 'PATIENT');
    const doc = await connect('mic-doc');
    const pat = await connect('mic-pat');

    // The agent started capturing the patient mic 25 ms after the doctor mic. Each socket delivers
    // its frames IN ORDER (RFC 6455) but with its own, varying network delay.
    let seed = 11;
    const rand = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    const stream = async (client: ReturnType<typeof createMockSocket>, captureStartMs: number, baseDelayMs: number, seconds: number) => {
      let arrival = 0;
      const deliver = async (capturedAtMs: number, send: () => Promise<void>) => {
        // Monotone arrival: never earlier than the previous frame (in-band order is preserved).
        arrival = Math.max(arrival, capturedAtMs + baseDelayMs + Math.floor(rand() * 220));
        vi.setSystemTime(arrival);
        await send();
      };
      await deliver(captureStartMs, () => sendJson(client, { type: 'clock', captureMs: captureStartMs }));
      for (let ms = 0; ms < seconds * 1000; ms += 20) {
        // The periodic mark every 10 s rides between frames, exactly where the agent sent it.
        if (ms > 0 && ms % 10_000 === 0)
          await deliver(captureStartMs + ms, () => sendJson(client, { type: 'clock', captureMs: captureStartMs + ms }));
        await deliver(captureStartMs + ms + 20, () => sendPcm(client, pcm(20)));
      }
    };
    await stream(doc, T0, 15, 25);
    await stream(pat, T0 + 25, 180, 25);

    // One sentence both mics heard, starting at agent time T0 + 21 340 and lasting 1.8 s.
    const spokenAt = T0 + 21_340;
    const docFrame = transcript(doc, 'mic-doc', (spokenAt - T0) / 1000, (spokenAt - T0 + 1_800) / 1000);
    const patFrame = transcript(pat, 'mic-pat', (spokenAt - T0 - 25) / 1000, (spokenAt - T0 - 25 + 1_800) / 1000);

    expect(Math.abs(docFrame.wallStartMs - patFrame.wallStartMs)).toBeLessThanOrEqual(50);
    expect(Math.abs(docFrame.wallEndMs - patFrame.wallEndMs)).toBeLessThanOrEqual(50);
    expect(Math.abs(docFrame.wallStartMs - spokenAt)).toBeLessThanOrEqual(50);
    expect(docFrame.micId).toBe('usb-left');
    expect(patFrame.micId).toBe('usb-right');
  });

  // TASK-1100 follow-up — the "forwarded audio" marker a stop reads to settle a member that never
  // streamed: written once, at the first audio frame, for grouped and ungrouped sessions alike.
  it('marks a session that forwarded audio once, at its first frame; a clock frame alone is not audio', async () => {
    grouped('sess-mark', 'usb-left');
    const grouped1 = await connect('sess-mark');
    await sendJson(grouped1, { type: 'clock', captureMs: T0 });
    expect(sessionBinding.markAudioForwarded).not.toHaveBeenCalled();
    await sendPcm(grouped1, pcm(200));
    await sendPcm(grouped1, pcm(200));
    expect(sessionBinding.markAudioForwarded).toHaveBeenCalledTimes(1);
    expect(sessionBinding.markAudioForwarded).toHaveBeenCalledWith('sess-mark');

    const plain = await connect('sess-plain');
    await sendPcm(plain, pcm(200));
    expect(sessionBinding.markAudioForwarded).toHaveBeenLastCalledWith('sess-plain');

    await connect('sess-silent');
    expect(sessionBinding.markAudioForwarded).not.toHaveBeenCalledWith('sess-silent');
  });

  it('a failed marker write never disturbs the audio path', async () => {
    sessionBinding.markAudioForwarded.mockRejectedValue(new Error('redis down'));
    const client = await connect('sess-blip');
    await sendPcm(client, pcm(200));
    await Promise.resolve();
    expect(bridgeService.writeAudioFrame).toHaveBeenCalled();
    expect(framesOn(client).filter((f) => f.type === 'error')).toEqual([]);
  });
});

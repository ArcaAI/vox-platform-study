/**
 * TASK-1100 lane L7b (AC-10, US-17-AC4, US-22-AC3) — the live note subscribes to every member
 * session of a capture group.
 *
 * One STT subscription (a "tap") per member, each with its own epoch. A member's finals are tagged
 * with its `micId` / `speakerRole`, ordered by wall clock across the group before they reach the
 * transcript buffer, and a final two mics both heard is kept once, under the louder mic (the
 * `consultation.transcript.crossMicDedup` policy the transcript record also applies). A member that
 * drops leaves the others feeding; a sibling joining never resets the note. An ungrouped session is
 * untouched: the TASK-1003 / TASK-1092 suites pin it, and the last block below re-states the wire.
 */
import { Subject } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { LiveDocumentationService, type LiveTranscriptSegment } from '../live-documentation.service';
import { STT_SESSION_SUPERSEDED_EVENT } from '../../consultation/stt-session-superseded.event';
import { mergeMicTimeline } from '../../transcript-record/mic-timeline';
import type { ClockMark } from '@arcaai/types';
import { wallWindowOf } from '../../../stt/streaming/stream-metadata-timeline';

const TENANT = 'tenant-1100';
const CID = 'consultation-1100';
const GROUP = '01930000-0000-7000-8000-0000000000a0';
const EPOCH = Date.UTC(2026, 10, 1, 9, 0, 0);

type Frame = Record<string, unknown>;
type Echo = {
  captureGroupId?: string;
  micId?: string;
  wallClock?: (startTime: number, endTime: number) => { wallStartMs: number; wallEndMs: number } | undefined;
};

/**
 * What `StreamingAudioBridgeService.projectAndEmitResult` does with a subscription's session echo, read
 * per frame: identity and the wall window only on a GROUPED echo (group + mic), the window from the
 * echo's `wallClock`. A frame the test already stamped keeps its own bounds when the echo has no mark.
 */
function stampLikeTheBridge(f: Frame, echo?: Echo): Frame {
  const groupId = echo?.captureGroupId;
  const micId = echo?.micId;
  if (groupId === undefined || micId === undefined) return f;
  const wall = echo?.wallClock?.(f.startTime as number, f.endTime as number);
  return { ...f, captureGroupId: groupId, micId, ...(wall ? { wallStartMs: wall.wallStartMs, wallEndMs: wall.wallEndMs } : {}) };
}

function buildService(settings?: Record<string, unknown>, cacheValues: Record<string, unknown> = {}) {
  const streams = new Map<string, Subject<Frame>>();
  const unsubscribed: string[] = [];
  const audioBridge = {
    subscribeToResults: vi.fn((sessionId: string, options?: { sessionEcho?: Echo }) => {
      const subject = new Subject<Frame>();
      streams.set(sessionId, subject);
      return {
        subscribe: (observer: { next: (f: Frame) => void; error: (e: unknown) => void; complete?: () => void }) => {
          const inner = subject.subscribe({ ...observer, next: (f: Frame) => observer.next(stampLikeTheBridge(f, options?.sessionEcho)) });
          return {
            unsubscribe: () => {
              unsubscribed.push(sessionId);
              inner.unsubscribe();
            },
          };
        },
      };
    }),
    unsubscribeFromResults: vi.fn(),
  };
  const emitter = { emit: vi.fn() };
  const args: unknown[] = new Array(34).fill(undefined);
  args[0] = { axiosRef: { post: vi.fn() }, post: vi.fn() };
  args[1] = { get: vi.fn(() => undefined) };
  args[2] = {
    get: vi.fn(async (key: string) => (key in cacheValues ? JSON.stringify(cacheValues[key]) : null)),
    exists: vi.fn(async () => false),
    set: vi.fn().mockResolvedValue(undefined),
    setex: vi.fn().mockResolvedValue(undefined),
    publish: vi.fn().mockResolvedValue(undefined),
    del: vi.fn().mockResolvedValue(undefined),
    eval: vi.fn().mockResolvedValue(1),
    sadd: vi.fn().mockResolvedValue(1),
    srem: vi.fn().mockResolvedValue(1),
    smembers: vi.fn().mockResolvedValue([]),
    expire: vi.fn().mockResolvedValue(true),
  };
  args[3] = { subscribeToChannel: vi.fn(), unsubscribeFromChannel: vi.fn() };
  args[4] = audioBridge;
  args[31] = emitter;
  const service = new (LiveDocumentationService as unknown as new (...a: unknown[]) => LiveDocumentationService)(...args);
  if (settings) {
    (service as unknown as { effectiveSettings: unknown }).effectiveSettings = {
      resolveEffective: vi.fn(async (key: string) => ({ value: settings[key] })),
    };
  }
  const ingested: LiveTranscriptSegment[] = [];
  vi.spyOn(service, 'ingestSegment').mockImplementation((_cid, segment) => {
    ingested.push(segment);
  });
  return { service, streams, unsubscribed, audioBridge, emitter, ingested };
}

type SessionShape = {
  consultationId: string;
  tenantId: string;
  sessionId?: string;
  sttSubscription?: { unsubscribe: () => void };
  transcriptParts: string[];
  transcriptSegments: LiveTranscriptSegment[];
  generation: number;
  stopping?: boolean;
};

function sessions(service: LiveDocumentationService): Map<string, SessionShape> {
  return (service as unknown as { sessions: Map<string, SessionShape> }).sessions;
}

function seedSession(service: LiveDocumentationService, overrides: Partial<SessionShape> = {}): SessionShape {
  const session: SessionShape = {
    consultationId: CID,
    tenantId: TENANT,
    transcriptParts: ['earlier words'],
    transcriptSegments: [{ text: 'earlier words', isFinal: true }],
    generation: 7,
    ...overrides,
  };
  sessions(service).set(CID, session as never);
  return session;
}

const DOC = { sessionId: 's-doc', micId: 'usb-left', speakerRole: 'CLINICIAN' as const };
const PAT = { sessionId: 's-pat', micId: 'usb-right', speakerRole: 'PATIENT' as const };

const startGroup = (service: LiveDocumentationService, members: Array<{ sessionId: string; micId?: string; speakerRole?: string }>) =>
  service.start({ consultationId: CID, tenantId: TENANT, userId: 'doctor-1', captureGroup: { captureGroupId: GROUP, members } } as never);

/** A transcript frame with the contract's wall-clock bounds (`CaptureTranscriptFields`). */
const frame = (text: string, startSec: number, endSec: number, extra: Frame = {}): Frame => ({
  type: 'transcript',
  isFinal: true,
  text,
  startTime: startSec,
  endTime: endSec,
  wallStartMs: EPOCH + startSec * 1000,
  wallEndMs: EPOCH + endSec * 1000,
  ...extra,
});
const partial = (text: string, startSec: number, endSec: number): Frame => frame(text, startSec, endSec, { isFinal: false });

const speakerUtterances = (service: LiveDocumentationService, segments: LiveTranscriptSegment[]) =>
  (service as unknown as { speakerUtterances(s: unknown): { utterances?: unknown } }).speakerUtterances({
    transcriptParts: segments.map((s) => s.text),
    transcriptSegments: segments,
  });

afterEach(() => {
  vi.useRealTimers();
});

describe('TASK-1100 L7b — one STT tap per member, each with its own epoch', () => {
  it('a fresh start with a capture group subscribes to every member', () => {
    const { service, audioBridge } = buildService();
    startGroup(service, [DOC, PAT]);
    expect(audioBridge.subscribeToResults.mock.calls.map(([id]) => id)).toEqual(['s-doc', 's-pat']);
    expect(sessions(service).get(CID)?.sessionId).toBe('s-doc');
  });

  it('two mics with interleaved turns reach the note in wall-clock order, each tagged Doctor / Patient', () => {
    const { service, streams, ingested } = buildService();
    seedSession(service);
    startGroup(service, [DOC, PAT]);
    const doc = streams.get('s-doc')!;
    const pat = streams.get('s-pat')!;

    // The doctor's long question is still open (a partial) when the patient's short answer finalizes.
    doc.next(partial('Do you have', 0, 1));
    pat.next(partial('No', 3.5, 4));
    pat.next(frame('No chest pain at all', 3.5, 5, { utteranceIndex: 0 }));
    expect(ingested).toEqual([]); // held: an earlier doctor utterance is still open
    doc.next(frame('Do you have any chest pain', 0, 3, { utteranceIndex: 0 }));
    doc.next(frame('Good, then we will check your blood pressure', 5.5, 8, { utteranceIndex: 1 }));

    expect(ingested.map((s) => [s.text, s.speaker, s.speakerRole, s.micId, s.sttSessionId])).toEqual([
      ['Do you have any chest pain', 'Doctor', 'CLINICIAN', 'usb-left', 's-doc'],
      ['No chest pain at all', 'Patient', 'PATIENT', 'usb-right', 's-pat'],
      ['Good, then we will check your blood pressure', 'Doctor', 'CLINICIAN', 'usb-left', 's-doc'],
    ]);
    expect(ingested.every((s) => s.captureGroupId === GROUP)).toBe(true);
    expect(ingested[1]).toMatchObject({ wallStartMs: EPOCH + 3500, wallEndMs: EPOCH + 5000 });
    // US-17-AC4 — every turn the contract judges carries its role.
    expect(speakerUtterances(service, ingested)).toEqual({
      utterances: [
        { text: 'Do you have any chest pain', speaker: 'Doctor', role: 'CLINICIAN' },
        { text: 'No chest pain at all', speaker: 'Patient', role: 'PATIENT' },
        { text: 'Good, then we will check your blood pressure', speaker: 'Doctor', role: 'CLINICIAN' },
      ],
    });
  });

  it('without contract wall fields, each tap orders by its OWN epoch (attach time + segment offset)', () => {
    vi.useFakeTimers();
    vi.setSystemTime(EPOCH);
    const { service, streams, ingested } = buildService();
    seedSession(service);
    startGroup(service, [DOC]);
    vi.setSystemTime(EPOCH + 2000); // the patient's mic joins two seconds later
    startGroup(service, [DOC, PAT]);
    const strip = (f: Frame) => ({ ...f, wallStartMs: undefined, wallEndMs: undefined });

    streams.get('s-doc')!.next(strip(partial('So', 3, 3.5)));
    // Patient offset 0.5 s on a tap whose epoch is +2 s → wall 2.5 s: before the doctor's 3 s.
    streams.get('s-pat')!.next(strip(frame('I feel dizzy', 0.5, 1.5)));
    streams.get('s-doc')!.next(strip(frame('So how long', 3, 4)));

    expect(ingested.map((s) => [s.text, s.wallStartMs])).toEqual([
      ['I feel dizzy', EPOCH + 2500],
      ['So how long', EPOCH + 3000],
    ]);
  });

  it('a final held behind another mic’s open utterance is released after one idle interval at most', () => {
    vi.useFakeTimers();
    vi.setSystemTime(EPOCH);
    const { service, streams, ingested } = buildService();
    seedSession(service);
    startGroup(service, [DOC, PAT]);
    streams.get('s-pat')!.next(partial('mm', 0, 1)); // a partial that never finalizes
    streams.get('s-doc')!.next(frame('How are you today', 0.5, 2));
    expect(ingested).toEqual([]);
    const idleMs = (service as unknown as { lastAgenticContext: { idleMs: number } }).lastAgenticContext.idleMs;
    vi.advanceTimersByTime(idleMs);
    expect(ingested.map((s) => s.text)).toEqual(['How are you today']);
  });
});

describe('TASK-1100 L7b — a member dropping never stops the others', () => {
  it('one mic disconnects (stream error) → the other keeps feeding, and nothing it held waits on the dead mic', () => {
    const { service, streams, ingested, unsubscribed } = buildService();
    seedSession(service);
    startGroup(service, [DOC, PAT]);
    streams.get('s-pat')!.next(partial('I was', 0, 1));
    streams.get('s-doc')!.next(frame('Tell me more', 0.5, 2));
    expect(ingested).toEqual([]);

    streams.get('s-pat')!.error(new Error('socket closed'));
    expect(ingested.map((s) => s.text)).toEqual(['Tell me more']);
    streams.get('s-doc')!.next(frame('Any fever', 3, 4));
    expect(ingested.map((s) => s.text)).toEqual(['Tell me more', 'Any fever']);
    expect(unsubscribed).not.toContain('s-doc');
  });

  it('a completed member stream is detached the same way', () => {
    const { service, streams, ingested } = buildService();
    seedSession(service);
    startGroup(service, [DOC, PAT]);
    streams.get('s-pat')!.complete();
    streams.get('s-doc')!.next(frame('Any fever', 3, 4));
    expect(ingested.map((s) => s.text)).toEqual(['Any fever']);
  });

  it('detachCaptureMember drops one member; the rest of the group and the note stay', () => {
    const { service, streams, ingested, unsubscribed, emitter } = buildService();
    const session = seedSession(service);
    startGroup(service, [DOC, PAT]);
    expect(service.detachCaptureMember(CID, 's-pat')).toBe(true);
    expect(unsubscribed).toEqual(['s-pat']);
    expect(service.detachCaptureMember(CID, 's-pat')).toBe(false);
    streams.get('s-doc')!.next(frame('Any fever', 3, 4));
    expect(ingested.map((s) => s.text)).toEqual(['Any fever']);
    expect(session.transcriptParts).toEqual(['earlier words']);
    expect(emitter.emit).not.toHaveBeenCalled();
  });
});

describe('TASK-1100 L7b — cross-mic duplicates (AC-8 policy) render once, under the louder mic', () => {
  it('the same words on both mics → one turn, the louder (doctor’s near mic)', () => {
    const { service, streams, ingested } = buildService();
    seedSession(service);
    startGroup(service, [DOC, PAT]);
    streams.get('s-doc')!.next(frame('Do you have any chest pain?', 1, 3, { levelDbfs: -18 }));
    streams.get('s-pat')!.next(frame('do you have any chest pain', 1.1, 3, { levelDbfs: -36 }));
    expect(ingested.map((s) => [s.text, s.micId])).toEqual([['Do you have any chest pain?', 'usb-left']]);
  });

  it('when the quieter copy arrives first and is held, the louder copy replaces it', () => {
    const { service, streams, ingested } = buildService();
    seedSession(service);
    startGroup(service, [DOC, PAT]);
    streams.get('s-doc')!.next(partial('Do you', 1, 2));
    streams.get('s-pat')!.next(frame('do you have any chest pain', 1.1, 3, { levelDbfs: -36 }));
    expect(ingested).toEqual([]);
    streams.get('s-doc')!.next(frame('Do you have any chest pain?', 1, 3, { levelDbfs: -18 }));
    expect(ingested.map((s) => [s.text, s.micId, s.speaker])).toEqual([['Do you have any chest pain?', 'usb-left', 'Doctor']]);
  });

  it('different words over the same time (cross-talk) are both kept', () => {
    const { service, streams, ingested } = buildService();
    seedSession(service);
    startGroup(service, [DOC, PAT]);
    streams.get('s-doc')!.next(frame('Take a deep breath', 1, 3, { levelDbfs: -18 }));
    streams.get('s-pat')!.next(frame('It hurts here', 1.2, 2.8, { levelDbfs: -20 }));
    expect(ingested.map((s) => s.text)).toEqual(['Take a deep breath', 'It hurts here']);
  });

  it('the tenant policy can switch de-duplication off', async () => {
    const { service, streams, ingested } = buildService({
      'consultation.transcript.crossMicDedup': { enabled: false, overlapRatio: 0.6, similarity: 0.8 },
    });
    seedSession(service);
    startGroup(service, [DOC, PAT]);
    await vi.waitFor(() =>
      expect(
        (service as unknown as { effectiveSettings: { resolveEffective: ReturnType<typeof vi.fn> } }).effectiveSettings.resolveEffective,
      ).toHaveBeenCalledWith('consultation.transcript.crossMicDedup', { tenantId: TENANT }),
    );
    await new Promise((r) => setTimeout(r, 0));
    streams.get('s-doc')!.next(frame('Do you have any chest pain?', 1, 3, { levelDbfs: -18 }));
    streams.get('s-pat')!.next(frame('do you have any chest pain', 1.1, 3, { levelDbfs: -36 }));
    expect(ingested).toHaveLength(2);
  });
});

describe('TASK-1100 L7b — supersede and detach are group-aware (AC-3)', () => {
  it('binding a group to a session that streamed an ungrouped STT session supersedes it once; siblings never', () => {
    const { service, emitter, unsubscribed } = buildService();
    const legacy = { unsubscribe: vi.fn() };
    seedSession(service, { sessionId: 'stt-old', sttSubscription: legacy });
    startGroup(service, [DOC, PAT]);
    expect(legacy.unsubscribe).toHaveBeenCalledTimes(1);
    expect(emitter.emit).toHaveBeenCalledTimes(1);
    expect(emitter.emit).toHaveBeenCalledWith(STT_SESSION_SUPERSEDED_EVENT, {
      tenantId: TENANT,
      consultationId: CID,
      supersededSessionId: 'stt-old',
      supersedingSessionId: 's-doc',
    });
    expect(unsubscribed).toEqual([]);
  });

  it('a single stream that becomes a named member is not superseded and keeps its epoch', () => {
    vi.useFakeTimers();
    vi.setSystemTime(EPOCH);
    const { service, streams, emitter, ingested } = buildService();
    seedSession(service);
    service.start({ consultationId: CID, tenantId: TENANT, sessionId: 's-doc' });
    vi.setSystemTime(EPOCH + 5000);
    startGroup(service, [DOC, PAT]);
    expect(emitter.emit).not.toHaveBeenCalled();
    streams.get('s-doc')!.next({ type: 'transcript', isFinal: true, text: 'Welcome back', startTime: 1, endTime: 2 });
    expect(ingested.at(-1)).toMatchObject({ text: 'Welcome back', wallStartMs: EPOCH + 1000, micId: 'usb-left', speakerRole: 'CLINICIAN' });
  });

  it('a sibling joining keeps the note (no reset, no announcement, no re-subscribe of the others)', () => {
    const { service, emitter, audioBridge } = buildService();
    const session = seedSession(service);
    startGroup(service, [DOC, PAT]);
    startGroup(service, [DOC, PAT, { sessionId: 's-att', micId: 'usb-mid', speakerRole: 'ATTENDANT' }]);
    expect(audioBridge.subscribeToResults.mock.calls.map(([id]) => id)).toEqual(['s-doc', 's-pat', 's-att']);
    expect(emitter.emit).not.toHaveBeenCalled();
    expect(session.generation).toBe(7);
    expect(session.transcriptParts).toEqual(['earlier words']);
  });

  it('a newer session on the SAME mic supersedes the older one; an unnamed sibling on another mic stays', () => {
    const { service, emitter, unsubscribed, audioBridge } = buildService();
    seedSession(service);
    startGroup(service, [DOC, PAT]);
    startGroup(service, [{ sessionId: 's-pat-2', micId: 'usb-right', speakerRole: 'PATIENT' }]);
    expect(unsubscribed).toEqual(['s-pat']);
    expect(emitter.emit).toHaveBeenCalledTimes(1);
    expect(emitter.emit).toHaveBeenCalledWith(
      STT_SESSION_SUPERSEDED_EVENT,
      expect.objectContaining({ supersededSessionId: 's-pat', supersedingSessionId: 's-pat-2' }),
    );
    expect(audioBridge.subscribeToResults.mock.calls.map(([id]) => id)).toEqual(['s-doc', 's-pat', 's-pat-2']);
  });

  it('a different group supersedes every member of the old one', () => {
    const { service, emitter, unsubscribed } = buildService();
    seedSession(service);
    startGroup(service, [DOC, PAT]);
    service.start({
      consultationId: CID,
      tenantId: TENANT,
      captureGroup: { captureGroupId: '01930000-0000-7000-8000-0000000000b0', members: [{ sessionId: 's-new', micId: 'usb-left' }] },
    } as never);
    expect(unsubscribed.sort()).toEqual(['s-doc', 's-pat']);
    expect(emitter.emit.mock.calls.map(([, p]) => p.supersededSessionId).sort()).toEqual(['s-doc', 's-pat']);
  });

  it('an ungrouped start over a group supersedes every member and returns to the single-stream path', () => {
    const { service, emitter, unsubscribed, audioBridge } = buildService();
    seedSession(service);
    startGroup(service, [DOC, PAT]);
    service.start({ consultationId: CID, tenantId: TENANT, sessionId: 'stt-solo' });
    expect(unsubscribed.sort()).toEqual(['s-doc', 's-pat']);
    expect(emitter.emit.mock.calls.map(([, p]) => [p.supersededSessionId, p.supersedingSessionId]).sort()).toEqual([
      ['s-doc', 'stt-solo'],
      ['s-pat', 'stt-solo'],
    ]);
    expect(audioBridge.subscribeToResults).toHaveBeenLastCalledWith('stt-solo');
    expect(sessions(service).get(CID)?.sessionId).toBe('stt-solo');
  });

  it('stop releases what the group still held into the transcript, then every tap is unsubscribed', async () => {
    const { service, streams, ingested, unsubscribed } = buildService();
    seedSession(service, { transcriptParts: [], transcriptSegments: [] });
    startGroup(service, [DOC, PAT]);
    streams.get('s-pat')!.next(partial('and', 0, 1));
    streams.get('s-doc')!.next(frame('Last question', 0.5, 2));
    expect(ingested).toEqual([]);
    await service.stop(CID).catch(() => undefined);
    expect(ingested.map((s) => s.text)).toEqual(['Last question']);
    expect(unsubscribed.sort()).toEqual(['s-doc', 's-pat']);
  });
});

describe('TASK-1100 L7b — an ungrouped session behaves exactly as today', () => {
  it('one subscription with the one-argument call, finals ingested at once, no capture fields', () => {
    const { service, streams, ingested, audioBridge } = buildService();
    seedSession(service);
    service.start({ consultationId: CID, tenantId: TENANT, sessionId: 'stt-1' });
    expect(audioBridge.subscribeToResults).toHaveBeenCalledTimes(1);
    expect(audioBridge.subscribeToResults.mock.calls[0]).toEqual(['stt-1']);
    streams.get('stt-1')!.next(partial('Hel', 0, 1));
    streams.get('stt-1')!.next(frame('Hello there', 0, 1, { wallStartMs: undefined, wallEndMs: undefined, utteranceIndex: 3 }));
    expect(ingested).toHaveLength(1);
    const keys = Object.keys(ingested[0]!).filter((k) => (ingested[0] as Record<string, unknown>)[k] !== undefined);
    expect(keys.sort()).toEqual(['endTime', 'isFinal', 'receivedAtMs', 'segmentId', 'startTime', 'sttSessionId', 'text', 'utteranceIndex']);
  });
});

describe('TASK-1100 L7b — the lifecycle contract: start({ sessionId: ids[0], sessionIds })', () => {
  const meta = (sessionId: string, micId: string, speakerRole: string, captureGroupId = GROUP) => ({
    [`stream-session-meta:${sessionId}`]: { sampleRate: 16000, captureGroupId, micId, speakerRole },
  });
  const BINDINGS = { ...meta('s-doc', 'usb-left', 'CLINICIAN'), ...meta('s-pat', 'usb-right', 'PATIENT') };
  const startIds = (service: LiveDocumentationService, sessionIds: string[]) =>
    service.start({ consultationId: CID, tenantId: TENANT, sessionId: sessionIds[0], sessionIds } as never);
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  it('opens one tap per id and tags each member from its binding (mic, role, group)', async () => {
    const { service, streams, ingested, audioBridge } = buildService(undefined, BINDINGS);
    seedSession(service);
    startIds(service, ['s-doc', 's-pat']);
    expect(audioBridge.subscribeToResults.mock.calls.map(([id]) => id)).toEqual(['s-doc', 's-pat']);
    await settle();
    streams.get('s-pat')!.next(frame('Yes since Monday', 2, 3));
    streams.get('s-doc')!.next(frame('Any cough', 4, 5));
    expect(ingested.map((s) => [s.text, s.speaker, s.speakerRole, s.micId, s.captureGroupId])).toEqual([
      ['Yes since Monday', 'Patient', 'PATIENT', 'usb-right', GROUP],
      ['Any cough', 'Doctor', 'CLINICIAN', 'usb-left', GROUP],
    ]);
  });

  it('a newer session on the same mic (from its binding) supersedes the older member; the sibling stays', async () => {
    const { service, emitter, unsubscribed } = buildService(undefined, { ...BINDINGS, ...meta('s-pat-2', 'usb-right', 'PATIENT') });
    seedSession(service);
    startIds(service, ['s-doc', 's-pat']);
    await settle();
    startIds(service, ['s-doc', 's-pat-2']);
    await settle();
    expect(unsubscribed).toEqual(['s-pat']);
    expect(emitter.emit).toHaveBeenCalledTimes(1);
    expect(emitter.emit).toHaveBeenCalledWith(
      STT_SESSION_SUPERSEDED_EVENT,
      expect.objectContaining({ supersededSessionId: 's-pat', supersedingSessionId: 's-pat-2' }),
    );
  });

  it('one id in sessionIds is the single-stream path, exactly as today', () => {
    const { service, audioBridge } = buildService();
    seedSession(service);
    service.start({ consultationId: CID, tenantId: TENANT, sessionId: 'stt-1', sessionIds: ['stt-1'] } as never);
    expect(audioBridge.subscribeToResults.mock.calls).toEqual([['stt-1']]);
    expect((sessions(service).get(CID) as { captureGroup?: unknown }).captureGroup).toBeUndefined();
  });
});

describe('TASK-1100 L7b — the live merge follows the transcript record rule (L4 mergeMicTimeline)', () => {
  it('overlap is measured against the LONGER window: a short echo inside a long turn is not a duplicate', () => {
    const { service, streams, ingested } = buildService();
    seedSession(service);
    startGroup(service, [DOC, PAT]);
    streams.get('s-doc')!.next(frame('do you have any chest pain', 1, 5, { levelDbfs: -18 }));
    streams.get('s-pat')!.next(frame('do you have any chest pain', 1, 2, { levelDbfs: -36 }));
    expect(ingested).toHaveLength(2);
  });

  it('a tie in level keeps the copy that arrived first; a missing level loses to a measured one', () => {
    const { service, streams, ingested } = buildService();
    seedSession(service);
    startGroup(service, [DOC, PAT]);
    streams.get('s-doc')!.next(partial('take', 1, 2));
    streams.get('s-pat')!.next(frame('take a deep breath', 1, 3));
    streams.get('s-doc')!.next(frame('Take a deep breath.', 1, 3, { levelDbfs: -40 }));
    expect(ingested.map((s) => s.micId)).toEqual(['usb-left']);
  });
});

/**
 * TASK-1100 review A (finding 1) — every grouped start reaches the live note as `captureGroup` (the
 * gateway hands over the group's live membership, the started session first and a member it
 * replaces on the same mic left out), so a single-id grouped start — a mic hot-swap or a late
 * joiner — adds or replaces ONE tap and never supersedes a sibling, locally or on the owner.
 */
describe('TASK-1100 review A — a single-id grouped start adds or replaces one tap, never a sibling', () => {
  const DOC_2 = { sessionId: 's-doc-2', micId: 'usb-left', speakerRole: 'CLINICIAN' as const };
  const forwardStart = (service: LiveDocumentationService, request: Record<string, unknown>) =>
    (service as unknown as { serveForwardedStart(cid: string, r: unknown): Promise<void> }).serveForwardedStart(CID, {
      type: 'start.request',
      requestId: 'r-1',
      replyChannel: 'live-session:reply:r-1',
      ...request,
    });

  it('hot-swap (local): the replaced mic is superseded once by its successor; the sibling keeps its tap', () => {
    const { service, emitter, unsubscribed, audioBridge } = buildService();
    seedSession(service);
    startGroup(service, [DOC, PAT]);
    startGroup(service, [DOC_2, PAT]);
    expect(unsubscribed).toEqual(['s-doc']);
    expect(emitter.emit.mock.calls.map(([, p]) => [p.supersededSessionId, p.supersedingSessionId])).toEqual([['s-doc', 's-doc-2']]);
    expect(audioBridge.subscribeToResults.mock.calls.map(([id]) => id)).toEqual(['s-doc', 's-pat', 's-doc-2']);
  });

  it('late joiner (local): the new member is added; nobody is superseded', () => {
    const { service, emitter, unsubscribed, audioBridge } = buildService();
    seedSession(service);
    startGroup(service, [DOC]);
    startGroup(service, [PAT, DOC]);
    expect(unsubscribed).toEqual([]);
    expect(emitter.emit).not.toHaveBeenCalled();
    expect(audioBridge.subscribeToResults.mock.calls.map(([id]) => id)).toEqual(['s-doc', 's-pat']);
  });

  it('an ungrouped start naming a member already attached keeps the group (no sibling superseded)', () => {
    const { service, emitter, unsubscribed } = buildService();
    seedSession(service);
    startGroup(service, [DOC, PAT]);
    service.start({ consultationId: CID, tenantId: TENANT, sessionId: 's-pat' });
    expect(unsubscribed).toEqual([]);
    expect(emitter.emit).not.toHaveBeenCalled();
    expect((sessions(service).get(CID) as { captureGroup?: { taps: Map<string, unknown> } }).captureGroup?.taps.size).toBe(2);
  });

  it('hot-swap (owner on another instance): the forwarded group replaces the mic, keeps the sibling, announces nothing', async () => {
    const { service, emitter, unsubscribed } = buildService();
    seedSession(service);
    startGroup(service, [DOC, PAT]);
    await forwardStart(service, { sessionId: 's-doc-2', captureGroup: { captureGroupId: GROUP, members: [DOC_2, PAT] } });
    expect(unsubscribed).toEqual(['s-doc']);
    expect(emitter.emit).not.toHaveBeenCalled();
    expect([...((sessions(service).get(CID) as { captureGroup?: { taps: Map<string, unknown> } }).captureGroup?.taps.keys() ?? [])].sort()).toEqual([
      's-doc-2',
      's-pat',
    ]);
  });

  it('a forwarded ungrouped start naming an attached member keeps the group (the sibling tap is not dropped)', async () => {
    const { service, unsubscribed } = buildService();
    seedSession(service);
    startGroup(service, [DOC, PAT]);
    await forwardStart(service, { sessionId: 's-pat' });
    expect(unsubscribed).toEqual([]);
    expect((sessions(service).get(CID) as { captureGroup?: { taps: Map<string, unknown> } }).captureGroup?.taps.size).toBe(2);
  });

  it('a forwarded ungrouped start of a NEW session still returns to the single stream, as before', async () => {
    const { service, audioBridge, unsubscribed } = buildService();
    seedSession(service);
    startGroup(service, [DOC, PAT]);
    await forwardStart(service, { sessionId: 'stt-solo' });
    expect(unsubscribed.sort()).toEqual(['s-doc', 's-pat']);
    expect(audioBridge.subscribeToResults).toHaveBeenLastCalledWith('stt-solo');
  });
});

describe('TASK-1100 lane C — each member tap carries the session echo, so the note orders by the CLIENT capture clock', () => {
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  const marksKey = (sessionId: string) => `stream-session-marks:${sessionId}`;
  const marks = (micId: string, clock: ClockMark[]) => ({ spans: [], audioSec: 0, clock, capture: { captureGroupId: GROUP, micId } });
  const unstamped = (f: Frame): Frame => ({ ...f, wallStartMs: undefined, wallEndMs: undefined });

  it('two members whose client clocks differ from their attach times → turns in capture-clock order, as the record merges them', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(EPOCH);
    // Both taps attach at EPOCH, but the patient's agent began capturing 6 s BEFORE the doctor's.
    const docClock: ClockMark[] = [{ audioSec: 0, wallMs: EPOCH + 10_000, source: 'client' }];
    const patClock: ClockMark[] = [{ audioSec: 0, wallMs: EPOCH + 4_000, source: 'client' }];
    const cache: Record<string, unknown> = { [marksKey('s-doc')]: marks('usb-left', docClock) };
    const { service, streams, ingested, audioBridge } = buildService(undefined, cache);
    seedSession(service);
    startGroup(service, [DOC, PAT]);
    // Every member subscription passes an echo (identity + a live wall clock).
    for (const call of audioBridge.subscribeToResults.mock.calls) {
      expect(call[1]).toMatchObject({ sessionEcho: { captureGroupId: GROUP } });
      expect(typeof (call[1] as { sessionEcho: Echo }).sessionEcho.wallClock).toBe('function');
    }
    await settle();
    // The patient's first clock mark lands DURING the session, after its tap attached.
    cache[marksKey('s-pat')] = marks('usb-right', patClock);
    streams.get('s-pat')!.next(unstamped(partial('I', 2, 2.5)));
    await settle();

    streams.get('s-doc')!.next(unstamped(partial('Any', 0, 0.5)));
    streams.get('s-doc')!.next(unstamped(frame('Any allergies', 0, 1)));
    streams.get('s-pat')!.next(unstamped(frame('I feel dizzy', 2, 3)));

    // Attach epoch + offset would put the doctor (0 s) first; the client clock puts the patient (EPOCH+6 s) first.
    expect(ingested.map((s) => [s.text, s.wallStartMs, s.wallEndMs])).toEqual([
      ['I feel dizzy', EPOCH + 6_000, EPOCH + 7_000],
      ['Any allergies', EPOCH + 10_000, EPOCH + 11_000],
    ]);
    // The transcript record's rule on the same input (`wallWindowOf` over each session's marks, then mergeMicTimeline).
    const record = mergeMicTimeline(
      [
        { id: 'd', segmentSeq: 1, text: 'Any allergies', captureGroupId: GROUP, micId: 'usb-left', ...wallWindowOf(docClock, 0, 1) },
        { id: 'p', segmentSeq: 2, text: 'I feel dizzy', captureGroupId: GROUP, micId: 'usb-right', ...wallWindowOf(patClock, 2, 3) },
      ],
      { enabled: true, overlapRatio: 0.6, similarity: 0.8 },
    );
    expect(ingested.map((s) => s.text)).toEqual(record.ordered.map((entry) => entry.text));
  });

  it('a mark placed later in the session (a resume) re-anchors the member’s later turns', async () => {
    const cache: Record<string, unknown> = {
      [marksKey('s-doc')]: marks('usb-left', [{ audioSec: 0, wallMs: EPOCH, source: 'client' }]),
    };
    const { service, streams, ingested } = buildService(undefined, cache);
    seedSession(service);
    startGroup(service, [DOC]);
    await settle();
    streams.get('s-doc')!.next(unstamped(frame('Before the pause', 0, 1)));
    // Paused at 2 s of audio, resumed a minute later: the client sends a new clock mark.
    cache[marksKey('s-doc')] = marks('usb-left', [
      { audioSec: 0, wallMs: EPOCH, source: 'client' },
      { audioSec: 2, wallMs: EPOCH + 60_000, source: 'client' },
    ]);
    streams.get('s-doc')!.next(unstamped(partial('After', 2, 2.5)));
    await settle();
    streams.get('s-doc')!.next(unstamped(frame('After the pause', 2, 3)));
    expect(ingested.map((s) => [s.text, s.wallStartMs])).toEqual([
      ['Before the pause', EPOCH],
      ['After the pause', EPOCH + 60_000],
    ]);
  });
});

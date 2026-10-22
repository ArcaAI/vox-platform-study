/**
 * TASK-1092 wave-6 lane B (N8/F9, e2e r20) — the live note's flush never knew who spoke.
 *
 * The client declares `{ mic_id, speaker_label }` per microphone (`{type:'metadata'}` frames). The WS
 * gateway keeps that timeline in memory and echoes it on the CAPTIONS subscription only (its
 * `sessionEcho`); `LiveDocumentationService` subscribes to `stt:result:<session>` without one, so every
 * final reached it with no `metadata` and no `speaker` (diarization is off for ArcaAI). `speakerUtterances`
 * then answered `{}` and every speaker-judged rule of the turn contract stood down: the doctor's advice,
 * review and safety net never reached encounter 2's plan (`appended=0` for flushes 7-10), the doctor's
 * question was written as content (X8), and the attribution guards slept.
 *
 * The gateway also mirrors the timeline to Redis (`stream-session-marks:<sessionId>`, the record the
 * transcript record already reads to attribute segments). The flush now reads it and attributes each
 * final to the speaker declared over its audio.
 */
import { Subject } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { LiveDocumentationService } from '../live-documentation.service';

const MARKS = {
  spans: [
    { from: 0, to: 10, value: { mic_id: 'mic_1', speaker_label: 'Doctor' } },
    { from: 10, to: 20, value: { mic_id: 'mic_2', speaker_label: 'Patient' } },
    { from: 20, to: null, value: { mic_id: 'mic_1', speaker_label: 'Doctor' } },
  ],
  audioSec: 25,
};

function makeService(cacheGet: (key: string) => Promise<string | null>) {
  const args: unknown[] = new Array(34).fill(undefined);
  args[0] = { axiosRef: { post: vi.fn() }, post: vi.fn() };
  args[1] = { get: vi.fn(() => undefined) };
  args[2] = { get: vi.fn(cacheGet), set: vi.fn(), setex: vi.fn(), publish: vi.fn(), del: vi.fn(), exists: vi.fn() };
  args[3] = { subscribeToChannel: vi.fn(), unsubscribeFromChannel: vi.fn() };
  return new (LiveDocumentationService as unknown as new (...a: unknown[]) => LiveDocumentationService)(...args);
}

type Internals = {
  speakerUtterances(session: unknown): { utterances?: unknown };
  resolveDeclaredSpeakers(session: unknown): Promise<void> | null;
  attachSttStream(session: unknown, sessionId: string): void;
  audioBridge: unknown;
};

const segment = (text: string, startTime: number, endTime: number, extra: Record<string, unknown> = {}) => ({
  text,
  isFinal: true,
  startTime,
  endTime,
  sttSessionId: 'S1',
  ...extra,
});

describe('the flush attributes each final to the speaker the client declared over its audio', () => {
  it('reads the session’s metadata marks and labels the utterances', async () => {
    const get = vi.fn(async (key: string) => (key === 'stream-session-marks:S1' ? JSON.stringify(MARKS) : null));
    const service = makeService(get) as unknown as Internals;
    const parts = ['Any sweating', 'No sweating and no fainting', 'Please come back with the results'];
    const session = {
      transcriptParts: parts,
      transcriptSegments: [segment(parts[0]!, 1, 2), segment(parts[1]!, 11, 13), segment(parts[2]!, 21, 23)],
    };
    await service.resolveDeclaredSpeakers(session);
    expect(service.speakerUtterances(session)).toEqual({
      utterances: [
        { text: 'Any sweating', speaker: 'Doctor' },
        { text: 'No sweating and no fainting', speaker: 'Patient' },
        { text: 'Please come back with the results', speaker: 'Doctor' },
      ],
    });
    expect(get).toHaveBeenCalledWith('stream-session-marks:S1');
  });

  it('a resolved utterance is not read again; an unresolved one is retried on the next flush', async () => {
    let marks: unknown = { spans: [], audioSec: 0 };
    const get = vi.fn(async () => JSON.stringify(marks));
    const service = makeService(get) as unknown as Internals;
    const session = { transcriptParts: ['Hello'], transcriptSegments: [segment('Hello', 1, 2)] };
    await service.resolveDeclaredSpeakers(session);
    expect(service.speakerUtterances(session)).toEqual({});
    marks = MARKS;
    await service.resolveDeclaredSpeakers(session);
    expect(service.speakerUtterances(session)).toEqual({ utterances: [{ text: 'Hello', speaker: 'Doctor' }] });
    get.mockClear();
    await service.resolveDeclaredSpeakers(session);
    expect(get).not.toHaveBeenCalled();
  });

  it('the declared role wins over an anonymous diarizer label', async () => {
    const service = makeService(async () => JSON.stringify(MARKS)) as unknown as Internals;
    const session = { transcriptParts: ['Hello'], transcriptSegments: [segment('Hello', 1, 2, { speaker: 'Speaker 0' })] };
    await service.resolveDeclaredSpeakers(session);
    expect(service.speakerUtterances(session)).toEqual({ utterances: [{ text: 'Hello', speaker: 'Doctor' }] });
  });

  it('a Redis failure costs the labels, never the flush', async () => {
    const service = makeService(async () => {
      throw new Error('redis down');
    }) as unknown as Internals;
    const session = { transcriptParts: ['Hello'], transcriptSegments: [segment('Hello', 1, 2)] };
    await expect(service.resolveDeclaredSpeakers(session)).resolves.toBeUndefined();
    expect(service.speakerUtterances(session)).toEqual({});
  });

  it('the STT stream stamps each final with the session it came from', () => {
    const service = makeService(async () => null) as unknown as Internals & LiveDocumentationService;
    const results = new Subject<Record<string, unknown>>();
    service.audioBridge = { subscribeToResults: vi.fn(() => results.asObservable()) };
    const ingest = vi.spyOn(service, 'ingestSegment').mockImplementation(() => undefined);
    service.attachSttStream({ consultationId: 'c1' }, 'S1');
    results.next({ type: 'transcript', isFinal: true, text: 'No sweating', startTime: 11, endTime: 13, utteranceIndex: 14 });
    expect(ingest).toHaveBeenCalledWith('c1', expect.objectContaining({ text: 'No sweating', sttSessionId: 'S1' }));
  });
});

/**
 * TASK-1100 AC-5 / PB-1 / PB-3 — speaker precedence on the live-note paths (live ingest, turn
 * utterances): declared role → declared `speaker_label` → diarizer label → none.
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
  effectiveSettings: unknown;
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

describe('TASK-1100 AC-5 — the live ingest and turn-utterance paths', () => {
  const attach = (service: Internals & LiveDocumentationService, session: Record<string, unknown>) => {
    const results = new Subject<Record<string, unknown>>();
    service.audioBridge = { subscribeToResults: vi.fn(() => results.asObservable()) };
    const ingest = vi.spyOn(service, 'ingestSegment').mockImplementation(() => undefined);
    service.attachSttStream(session, 'S1');
    return { results, ingest };
  };
  const final = (extra: Record<string, unknown>) => ({ type: 'transcript', isFinal: true, text: 'Hello', startTime: 1, endTime: 2, ...extra });

  it('live ingest: a declared speaker_label beats the diarizer label (it used to lose)', () => {
    const service = makeService(async () => null) as unknown as Internals & LiveDocumentationService;
    const { results, ingest } = attach(service, { consultationId: 'c1' });
    results.next(final({ speakerLabel: 'Speaker 1', speakerId: 'Speaker 1', metadata: { mic_id: 'm0', speaker_label: 'Doctor' } }));
    expect(ingest).toHaveBeenCalledWith('c1', expect.objectContaining({ speaker: 'Doctor' }));
  });

  it('live ingest: a declared role (frame speakerRole or metadata speaker_role) wins and is carried on the segment', () => {
    const service = makeService(async () => null) as unknown as Internals & LiveDocumentationService;
    const { results, ingest } = attach(service, { consultationId: 'c1' });
    results.next(final({ speakerLabel: 'Speaker 1', metadata: { speaker_role: 'ATTENDANT', speaker_label: 'Mic B' } }));
    expect(ingest).toHaveBeenLastCalledWith('c1', expect.objectContaining({ speaker: 'Attendant', speakerRole: 'ATTENDANT' }));
    results.next(final({ speakerLabel: 'Speaker 1', speakerRole: 'CLINICIAN' }));
    expect(ingest).toHaveBeenLastCalledWith('c1', expect.objectContaining({ speaker: 'Doctor', speakerRole: 'CLINICIAN' }));
  });

  it('live ingest: the role is shown with the tenant display label once resolved', async () => {
    const service = makeService(async () => null) as unknown as Internals & LiveDocumentationService;
    const resolveEffective = vi.fn(async () => ({ value: { CLINICIAN: 'Dr', PATIENT: 'Rogi', ATTENDANT: 'Nurse', OTHER: 'Speaker' } }));
    service.effectiveSettings = { resolveEffective };
    const { results, ingest } = attach(service, { consultationId: 'c1', tenantId: 't1' });
    await vi.waitFor(() => expect(resolveEffective).toHaveBeenCalledWith('consultation.speakerRoles.displayLabels', { tenantId: 't1' }));
    await Promise.resolve();
    results.next(final({ metadata: { speaker_role: 'ATTENDANT' } }));
    expect(ingest).toHaveBeenLastCalledWith('c1', expect.objectContaining({ speaker: 'Nurse', speakerRole: 'ATTENDANT' }));
  });

  it('live ingest: no declaration → the diarizer label, then the id (unchanged)', () => {
    const service = makeService(async () => null) as unknown as Internals & LiveDocumentationService;
    const { results, ingest } = attach(service, { consultationId: 'c1' });
    results.next(final({ speakerLabel: 'Speaker 1', speakerId: 'Speaker 1' }));
    expect(ingest).toHaveBeenLastCalledWith('c1', expect.objectContaining({ speaker: 'Speaker 1' }));
    results.next(final({ speakerId: 'spk-3' }));
    expect(ingest).toHaveBeenLastCalledWith('c1', expect.objectContaining({ speaker: 'spk-3' }));
  });

  it('turn utterances: a speaker_role declared over the audio (marks) is the utterance role, shown as its label', async () => {
    const marks = { spans: [{ from: 0, to: null, value: { mic_id: 'm1', speaker_role: 'ATTENDANT', speaker_label: 'Mic A' } }], audioSec: 5 };
    const service = makeService(async () => JSON.stringify(marks)) as unknown as Internals;
    const session = { transcriptParts: ['Hello'], transcriptSegments: [segment('Hello', 1, 2, { speaker: 'Speaker 0' })] };
    await service.resolveDeclaredSpeakers(session);
    expect(service.speakerUtterances(session)).toEqual({ utterances: [{ text: 'Hello', speaker: 'Attendant', role: 'ATTENDANT' }] });
  });

  it('turn utterances: a role carried on the segment (frame / metadata) beats every label', () => {
    const service = makeService(async () => null) as unknown as Internals;
    const session = {
      transcriptParts: ['Hello', 'Hi'],
      transcriptSegments: [
        segment('Hello', 1, 2, { speaker: 'Doctor', speakerRole: 'PATIENT' }),
        segment('Hi', 3, 4, { speaker: 'Speaker 1', metadata: { speaker_role: 'CLINICIAN', speaker_label: 'Mic A' } }),
      ],
    };
    expect(service.speakerUtterances(session)).toEqual({
      utterances: [
        { text: 'Hello', speaker: 'Patient', role: 'PATIENT' },
        { text: 'Hi', speaker: 'Doctor', role: 'CLINICIAN' },
      ],
    });
  });
});

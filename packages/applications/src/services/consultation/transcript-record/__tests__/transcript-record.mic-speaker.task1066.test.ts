/**
 * A streaming segment with no diarization speaker takes the speaker the client DECLARED for the
 * microphone in force over its audio (`setMetadata({ mic_id, speaker_label })`, persisted by the
 * gateway as the session's metadata marks). Nothing is invented: no marks, no `speaker_label`, or
 * audio before the first declaration all leave the speaker empty. TASK-1100 AC-5: the declaration
 * (role, then label) wins over a diarization speaker.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConsultationStatus, ContextItemEntity, ContextItemType } from '@arcaai/domains';
import { TranscriptRecordService } from '../transcript-record.service';
import { STREAM_SESSION_MARKS_KEY_PREFIX } from '../../../stt/streaming/stream-metadata-timeline';

const TENANT = '01900000-0000-7000-8000-000000000001';
const CID = '01900000-0000-7000-8000-0000000000c1';
const SID = 'stt-session-1';

function world(marks?: unknown) {
  const items = new Map<string, ContextItemEntity>();
  const consultation = {
    id: CID,
    tenantId: TENANT,
    status: ConsultationStatus.RECORDING,
    currentEncounterSeq: 1,
    segmentSeqHead: 0,
    recordingCursorMs: 0,
  };
  const redis = {
    get: vi.fn(async (key: string) => (key === `${STREAM_SESSION_MARKS_KEY_PREFIX}${SID}` && marks !== undefined ? JSON.stringify(marks) : null)),
  };
  const service = new TranscriptRecordService(
    {
      findAll: vi.fn(async () => []),
      createSegmentsBatch: vi.fn(async (entities: ContextItemEntity[]) => {
        for (const e of entities) items.set(e.id, e);
        return { inserted: entities, duplicateKeys: [] };
      }),
    } as never,
    { createMany: vi.fn(async () => ({ count: 0 })) } as never,
    {
      findByIdOrNull: vi.fn(async () => ({ ...consultation })),
      touchActivity: vi.fn(async () => true),
      allocateSegmentSeqs: vi.fn(async (_id: string, count: number) => {
        consultation.segmentSeqHead += count;
        return { first: consultation.segmentSeqHead - count + 1, last: consultation.segmentSeqHead };
      }),
    } as never,
    { findAll: vi.fn(async () => []), update: vi.fn() } as never,
    {} as never,
    { emit: vi.fn() } as never,
    { get: vi.fn(() => undefined) } as never,
    undefined,
    redis as never,
    { runInTransaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})) } as never,
  );
  const speakers = () =>
    [...items.values()]
      .filter((e) => e.type === ContextItemType.TRANSCRIPT_SEGMENT)
      .sort((a, b) => (a.segmentSeq ?? 0) - (b.segmentSeq ?? 0))
      .map((e) => e.speaker ?? null);
  const metaData = () =>
    [...items.values()]
      .filter((e) => e.type === ContextItemType.TRANSCRIPT_SEGMENT)
      .sort((a, b) => (a.segmentSeq ?? 0) - (b.segmentSeq ?? 0))
      .map((e) => (e.metaData ?? {}) as Record<string, unknown>);
  return { service, speakers, metaData, redis };
}

const seg = (utteranceIndex: number, startMs: number, endMs: number, speaker?: string) => ({
  utteranceIndex,
  text: `utterance ${utteranceIndex}`,
  startMs,
  endMs,
  capturedAt: '2026-10-13T09:46:30.000Z',
  ...(speaker ? { speaker } : {}),
});

const ingest = (w: ReturnType<typeof world>, segments: ReturnType<typeof seg>[]) =>
  w.service.ingestSegments({ tenantId: TENANT, consultationId: CID, sttSessionId: SID, audioOffsetMs: 0, segments });

describe('TranscriptRecordService.ingestSegments — the declared mic speaker', () => {
  let marks: unknown;
  beforeEach(() => {
    marks = {
      audioSec: 20,
      spans: [
        { from: 1, to: 10, value: { mic_id: 'mic_0', speaker_label: 'Doctor' } },
        { from: 10, to: null, value: { mic_id: 'mic_1', speaker_label: 'Patient' } },
      ],
    };
  });

  it('stamps the speaker_label in force over the larger share of each segment', async () => {
    const w = world(marks);
    await ingest(w, [seg(0, 2_000, 5_000), seg(1, 8_000, 14_000), seg(2, 15_000, 18_000)]);
    expect(w.speakers()).toEqual(['Doctor', 'Patient', 'Patient']);
    expect(w.redis.get).toHaveBeenCalledTimes(1);
  });

  // TASK-1100 AC-5 / PB-3 (owner, 2026-11-01) — this case used to pin the OPPOSITE ("a diarization
  // speaker wins over the declaration"). The owner reversed it: a declared speaker is an assertion
  // about who is at the microphone, the diarizer's "Speaker N" is anonymous, so the declaration wins —
  // for ungrouped sessions too. Outdated expectation, updated; the diarizer still applies where
  // nothing was declared (next case).
  it('a declared speaker_label wins over a diarization speaker (AC-5)', async () => {
    const w = world(marks);
    await ingest(w, [seg(0, 2_000, 5_000, 'Speaker 1')]);
    expect(w.speakers()).toEqual(['Doctor']);
  });

  it('the diarization speaker stands where nothing was declared over its audio', async () => {
    const w = world(marks);
    await ingest(w, [seg(0, 0, 900, 'Speaker 1')]);
    expect(w.speakers()).toEqual(['Speaker 1']);
  });

  it('a declared speaker_role (PB-1) wins over the declared label and is stamped on the segment', async () => {
    const w = world({ audioSec: 5, spans: [{ from: 0, to: null, value: { mic_id: 'mic_0', speaker_role: 'ATTENDANT', speaker_label: 'Mic A' } }] });
    await ingest(w, [seg(0, 1_000, 2_000, 'Speaker 0')]);
    expect(w.speakers()).toEqual(['Attendant']);
    expect(w.metaData()[0]).toMatchObject({ speakerRole: 'ATTENDANT' });
  });

  it('an unknown declared role is ignored, not fatal', async () => {
    const w = world({ audioSec: 5, spans: [{ from: 0, to: null, value: { speaker_role: 'NURSE', speaker_label: 'Mic A' } }] });
    await ingest(w, [seg(0, 1_000, 2_000)]);
    expect(w.speakers()).toEqual(['Mic A']);
    expect(w.metaData()[0]).not.toHaveProperty('speakerRole');
  });

  it('invents nothing: audio before the first declaration, a mic with no label, or no marks stay empty', async () => {
    const before = world(marks);
    await ingest(before, [seg(0, 0, 900)]);
    expect(before.speakers()).toEqual([null]);

    const unlabelled = world({ audioSec: 5, spans: [{ from: 0, to: null, value: { mic_id: 'mic_0' } }] });
    await ingest(unlabelled, [seg(0, 1_000, 2_000)]);
    expect(unlabelled.speakers()).toEqual([null]);

    const none = world();
    await ingest(none, [seg(0, 1_000, 2_000)]);
    expect(none.speakers()).toEqual([null]);
  });

  it('an unreadable marks record never fails the ingest', async () => {
    const w = world();
    w.redis.get.mockRejectedValueOnce(new Error('redis down'));
    await expect(ingest(w, [seg(0, 1_000, 2_000)])).resolves.toMatchObject({ accepted: 1 });
    expect(w.speakers()).toEqual([null]);
  });
});

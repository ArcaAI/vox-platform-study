/**
 * TASK-1100 AC-7 / AC-8 — the transcript record of a capture group.
 *
 * Ingest stamps each segment of a GROUPED session with its capture identity, its wall-clock window
 * (from the session's clock marks, which the gateway persists on the same marks record as the
 * metadata spans) and its level. The full-transcript rebuild renders the group's mics in wall-clock
 * order and renders a cross-mic duplicate once, under the louder mic, keeping the hidden copy in
 * storage with `metaData.crossMicDuplicateOf`.
 */
import { describe, expect, it, vi } from 'vitest';
import { ConsultationStatus, ContextItemEntity, ContextItemType, ContextItemVersionEntity } from '@arcaai/domains';
import { TranscriptRecordService } from '../transcript-record.service';
import { STREAM_SESSION_MARKS_KEY_PREFIX } from '../../../stt/streaming/stream-metadata-timeline';
import { CONSULTATION_TRANSCRIPT_CROSS_MIC_DEDUP_KEY } from '../../../settings-registry/descriptors/stt-capture-group.descriptors';

/* eslint-disable @typescript-eslint/no-explicit-any */

const TENANT = '01900000-0000-7000-8000-000000000001';
const CID = '01900000-0000-7000-8000-0000000000c1';
const GROUP = '0193a000-0000-7000-8000-0000000000a0';
const T = 1_793_012_000_000;

/** A grouped session's marks record: the doctor's agent clock started at T, the patient's 30 ms later. */
const groupedMarks = (micId: string, speakerRole: string, startWallMs: number) => ({
  spans: [],
  audioSec: 60,
  clock: [{ audioSec: 0, wallMs: startWallMs, source: 'client' }],
  capture: { captureGroupId: GROUP, micId, speakerRole },
});

function world(marksBySession: Record<string, unknown>, dedupSetting?: unknown) {
  const items = new Map<string, ContextItemEntity>();
  const versions: ContextItemVersionEntity[] = [];
  const consultation = {
    id: CID,
    tenantId: TENANT,
    status: ConsultationStatus.RECORDING,
    currentEncounterSeq: 1,
    segmentSeqHead: 0,
    recordingCursorMs: 0,
    lastActivityAt: new Date(0),
  };
  const jobs = Object.keys(marksBySession).map((sid) => ({
    id: `job-${sid}`,
    streamSessionId: sid,
    metaData: { recordingOffsetMs: 0, encounterSeq: 1 },
  }));
  const save = (e: ContextItemEntity) => {
    items.set(e.id, e);
    return e;
  };
  const contextItemRepository = {
    findByIdOrNull: vi.fn(async (id: string) => items.get(id) ?? null),
    findAll: vi.fn(async ({ filters }: { filters: Record<string, any> }) =>
      [...items.values()].filter((e) => e.consultationId === filters.consultationId && filters.segmentKey?.in?.includes(e.segmentKey)),
    ),
    findSegments: vi.fn(async (cid: string) =>
      [...items.values()]
        .filter((e) => e.consultationId === cid && e.type === ContextItemType.TRANSCRIPT_SEGMENT)
        .sort((a, b) => (a.segmentSeq ?? 0) - (b.segmentSeq ?? 0)),
    ),
    findFullTranscript: vi.fn(
      async (cid: string) => [...items.values()].find((e) => e.consultationId === cid && e.type === ContextItemType.FULL_TRANSCRIPT) ?? null,
    ),
    findAudioRecordings: vi.fn(async () => []),
    createSegmentsBatch: vi.fn(async (entities: ContextItemEntity[]) => ({ inserted: entities.map(save), duplicateKeys: [] })),
    create: vi.fn(async (e: ContextItemEntity) => save(e)),
    update: vi.fn(async (_id: string, e: ContextItemEntity) => save(e)),
    encryptContentIntoEntity: vi.fn(async () => undefined),
  };
  const contextItemVersionRepository = {
    create: vi.fn(async (v: ContextItemVersionEntity) => {
      versions.push(v);
      return v;
    }),
    createMany: vi.fn(async (vs: ContextItemVersionEntity[]) => {
      versions.push(...vs);
      return { count: vs.length };
    }),
    getLatestVersionNumber: vi.fn(async (id: string) =>
      versions.filter((v) => v.contextItemId === id).reduce((m, v) => Math.max(m, v.versionNumber), 0),
    ),
    encryptFieldsIntoEntity: vi.fn(async () => undefined),
  };
  const consultationRepository = {
    findByIdOrNull: vi.fn(async (id: string) => (id === CID ? { ...consultation } : null)),
    touchActivity: vi.fn(async () => true),
    allocateSegmentSeqs: vi.fn(async (_id: string, count: number) => {
      consultation.segmentSeqHead += count;
      return { first: consultation.segmentSeqHead - count + 1, last: consultation.segmentSeqHead };
    }),
    setProcessing: vi.fn(async () => true),
    advanceRecordingCursor: vi.fn(async (_id: string, delta: number) => {
      consultation.recordingCursorMs += delta;
      return { startMs: consultation.recordingCursorMs - delta, endMs: consultation.recordingCursorMs };
    }),
  };
  const transcriptionJobRepository = {
    findAll: vi.fn(async ({ filters }: { filters: Record<string, any> }) => jobs.filter((j) => j.streamSessionId === filters.streamSessionId)),
    update: vi.fn(async (_id: string, j: unknown) => j),
  };
  const redis = {
    get: vi.fn(async (key: string) => {
      const sid = key.startsWith(STREAM_SESSION_MARKS_KEY_PREFIX) ? key.slice(STREAM_SESSION_MARKS_KEY_PREFIX.length) : undefined;
      return sid && marksBySession[sid] !== undefined ? JSON.stringify(marksBySession[sid]) : null;
    }),
    exists: vi.fn(async () => false),
    set: vi.fn(async () => 'OK'),
    setex: vi.fn(async () => 'OK'),
    del: vi.fn(async () => 1),
  };
  const effectiveSettings = {
    resolveEffective: vi.fn(async (key: string) => ({ key, value: key === CONSULTATION_TRANSCRIPT_CROSS_MIC_DEDUP_KEY ? dedupSetting : undefined })),
  };
  const service = new TranscriptRecordService(
    contextItemRepository as any,
    contextItemVersionRepository as any,
    consultationRepository as any,
    transcriptionJobRepository as any,
    { findByIdOrNull: vi.fn(async () => null), update: vi.fn() } as any,
    { emit: vi.fn() } as any,
    { get: vi.fn(() => undefined) } as any,
    undefined,
    redis as any,
    { runInTransaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({ tx: true })) } as any,
    undefined,
    undefined,
    effectiveSettings as any,
  );

  const ingest = (sttSessionId: string, segments: Array<Record<string, unknown>>) =>
    service.ingestSegments({ tenantId: TENANT, consultationId: CID, sttSessionId, audioOffsetMs: 0, segments: segments as any });
  const segments = () =>
    [...items.values()].filter((e) => e.type === ContextItemType.TRANSCRIPT_SEGMENT).sort((a, b) => (a.segmentSeq ?? 0) - (b.segmentSeq ?? 0));
  const full = () => contextItemRepository.findFullTranscript(CID);
  return { service, ingest, segments, full, effectiveSettings, contextItemRepository };
}

const seg = (utteranceIndex: number, startMs: number, endMs: number, text: string, levelDbfs?: number) => ({
  utteranceIndex,
  text,
  startMs,
  endMs,
  capturedAt: '2026-11-01T09:00:00.000Z',
  ...(levelDbfs !== undefined ? { levelDbfs } : {}),
});

describe('TASK-1100 — ingest stamps a grouped segment', () => {
  it('stamps captureGroupId, micId, speakerRole, the wall window and the level; the role names the speaker', async () => {
    const w = world({ 'sess-doc': groupedMarks('usb-left', 'CLINICIAN', T) });
    await w.ingest('sess-doc', [seg(0, 1_500, 3_250, 'How are you feeling', -17.4)]);
    const [stored] = w.segments();
    expect(stored.speaker).toBe('Doctor');
    expect(stored.metaData).toMatchObject({
      captureGroupId: GROUP,
      micId: 'usb-left',
      speakerRole: 'CLINICIAN',
      wallStartMs: T + 1_500,
      wallEndMs: T + 3_250,
      levelDbfs: -17.4,
    });
  });

  it('an ungrouped session stamps none of the capture fields, even when STT sent a level', async () => {
    const w = world({ 'sess-solo': { spans: [], audioSec: 5, clock: [{ audioSec: 0, wallMs: T, source: 'client' }] } });
    await w.ingest('sess-solo', [seg(0, 0, 900, 'hello', -20)]);
    const meta = w.segments()[0].metaData as Record<string, unknown>;
    for (const key of ['captureGroupId', 'micId', 'speakerRole', 'wallStartMs', 'wallEndMs', 'levelDbfs']) expect(meta).not.toHaveProperty(key);
  });
});

describe('TASK-1100 — the full transcript of a capture group', () => {
  const twoMics = () => ({
    'sess-doc': groupedMarks('usb-left', 'CLINICIAN', T),
    // The patient's session started 30 ms after the doctor's on the same agent clock.
    'sess-pat': groupedMarks('usb-right', 'PATIENT', T + 30),
  });

  it('renders Doctor/Patient lines in wall-clock order although each mic was ingested as one batch', async () => {
    // The patient's session opened 1.5 s after the doctor's, so its session-relative times are SMALLER
    // for later speech: ordering on the recording timeline (t0Ms) would put "Yes most nights" (t0 2.8 s)
    // before "Any fever at night" (t0 3 s). The wall clock does not.
    const w = world({ 'sess-doc': groupedMarks('usb-left', 'CLINICIAN', T), 'sess-pat': groupedMarks('usb-right', 'PATIENT', T + 1_500) });
    await w.ingest('sess-doc', [seg(0, 0, 1_400, 'How are you feeling today', -16), seg(1, 3_000, 4_200, 'Any fever at night', -16)]);
    await w.ingest('sess-pat', [seg(0, 0, 1_300, 'Tired and coughing', -18), seg(1, 2_800, 4_000, 'Yes most nights', -18)]);
    await w.service.onSessionFinal({ tenantId: TENANT, consultationId: CID, sttSessionId: 'sess-pat' });

    expect((await w.full())!.content).toBe(
      ['Doctor: How are you feeling today', 'Patient: Tired and coughing', 'Doctor: Any fever at night', 'Patient: Yes most nights'].join('\n'),
    );
    // Citation identity is untouched: segmentSeq stays in ingest order.
    expect(w.segments().map((s) => s.segmentSeq)).toEqual([1, 2, 3, 4]);
  });

  it('renders a cross-mic duplicate once, under the louder mic, and keeps the hidden copy with crossMicDuplicateOf', async () => {
    const w = world(twoMics());
    await w.ingest('sess-doc', [seg(0, 0, 3_000, 'Take the metformin twice a day with meals', -15.2)]);
    // The patient mic heard the doctor too, quieter.
    await w.ingest('sess-pat', [seg(0, 0, 2_950, 'Take the metformin twice a day with meal', -39.8), seg(1, 3_200, 4_000, 'Okay doctor', -17)]);
    await w.service.onSessionFinal({ tenantId: TENANT, consultationId: CID, sttSessionId: 'sess-pat' });

    expect((await w.full())!.content).toBe(['Doctor: Take the metformin twice a day with meals', 'Patient: Okay doctor'].join('\n'));
    const [doctor, bleed, okay] = w.segments();
    expect(w.segments()).toHaveLength(3);
    expect(bleed.metaData).toMatchObject({ crossMicDuplicateOf: { contextItemId: doctor.id, segmentSeq: doctor.segmentSeq } });
    expect(doctor.metaData).not.toHaveProperty('crossMicDuplicateOf');
    expect(okay.metaData).not.toHaveProperty('crossMicDuplicateOf');
    expect(w.effectiveSettings.resolveEffective).toHaveBeenCalledWith(CONSULTATION_TRANSCRIPT_CROSS_MIC_DEDUP_KEY, { tenantId: TENANT });
  });

  it('with crossMicDedup disabled by the tenant both copies render', async () => {
    const w = world(twoMics(), { enabled: false, overlapRatio: 0.6, similarity: 0.8 });
    await w.ingest('sess-doc', [seg(0, 0, 3_000, 'Take the metformin twice a day with meals', -15.2)]);
    await w.ingest('sess-pat', [seg(0, 0, 2_950, 'Take the metformin twice a day with meal', -39.8)]);
    await w.service.onSessionFinal({ tenantId: TENANT, consultationId: CID, sttSessionId: 'sess-pat' });

    expect((await w.full())!.content).toBe(
      ['Doctor: Take the metformin twice a day with meals', 'Patient: Take the metformin twice a day with meal'].join('\n'),
    );
    expect(w.segments()[1].metaData).not.toHaveProperty('crossMicDuplicateOf');
  });
});

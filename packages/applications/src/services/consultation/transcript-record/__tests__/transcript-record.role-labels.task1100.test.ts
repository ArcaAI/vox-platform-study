/**
 * TASK-1100 review B — the transcript record speaks the tenant's role labels, ungrouped included
 * (fix 3), and marks cross-mic duplicates without one serial write per segment (fix 7).
 *
 *  - Owner rule (AC-5, PB-3): a DECLARED role beats the diarizer, grouped or not. An ungrouped
 *    session's create-time `speakerRole` rides on its marks record (`speakerRole`, written by the
 *    gateway at the handshake), so ingest applies it like a grouped member's `capture.speakerRole`.
 *  - The label is the tenant's `consultation.speakerRoles.displayLabels` (tenant → SYSTEM →
 *    default), never the code default when the tenant set one — the record agrees with the captions.
 */
import { describe, expect, it, vi } from 'vitest';
import { ConsultationStatus, ContextItemEntity, ContextItemType, ContextItemVersionEntity } from '@arcaai/domains';
import { TranscriptRecordService } from '../transcript-record.service';
import { STREAM_SESSION_MARKS_KEY_PREFIX } from '../../../stt/streaming/stream-metadata-timeline';
import {
  CONSULTATION_SPEAKER_ROLE_DISPLAY_LABELS_KEY,
  CONSULTATION_TRANSCRIPT_CROSS_MIC_DEDUP_KEY,
} from '../../../settings-registry/descriptors/stt-capture-group.descriptors';

/* eslint-disable @typescript-eslint/no-explicit-any */

const TENANT = '01900000-0000-7000-8000-000000000001';
const CID = '01900000-0000-7000-8000-0000000000c1';
const GROUP = '0193a000-0000-7000-8000-0000000000a0';
const T = 1_793_012_000_000;
const LABELS = { CLINICIAN: 'Dr', PATIENT: 'Pt', ATTENDANT: 'Nurse', OTHER: 'Visitor' };

/** A grouped session's marks record: the doctor's agent clock started at T, the patient's 30 ms later. */
const groupedMarks = (micId: string, speakerRole: string, startWallMs: number) => ({
  spans: [],
  audioSec: 60,
  clock: [{ audioSec: 0, wallMs: startWallMs, source: 'client' }],
  capture: { captureGroupId: GROUP, micId, speakerRole },
});

function world(marksBySession: Record<string, unknown>, dedupSetting?: unknown, labelsSetting: unknown = LABELS) {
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
    resolveEffective: vi.fn(async (key: string) => ({
      key,
      value:
        key === CONSULTATION_TRANSCRIPT_CROSS_MIC_DEDUP_KEY
          ? dedupSetting
          : key === CONSULTATION_SPEAKER_ROLE_DISPLAY_LABELS_KEY
            ? labelsSetting
            : undefined,
    })),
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

describe('TASK-1100 review B fix 3 — the declared role and the tenant labels on the record', () => {
  it('an UNGROUPED session’s create-time speakerRole beats the diarizer, under the tenant label', async () => {
    const w = world({ 'sess-solo': { spans: [], audioSec: 5, speakerRole: 'PATIENT' } });
    await w.ingest('sess-solo', [{ ...seg(0, 0, 900, 'hello'), speaker: 'Speaker 0' }]);
    const [stored] = w.segments();
    expect(stored.speaker).toBe('Pt');
    expect(stored.metaData).toMatchObject({ speakerRole: 'PATIENT' });
    for (const key of ['captureGroupId', 'micId', 'wallStartMs', 'levelDbfs']) expect(stored.metaData).not.toHaveProperty(key);
    expect(w.effectiveSettings.resolveEffective).toHaveBeenCalledWith(CONSULTATION_SPEAKER_ROLE_DISPLAY_LABELS_KEY, { tenantId: TENANT });
  });

  it('a grouped member is labelled with the tenant label, not the code default', async () => {
    const w = world({ 'sess-doc': groupedMarks('usb-left', 'CLINICIAN', T) });
    await w.ingest('sess-doc', [seg(0, 1_500, 3_250, 'How are you feeling', -17.4)]);
    expect(w.segments()[0].speaker).toBe('Dr');
  });

  it('a role declared by setMetadata (speaker_role) uses the tenant label too', async () => {
    const w = world({ 'sess-c': { spans: [{ from: 0, to: null, value: { speaker_role: 'ATTENDANT' } }], audioSec: 5 } });
    await w.ingest('sess-c', [{ ...seg(0, 0, 900, 'BP is 150 over 90'), speaker: 'Speaker 1' }]);
    expect(w.segments()[0].speaker).toBe('Nurse');
  });

  it('an unset tenant setting falls back to the default labels', async () => {
    const w = world({ 'sess-solo': { spans: [], audioSec: 5, speakerRole: 'ATTENDANT' } }, undefined, null);
    await w.ingest('sess-solo', [seg(0, 0, 900, 'hello')]);
    expect(w.segments()[0].speaker).toBe('Attendant');
  });

  it('no declared role: the labels are not resolved at all and the diarizer stands', async () => {
    const w = world({ 'sess-plain': { spans: [], audioSec: 5 } });
    await w.ingest('sess-plain', [{ ...seg(0, 0, 900, 'hello'), speaker: 'Speaker 0' }]);
    expect(w.segments()[0].speaker).toBe('Speaker 0');
    expect(w.effectiveSettings.resolveEffective).not.toHaveBeenCalledWith(CONSULTATION_SPEAKER_ROLE_DISPLAY_LABELS_KEY, expect.anything());
  });
});

describe('TASK-1100 review B fix 7 — cross-mic duplicates are marked in parallel, not one write at a time', () => {
  it('dispatches every crossMicDuplicateOf write before the first one settles', async () => {
    const w = world({ 'sess-doc': groupedMarks('usb-left', 'CLINICIAN', T), 'sess-pat': groupedMarks('usb-right', 'PATIENT', T) });
    const lines = ['Take the metformin twice a day', 'Check your sugar every morning', 'Come back in two weeks'];
    await w.ingest(
      'sess-doc',
      lines.map((text, i) => seg(i, i * 4_000, i * 4_000 + 3_000, text, -15)),
    );
    await w.ingest(
      'sess-pat',
      lines.map((text, i) => seg(i, i * 4_000, i * 4_000 + 2_950, text, -40)),
    );

    const pending: Array<() => void> = [];
    const realUpdate = w.contextItemRepository.update.getMockImplementation()!;
    w.contextItemRepository.update.mockImplementation((id: string, e: ContextItemEntity) => {
      if (!(e.metaData as Record<string, unknown> | undefined)?.crossMicDuplicateOf) return realUpdate(id, e);
      return new Promise((resolve) => pending.push(() => resolve(realUpdate(id, e))));
    });
    const final = w.service.onSessionFinal({ tenantId: TENANT, consultationId: CID, sttSessionId: 'sess-pat' });
    await vi.waitFor(() => expect(pending.length).toBeGreaterThan(0));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(pending).toHaveLength(3);
    pending.forEach((release) => release());
    await final;
    expect(w.segments().filter((s) => (s.metaData as Record<string, unknown>).crossMicDuplicateOf)).toHaveLength(3);
  });
});

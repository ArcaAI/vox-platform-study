/**
 * TASK-1079 round 9 (owner requirement) — the FULL_TRANSCRIPT item always sits in the LATEST
 * encounter, and every version carries a human-readable change note:
 *   v1 "Encounter 1 transcript", v2 "Append 2nd encounter transcript", v3 "Append 3rd encounter transcript".
 *
 * Repositories are in-memory doubles over REAL domain entities, so the setters (and their change
 * tracking) are the production ones.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConsultationStatus, ContextItemEntity, ContextItemType, ContextItemVersionEntity } from '@arcaai/domains';
import { TranscriptRecordService, transcriptChangeNote, ordinal } from '../transcript-record.service';

const TENANT = '01900000-0000-7000-8000-000000000001';
const CID = '01900000-0000-7000-8000-0000000000c1';

function world() {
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
  const jobs: Array<{ id: string; streamSessionId: string; metaData: Record<string, unknown>; tenantId: string }> = [];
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
  const service = new TranscriptRecordService(
    contextItemRepository as any,
    contextItemVersionRepository as any,
    consultationRepository as any,
    transcriptionJobRepository as any,
    { findByIdOrNull: vi.fn(async () => null), update: vi.fn() } as any,
    { emit: vi.fn() } as any,
    { get: vi.fn(() => undefined) } as any,
    undefined,
    undefined,
    { runInTransaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({ tx: true })) } as any,
    undefined,
  );

  /** One STT session in the given encounter: its segments, then its session final. */
  const session = async (encounterSeq: number, sid: string, texts: string[]) => {
    consultation.currentEncounterSeq = encounterSeq;
    jobs.push({ id: `job-${sid}`, streamSessionId: sid, metaData: { recordingOffsetMs: 0 }, tenantId: TENANT });
    await service.ingestSegments({
      tenantId: TENANT,
      consultationId: CID,
      sttSessionId: sid,
      audioOffsetMs: 0,
      segments: texts.map((text, i) => ({
        utteranceIndex: i,
        text,
        startMs: i * 1000,
        endMs: i * 1000 + 900,
        capturedAt: '2026-10-05T10:00:00.000Z',
      })),
    });
    return service.onSessionFinal({ tenantId: TENANT, consultationId: CID, sttSessionId: sid });
  };
  const full = () => contextItemRepository.findFullTranscript(CID);
  const versionsOf = (id: string) => versions.filter((v) => v.contextItemId === id).sort((a, b) => a.versionNumber - b.versionNumber);

  return { service, session, full, versionsOf, items };
}

const note = (v: ContextItemVersionEntity) => (v.metaData as Record<string, unknown> | undefined)?.changeNote;

describe('ordinal / transcriptChangeNote', () => {
  it('spells English ordinals', () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 101, 111].map(ordinal)).toEqual([
      '1st',
      '2nd',
      '3rd',
      '4th',
      '11th',
      '12th',
      '13th',
      '21st',
      '22nd',
      '23rd',
      '101st',
      '111th',
    ]);
  });

  it('names the first version, an appended encounter, more speech in the same encounter and a segment edit', () => {
    expect(transcriptChangeNote({ priorEncounterSeq: undefined, encounterSeq: 1 })).toBe('Encounter 1 transcript');
    expect(transcriptChangeNote({ priorEncounterSeq: 1, encounterSeq: 2 })).toBe('Append 2nd encounter transcript');
    expect(transcriptChangeNote({ priorEncounterSeq: 2, encounterSeq: 3 })).toBe('Append 3rd encounter transcript');
    expect(transcriptChangeNote({ priorEncounterSeq: 2, encounterSeq: 2 })).toBe('Update 2nd encounter transcript');
    expect(transcriptChangeNote({ priorEncounterSeq: 2, encounterSeq: 2, edited: { segmentSeq: 4, encounterSeq: 1 } })).toBe(
      'Edit 1st encounter transcript (segment 4)',
    );
  });
});

describe('FULL_TRANSCRIPT across encounters (TASK-1079 r9)', () => {
  let w: ReturnType<typeof world>;
  beforeEach(() => {
    w = world();
  });

  it('v1 is attributed to encounter 1 and noted "Encounter 1 transcript"', async () => {
    await w.session(1, 'stt-1', ['hello there']);
    const item = (await w.full())!;
    expect(item.encounterSeq).toBe(1);
    const [v1] = w.versionsOf(item.id);
    expect(v1.changeReason).toBe('stt_session_final');
    expect(note(v1)).toBe('Encounter 1 transcript');
  });

  it('moves to the latest encounter on each appended encounter, after that encounter`s segments, with ordinal change notes', async () => {
    await w.session(1, 'stt-1', ['hello there']);
    const firstOccurredAt = (await w.full())!.occurredAt!;

    await w.session(2, 'stt-2', ['follow up']);
    let item = (await w.full())!;
    expect(item.encounterSeq).toBe(2);
    const segmentsOf2 = [...w.items.values()].filter((e) => e.type === ContextItemType.TRANSCRIPT_SEGMENT && e.encounterSeq === 2);
    for (const segment of segmentsOf2) expect(item.occurredAt!.getTime()).toBeGreaterThanOrEqual(segment.occurredAt!.getTime());
    expect(item.occurredAt!.getTime()).toBeGreaterThanOrEqual(firstOccurredAt.getTime());

    await w.session(3, 'stt-3', ['third visit']);
    item = (await w.full())!;
    expect(item.encounterSeq).toBe(3);
    expect(w.versionsOf(item.id).map((v) => [v.versionNumber, note(v)])).toEqual([
      [1, 'Encounter 1 transcript'],
      [2, 'Append 2nd encounter transcript'],
      [3, 'Append 3rd encounter transcript'],
    ]);
  });

  it('a second session in the same encounter stays in that encounter and is noted as an update', async () => {
    await w.session(1, 'stt-1', ['hello there']);
    await w.session(2, 'stt-2', ['follow up']);
    const before = (await w.full())!.occurredAt!.getTime();
    await w.session(2, 'stt-2b', ['and one more thing']);
    const item = (await w.full())!;
    expect(item.encounterSeq).toBe(2);
    expect(item.occurredAt!.getTime()).toBeGreaterThanOrEqual(before);
    expect(note(w.versionsOf(item.id)[2])).toBe('Update 2nd encounter transcript');
  });

  it('a segment edit keeps the item where it is and names the edited segment', async () => {
    await w.session(1, 'stt-1', ['hello there']);
    await w.session(2, 'stt-2', ['follow up']);
    const before = (await w.full())!;
    const beforeAt = before.occurredAt!.getTime();
    const edited = [...w.items.values()].find((e) => e.type === ContextItemType.TRANSCRIPT_SEGMENT && e.encounterSeq === 1)!;
    edited.content = 'hello, there';
    edited.currentVersionNumber = 2;

    await w.service.onSegmentEdited(edited.id, 2, 'doctor-1');

    const item = (await w.full())!;
    expect(item.encounterSeq).toBe(2);
    expect(item.occurredAt!.getTime()).toBe(beforeAt);
    const v3 = w.versionsOf(item.id)[2];
    expect(v3.changeReason).toBe('segment_edit');
    expect(note(v3)).toBe(`Edit 1st encounter transcript (segment ${edited.segmentSeq})`);
  });
});

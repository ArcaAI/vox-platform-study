/**
 * TASK-1092 N2 (round 17) — an STT session's speech belongs to the encounter that OWNED the session,
 * never to whatever encounter the consultation has moved on to by the time the speech lands.
 *
 * Round 17 shape: encounter 1's session ran on a CPU-starved ASR; its segments (and its session
 * final) arrived after the re-visit `open` had appended encounter 2. They were stamped
 * `encounterSeq: 2` (`consultation.currentEncounterSeq`), so encounter 1 had no speech and encounter
 * 2's pending stop was completed — and announced — by encounter 1's final.
 *
 * The binding is the session job's `metaData.encounterSeq`, written at `start` (the lifecycle binds
 * it there) or, failing that, ONCE at the session's first ingest.
 */
import { describe, expect, it, vi } from 'vitest';
import { ConsultationProcessing, ConsultationStatus, ContextItemEntity, ContextItemType, ContextItemVersionEntity } from '@arcaai/domains';
import { ConsultationPipelineEvent } from '../../events';
import { TranscriptRecordService } from '../transcript-record.service';

const TENANT = '01900000-0000-7000-8000-000000000001';
const CID = '01900000-0000-7000-8000-0000000000c1';

function world() {
  const items = new Map<string, ContextItemEntity>();
  const versions: ContextItemVersionEntity[] = [];
  const consultation: Record<string, any> = {
    id: CID,
    tenantId: TENANT,
    status: ConsultationStatus.RECORDING,
    processing: ConsultationProcessing.IDLE,
    processingPrior: null,
    currentEncounterSeq: 1,
    segmentSeqHead: 0,
    recordingCursorMs: 0,
    version: 4,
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
    update: vi.fn(async (_id: string, j: any) => {
      const row = jobs.find((x) => x.id === j.id);
      if (row) row.metaData = { ...j.metaData };
      return j;
    }),
  };
  const redis = new Map<string, string>();
  const redisCache = {
    get: vi.fn(async (k: string) => redis.get(k) ?? null),
    setex: vi.fn(async (k: string, _t: number, v: string) => void redis.set(k, v)),
    exists: vi.fn(async (k: string) => redis.has(k)),
    del: vi.fn(async (k: string) => void redis.delete(k)),
    eval: vi.fn(async (_s: string, _n: number, key: string, value: string) => {
      if (redis.has(key)) return null;
      redis.set(key, String(value));
      return 'OK';
    }),
  };
  const eventEmitter = { emit: vi.fn() };
  const service = new TranscriptRecordService(
    contextItemRepository as any,
    contextItemVersionRepository as any,
    consultationRepository as any,
    transcriptionJobRepository as any,
    { findByIdOrNull: vi.fn(async () => null), update: vi.fn() } as any,
    eventEmitter as any,
    { get: vi.fn(() => undefined) } as any,
    undefined,
    redisCache as any,
    { runInTransaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({ tx: true })) } as any,
    undefined,
  );

  const job = (sid: string, metaData: Record<string, unknown>) => jobs.push({ id: `job-${sid}`, streamSessionId: sid, metaData, tenantId: TENANT });
  const ingest = (sid: string, from: number, texts: string[]) =>
    service.ingestSegments({
      tenantId: TENANT,
      consultationId: CID,
      sttSessionId: sid,
      audioOffsetMs: 0,
      segments: texts.map((text, i) => ({
        utteranceIndex: from + i,
        text,
        startMs: (from + i) * 1000,
        endMs: (from + i) * 1000 + 900,
        capturedAt: '2026-10-21T23:51:00.000Z',
      })),
    });
  const segments = () => [...items.values()].filter((e) => e.type === ContextItemType.TRANSCRIPT_SEGMENT);
  const encounterStopped = () =>
    eventEmitter.emit.mock.calls.filter(([name]) => name === ConsultationPipelineEvent.EncounterStopped).map(([, p]) => p.encounterSeq);
  return { service, consultation, jobs, job, ingest, segments, consultationRepository, encounterStopped, eventEmitter };
}

describe('TASK-1092 N2 — segments carry the encounter that owned the STT session', () => {
  it('late segments of an encounter-1 session land in encounter 1 after encounter 2 was appended', async () => {
    const w = world();
    w.job('stt-e1', { recordingOffsetMs: 0, encounterSeq: 1 });
    await w.ingest('stt-e1', 0, ['Good morning.']);

    // The re-visit `open` appends encounter 2 while encounter 1's ASR is still catching up.
    w.consultation.currentEncounterSeq = 2;
    await w.ingest('stt-e1', 1, ['Chest pain on the stairs for two weeks.', 'No pain at rest.']);

    expect(w.segments().map((s) => s.encounterSeq)).toEqual([1, 1, 1]);
  });

  it('a session job the start did not bind is bound ONCE, at its first ingest, and keeps that encounter', async () => {
    const w = world();
    w.job('stt-e1', { recordingOffsetMs: 0 });
    await w.ingest('stt-e1', 0, ['Good morning.']);
    expect(w.jobs[0]!.metaData.encounterSeq).toBe(1);

    w.consultation.currentEncounterSeq = 2;
    await w.ingest('stt-e1', 1, ['Late words of encounter 1.']);

    expect(w.segments().map((s) => s.encounterSeq)).toEqual([1, 1]);
  });

  it("a later encounter's own session still lands in that encounter", async () => {
    const w = world();
    w.consultation.currentEncounterSeq = 2;
    w.job('stt-e2', { recordingOffsetMs: 0, encounterSeq: 2 });
    await w.ingest('stt-e2', 0, ['Back for the results.']);
    expect(w.segments().map((s) => s.encounterSeq)).toEqual([2]);
  });
});

describe("TASK-1092 N2 — a late session final settles ITS encounter, not the consultation's current one", () => {
  it("encounter 1's late final does not complete encounter 2's pending stop", async () => {
    const w = world();
    w.job('stt-e1', { recordingOffsetMs: 0, encounterSeq: 1 });
    await w.ingest('stt-e1', 0, ['Good morning.']);
    // Encounter 2 has been stopped and is waiting for ITS OWN session final.
    Object.assign(w.consultation, {
      currentEncounterSeq: 2,
      status: ConsultationStatus.STOPPED,
      processing: ConsultationProcessing.FINALIZING_TRANSCRIPT,
    });

    await w.service.onSessionFinal({ tenantId: TENANT, consultationId: CID, sttSessionId: 'stt-e1' });

    expect(w.consultationRepository.setProcessing).not.toHaveBeenCalled();
    expect(w.encounterStopped()).toEqual([1]);
  });

  it('encounter 1 is announced stopped when its final lands while encounter 2 is recording', async () => {
    const w = world();
    w.job('stt-e1', { recordingOffsetMs: 0, encounterSeq: 1 });
    await w.ingest('stt-e1', 0, ['Good morning.']);
    w.consultation.currentEncounterSeq = 2; // RECORDING encounter 2

    await w.service.onSessionFinal({ tenantId: TENANT, consultationId: CID, sttSessionId: 'stt-e1' });

    expect(w.encounterStopped()).toEqual([1]);
  });

  it("the current encounter's own late final still completes its pending stop (unchanged)", async () => {
    const w = world();
    w.job('stt-e1', { recordingOffsetMs: 0, encounterSeq: 1 });
    await w.ingest('stt-e1', 0, ['Good morning.']);
    Object.assign(w.consultation, { status: ConsultationStatus.STOPPED, processing: ConsultationProcessing.FINALIZING_TRANSCRIPT });

    await w.service.onSessionFinal({ tenantId: TENANT, consultationId: CID, sttSessionId: 'stt-e1' });

    expect(w.consultationRepository.setProcessing).toHaveBeenCalledWith(CID, ConsultationProcessing.IDLE, { prior: null });
    expect(w.encounterStopped()).toEqual([1]);
  });
});

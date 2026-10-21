/**
 * TASK-1092 N2 (round 17) — the streaming session's aggregate transcript and its run record belong
 * to the encounter that owned the session (the job's `metaData.encounterSeq`), not to the encounter
 * the consultation has moved on to when a late final lands.
 */
import { describe, expect, it, vi } from 'vitest';
import { ContextItemEntity, ContextItemType } from '@arcaai/domains';
import { SttInternalService } from '../sttInternal.service';

const TENANT = '01900000-0000-7000-8000-000000000001';
const CID = '01900000-0000-7000-8000-0000000000c1';
const SID = 'stt-e1';

function build(job: Record<string, unknown> | null) {
  const items: ContextItemEntity[] = [];
  const jobRepository = {
    findById: vi.fn(async () => job),
    findByIdOrNull: vi.fn(async () => job),
    findAll: vi.fn(async () => (job ? [job] : [])),
    update: vi.fn(async (_id: string, j: unknown) => j),
  };
  const contextItemRepository = {
    findTranscripts: vi.fn(async () => items.filter((i) => i.type === ContextItemType.TRANSCRIPT)),
    create: vi.fn(async (e: ContextItemEntity) => {
      items.push(e);
      return e;
    }),
    update: vi.fn(async (_id: string, e: ContextItemEntity) => e),
    encryptContentIntoEntity: vi.fn(async () => undefined),
  };
  const record = { onSessionFinal: vi.fn(async () => ({ contextItemId: 'full-1', versionNumber: 2, segmentCount: 3 })) };
  const runs = { record: vi.fn(async () => undefined) };
  // Encounter 2 was appended while encounter 1's ASR was still catching up.
  const consultations = { findByIdOrNull: vi.fn(async () => ({ id: CID, tenantId: TENANT, currentEncounterSeq: 2 })) };
  const service = new SttInternalService(
    jobRepository as any,
    contextItemRepository as any,
    {} as any,
    {} as any,
    { emit: vi.fn() } as any,
    { get: vi.fn() } as any,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    record as any,
    undefined,
    runs as any,
    consultations as any,
  );
  return { service, items, runs };
}

describe('TASK-1092 N2 — late streaming finalize of an encounter-1 session', () => {
  it('stamps the aggregate transcript and the run record with the session encounter', async () => {
    const s = build({ id: 'job-e1', streamSessionId: SID, startedAt: new Date('2026-10-21T23:50:50Z'), metaData: { encounterSeq: 1 } });

    await s.service.createTranscript({ transcriptText: 'Good morning.', consultationId: CID, tenantId: TENANT, metadata: { sessionId: SID } } as any);

    expect(s.items).toHaveLength(1);
    expect(s.items[0]!.encounterSeq).toBe(1);
    expect(s.runs.record).toHaveBeenCalledWith(expect.objectContaining({ encounterSeq: 1 }));
  });

  it('an unbound session (no encounter on its job) keeps the current encounter, as before', async () => {
    const s = build({ id: 'job-x', streamSessionId: SID, startedAt: new Date('2026-10-21T23:50:50Z'), metaData: {} });

    await s.service.createTranscript({ transcriptText: 'Good morning.', consultationId: CID, tenantId: TENANT, metadata: { sessionId: SID } } as any);

    expect(s.items[0]!.encounterSeq).toBe(2);
    expect(s.runs.record).toHaveBeenCalledWith(expect.objectContaining({ encounterSeq: 2 }));
  });
});

describe('TASK-1092 N2 — the session recording part joins the session encounter', () => {
  it('a late-uploaded encounter-1 capture is filed under encounter 1', async () => {
    const appendRecordingPart = vi.fn(async () => ({ contextItemId: 'rec', versionNumber: 1, totalMs: 1000 }));
    const job = { id: 'job-e1', streamSessionId: SID, metaData: { encounterSeq: 1 } };
    const service = new SttInternalService(
      { findAll: vi.fn(async () => [job]) } as any,
      {} as any,
      {} as any,
      {} as any,
      { emit: vi.fn() } as any,
      { get: vi.fn() } as any,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { appendRecordingPart } as any,
      undefined,
      undefined,
      { findByIdOrNull: vi.fn(async () => ({ id: CID, tenantId: TENANT, currentEncounterSeq: 2 })) } as any,
    );

    await (service as any).appendRecordingPart(CID, 'audio-1', 'media-1', { durationMs: 1000, sttSessionId: SID });

    expect(appendRecordingPart).toHaveBeenCalledWith(expect.objectContaining({ encounterSeq: 1, sttSessionId: SID }));
  });
});

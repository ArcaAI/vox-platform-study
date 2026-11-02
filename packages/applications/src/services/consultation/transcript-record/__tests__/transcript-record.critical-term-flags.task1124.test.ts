/**
 * TASK-1124 AC-6 — a streaming segment persists its flags in `metaData`, positions and reasons only:
 * that column is plaintext JSON beside the encrypted content, so the span's words must not reach it.
 */
import { describe, expect, it, vi } from 'vitest';
import { ConsultationStatus, ContextItemEntity } from '@arcaai/domains';
import { TranscriptRecordService } from '../transcript-record.service';

/* eslint-disable @typescript-eslint/no-explicit-any */
const TENANT = '01900000-0000-7000-8000-000000000001';
const CID = '01900000-0000-7000-8000-0000000000c1';
const TEXT = 'now abouts 366kg';

async function ingested(segment: Record<string, unknown>): Promise<ContextItemEntity> {
  const saved: ContextItemEntity[] = [];
  const service = new TranscriptRecordService(
    {
      findAll: vi.fn(async () => []),
      createSegmentsBatch: vi.fn(async (entities: ContextItemEntity[]) => {
        saved.push(...entities);
        return { inserted: entities, duplicateKeys: [] };
      }),
      encryptContentIntoEntity: vi.fn(async () => undefined),
    } as any,
    { createMany: vi.fn(async () => ({ count: 1 })) } as any,
    {
      findByIdOrNull: vi.fn(async () => ({
        id: CID,
        tenantId: TENANT,
        status: ConsultationStatus.RECORDING,
        currentEncounterSeq: 1,
        segmentSeqHead: 0,
      })),
      touchActivity: vi.fn(async () => true),
      allocateSegmentSeqs: vi.fn(async () => ({ first: 1, last: 1 })),
    } as any,
    { findAll: vi.fn(async () => [{ id: 'job', streamSessionId: 's', metaData: { recordingOffsetMs: 0, encounterSeq: 1 } }]) } as any,
    {} as any,
    { emit: vi.fn() } as any,
    { get: vi.fn(() => undefined) } as any,
    undefined,
    undefined,
    { runInTransaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})) } as any,
  );
  await service.ingestSegments({
    tenantId: TENANT,
    consultationId: CID,
    sttSessionId: 's',
    audioOffsetMs: 0,
    segments: [{ utteranceIndex: 0, text: TEXT, startMs: 0, endMs: 900, capturedAt: '2026-11-01T09:00:00.000Z', ...segment }] as any,
  });
  return saved[0];
}

describe('TASK-1124 — ingest', () => {
  it('stores the flags, drops any span text, and leaves the content as sent', async () => {
    const item = await ingested({ criticalTermFlags: [{ kind: 'quantity_out_of_band', reason: 'weight_kg', start: 11, end: 16, text: '366kg' }] });
    expect((item.metaData as any).criticalTermFlags).toEqual([{ kind: 'quantity_out_of_band', reason: 'weight_kg', start: 11, end: 16 }]);
    expect(JSON.stringify(item.metaData)).not.toContain('366kg');
    expect(item.content).toBe(TEXT);
  });

  it('adds no key for a segment with no flags', async () => {
    expect((await ingested({ criticalTermFlags: [] })).metaData).not.toHaveProperty('criticalTermFlags');
    expect((await ingested({})).metaData).not.toHaveProperty('criticalTermFlags');
  });
});

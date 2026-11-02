/**
 * TASK-1124 AC-6 — the internal ingest DTOs declare the flags. The gateway validates with `whitelist`
 * + `forbidNonWhitelisted`, so an undeclared field refuses the WHOLE batch. The batch path keeps them
 * in the row's JSON metadata, positions and reasons only, because the text of that row is encrypted.
 */
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { describe, expect, it, vi } from 'vitest';
import { InternalIngestSegmentsRequest, CreateTranscriptRequest } from '../dto/internal.request';
import { TranscriptSegmentEntityMapper, TranscriptSegmentFactory } from '@arcaai/domains';
import { SttInternalService } from '../sttInternal.service';

const opts = { whitelist: true, forbidNonWhitelisted: true, forbidUnknownValues: true };
const FLAG = { kind: 'quantity_out_of_band', reason: 'weight_kg', start: 11, end: 16 };

const streamingBatch = (segment: Record<string, unknown>) =>
  plainToInstance(InternalIngestSegmentsRequest, {
    tenantId: '01900000-0000-7000-8000-000000000001',
    consultationId: '01900000-0000-7000-8000-0000000000c1',
    sttSessionId: 'stt-session-1',
    audioOffsetMs: 0,
    segments: [{ utteranceIndex: 0, text: 'now abouts 366kg', startMs: 0, endMs: 900, capturedAt: '2026-11-01T09:00:00.000Z', ...segment }],
  });

const batchTranscript = (segment: Record<string, unknown>) =>
  plainToInstance(CreateTranscriptRequest, {
    transcriptText: 'now abouts 366kg',
    jobId: '01900000-0000-7000-8000-000000000011',
    segments: [{ idx: 0, text: 'now abouts 366kg', ...segment }],
  });

describe('TASK-1124 — the streaming and batch ingest DTOs', () => {
  it('accept a segment with and without flags', async () => {
    expect(await validate(streamingBatch({}), opts)).toEqual([]);
    expect(await validate(streamingBatch({ criticalTermFlags: [FLAG] }), opts)).toEqual([]);
    expect(await validate(batchTranscript({ criticalTermFlags: [FLAG] }), opts)).toEqual([]);
  });

  it('refuse a span carried in the flag, or a malformed position', async () => {
    for (const bad of [
      { ...FLAG, text: '366kg' },
      { ...FLAG, start: -1 },
      { ...FLAG, end: 'x' },
      { reason: 'r', start: 0, end: 1 },
    ]) {
      expect(await validate(streamingBatch({ criticalTermFlags: [bad] }), opts)).not.toEqual([]);
      expect(await validate(batchTranscript({ criticalTermFlags: [bad] }), opts)).not.toEqual([]);
    }
  });
});

describe('TASK-1124 — a batch transcript keeps flags on its TranscriptSegment row', () => {
  const persisted = async (segments: Array<Record<string, unknown>>) => {
    const service = Object.create(SttInternalService.prototype) as Record<string, unknown>;
    const createMany = vi.fn(async () => ({ count: segments.length }));
    service.transcriptSegmentRepository = { createMany };
    await (service.persistTranscriptSegments as (i: unknown, d: unknown) => Promise<void>).call(
      service,
      { id: 'ctx-1', tenantId: 'tenant-1' },
      { transcriptText: 'now abouts 366kg knee pain', segments },
    );
    return (createMany.mock.calls[0] as unknown as [Array<{ idx: number; metaData?: unknown }>])[0];
  };

  it('stores the flags of the segment that earned them, positions and reasons only', async () => {
    const rows = await persisted([
      { idx: 0, text: 'now abouts 366kg', criticalTermFlags: [{ ...FLAG, text: '366kg' }] },
      { idx: 1, text: 'knee pain' },
    ]);
    expect(rows[0].metaData).toEqual({ criticalTermFlags: [FLAG] });
    expect(rows[1].metaData ?? null).toBeNull();
  });
});

describe('TASK-1124 — the flags survive to the persistence payload', () => {
  it('maps metaData onto the row', () => {
    const entity = TranscriptSegmentFactory.CreateTranscriptSegment({ tenantId: 't', contextItemId: 'c', idx: 0 });
    Object.assign(entity, { metaData: { criticalTermFlags: [FLAG] } });
    expect((new TranscriptSegmentEntityMapper().toPersistence(entity) as { metaData?: unknown }).metaData).toEqual({ criticalTermFlags: [FLAG] });
  });
});

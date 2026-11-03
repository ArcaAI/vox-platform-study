/**
 * TASK-1143 AC-7 — stored segments announce themselves in-process, state only, so the live monitor
 * can tell clients a silent session has resumed. No text ever rides on it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConsultationProcessing, ConsultationStatus } from '@arcaai/domains';
import { ConsultationPipelineEvent } from '../../events';
import { TranscriptRecordService } from '../transcript-record.service';

const TENANT = 'tenant-a';
const CID = 'c-1';
const TEXT = 'Patient reports chest pain';

const consultation = {
  id: CID,
  tenantId: TENANT,
  status: ConsultationStatus.RECORDING,
  processing: ConsultationProcessing.IDLE,
  processingReason: null,
  closedReason: null,
  currentEncounterSeq: 2,
  segmentSeqHead: 0,
  version: 4,
};

const contextItems = {
  findAll: vi.fn(),
  createSegmentsBatch: vi.fn(async (entities: unknown[]) => ({ inserted: entities, duplicateKeys: [] })),
};
const eventEmitter = { emit: vi.fn() };

function make() {
  return new TranscriptRecordService(
    contextItems as never,
    { createMany: vi.fn(async () => ({ count: 1 })) } as never,
    {
      findByIdOrNull: vi.fn(async () => consultation),
      touchActivity: vi.fn(async () => true),
      allocateSegmentSeqs: vi.fn(async (_id: string, count: number) => ({ first: 1, last: count })),
    } as never,
    { findAll: vi.fn(async () => [{ id: 'j-1', streamSessionId: 's-1', metaData: { encounterSeq: 1, offsetMs: 0 }, tenantId: TENANT }]), update: vi.fn() } as never,
    {} as never,
    eventEmitter as never,
    { get: vi.fn((key: string) => (key === 'tenantId' ? TENANT : undefined)) } as never,
  );
}

const announced = () => eventEmitter.emit.mock.calls.filter(([type]) => type === ConsultationPipelineEvent.SegmentsStored);
const segment = { utteranceIndex: 0, text: TEXT, startMs: 0, endMs: 1000, speaker: 'Dr Rao' };

beforeEach(() => {
  vi.clearAllMocks();
  contextItems.findAll.mockResolvedValue([]);
});

describe('ingestSegments', () => {
  it('announces stored segments with the consultation`s state', async () => {
    await make().ingestSegments({ tenantId: TENANT, consultationId: CID, sttSessionId: 's-1', segments: [segment] } as never);
    expect(announced()).toHaveLength(1);
    expect(announced()[0][1]).toEqual({
      consultationId: CID,
      tenantId: TENANT,
      timestamp: expect.any(String),
      status: 'RECORDING',
      processing: 'IDLE',
      processingReason: null,
      closedReason: null,
      encounterSeq: 2,
      version: 4,
    });
  });

  it('carries no text and no speaker', async () => {
    await make().ingestSegments({ tenantId: TENANT, consultationId: CID, sttSessionId: 's-1', segments: [segment] } as never);
    expect(JSON.stringify(announced())).not.toMatch(/chest pain|Dr Rao/);
  });

  it('stays quiet for an empty batch, which is a heartbeat', async () => {
    await make().ingestSegments({ tenantId: TENANT, consultationId: CID, sttSessionId: 's-1', segments: [] } as never);
    expect(announced()).toHaveLength(0);
  });

  it('stays quiet for a batch that was all duplicates: nothing new was stored', async () => {
    contextItems.findAll.mockResolvedValue([{ segmentKey: 's-1:0' }]);
    const result = await make().ingestSegments({ tenantId: TENANT, consultationId: CID, sttSessionId: 's-1', segments: [segment] } as never);
    expect(result.accepted).toBe(0);
    expect(announced()).toHaveLength(0);
  });

  it('stays quiet when the insert kept nothing', async () => {
    contextItems.createSegmentsBatch.mockResolvedValueOnce({ inserted: [], duplicateKeys: ['s-1:0'] });
    await make().ingestSegments({ tenantId: TENANT, consultationId: CID, sttSessionId: 's-1', segments: [segment] } as never);
    expect(announced()).toHaveLength(0);
  });

  it('keeps the ingest result when the announcement throws', async () => {
    eventEmitter.emit.mockImplementation((type: string) => {
      if (type === ConsultationPipelineEvent.SegmentsStored) throw new Error('listener failed');
      return true;
    });
    await expect(make().ingestSegments({ tenantId: TENANT, consultationId: CID, sttSessionId: 's-1', segments: [segment] } as never)).resolves.toMatchObject({ accepted: 1 });
    eventEmitter.emit.mockReset();
  });
});

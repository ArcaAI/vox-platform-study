/**
 * TASK-1143 — the read side of the session detail: named columns only (no ciphertext), named tenant,
 * one read each however many rows.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConsultationHistoryReadRepository } from '../consultation-history.read-repository';
import { ContextItemType, ResourceStatusType } from '../../enums';

const contextItem = { findMany: vi.fn() };
const transcriptionJob = { findMany: vi.fn() };
const transcriptSegment = { findMany: vi.fn() };
const repo = new ConsultationHistoryReadRepository({
  getDatabaseService: () => ({ contextItem, transcriptionJob, transcriptSegment }),
} as never);

beforeEach(() => vi.clearAllMocks());

const keysOfSelect = (mock: { findMany: ReturnType<typeof vi.fn> }) => Object.keys(mock.findMany.mock.calls[0][0].select);

describe('pageItems segmentSeqs', () => {
  it('narrows to the named segment numbers', async () => {
    contextItem.findMany.mockResolvedValue([]);
    await repo.pageItems({ tenantId: 't', consultationId: 'c', after: null, take: 10, types: [ContextItemType.TRANSCRIPT_SEGMENT], segmentSeqs: [7, 8] });
    expect(contextItem.findMany.mock.calls[0][0].where.AND).toContainEqual({ segmentSeq: { in: [7, 8] } });
  });
});

describe('listSessionBindings', () => {
  it('maps each session to the offset its newest job recorded, in one read', async () => {
    transcriptionJob.findMany.mockResolvedValue([
      { streamSessionId: 's1', metaData: { recordingOffsetMs: 4_500 } },
      { streamSessionId: 's1', metaData: { recordingOffsetMs: 1 } },
      { streamSessionId: 's2', metaData: {} },
    ]);
    const bindings = await repo.listSessionBindings('t', ['s1', 's2', 's1']);
    expect([...bindings]).toEqual([['s1', 4_500]]);
    expect(transcriptionJob.findMany).toHaveBeenCalledTimes(1);
    const args = transcriptionJob.findMany.mock.calls[0][0];
    expect(args.where).toEqual({ tenantId: 't', streamSessionId: { in: ['s1', 's2'] } });
    expect(args.orderBy).toEqual([{ createdAt: 'desc' }]);
    expect(keysOfSelect(transcriptionJob).sort()).toEqual(['metaData', 'streamSessionId']);
  });

  it('reads nothing for no sessions', async () => {
    expect((await repo.listSessionBindings('t', [])).size).toBe(0);
    expect(transcriptionJob.findMany).not.toHaveBeenCalled();
  });
});

describe('listSegmentAnchors', () => {
  it('reads timing without ciphertext, and takes capturedAt over occurredAt', async () => {
    const captured = new Date('2026-11-04T09:00:10Z');
    const occurred = new Date('2026-11-04T09:00:12Z');
    contextItem.findMany.mockResolvedValue([
      { t1Ms: 10_000, capturedAt: captured, occurredAt: occurred, metaData: { sttSessionId: 's1', criticalTermFlags: [{ kind: 'x' }] } },
      { t1Ms: 12_000, capturedAt: null, occurredAt: occurred, metaData: null },
    ]);
    const anchors = await repo.listSegmentAnchors('t', 'c', 100);
    expect(anchors).toEqual([
      { sttSessionId: 's1', t1Ms: 10_000, at: captured },
      { sttSessionId: null, t1Ms: 12_000, at: occurred },
    ]);
    const args = contextItem.findMany.mock.calls[0][0];
    expect(args.where).toEqual({ tenantId: 't', consultationId: 'c', type: ContextItemType.TRANSCRIPT_SEGMENT, resourceStatus: ResourceStatusType.ENABLED });
    expect(args.take).toBe(100);
    expect(keysOfSelect(contextItem).join()).not.toMatch(/encrypted|content/i);
  });
});

describe('listCitedTranscriptSegments', () => {
  it('reads only rows of this consultation and hands back the parent session', async () => {
    transcriptSegment.findMany.mockResolvedValue([
      { id: 'seg-1', idx: 0, t0Ms: 100, t1Ms: 900, speaker: 'doctor', charStart: 0, charEnd: 5, ContextItem: { metaData: { sttSessionId: 's1' } } },
      { id: 'seg-2', idx: 1, t0Ms: null, t1Ms: null, speaker: null, charStart: null, charEnd: null, ContextItem: { metaData: null } },
    ]);
    const rows = await repo.listCitedTranscriptSegments('t', 'c', ['seg-1', 'seg-2']);
    expect(rows).toEqual([
      { id: 'seg-1', idx: 0, t0Ms: 100, t1Ms: 900, speaker: 'doctor', charStart: 0, charEnd: 5, sttSessionId: 's1' },
      { id: 'seg-2', idx: 1, t0Ms: null, t1Ms: null, speaker: null, charStart: null, charEnd: null, sttSessionId: null },
    ]);
    expect(transcriptSegment.findMany).toHaveBeenCalledTimes(1);
    expect(transcriptSegment.findMany.mock.calls[0][0].where).toEqual({ tenantId: 't', id: { in: ['seg-1', 'seg-2'] }, ContextItem: { consultationId: 'c' } });
  });

  it('reads nothing for no ids', async () => {
    expect(await repo.listCitedTranscriptSegments('t', 'c', [])).toEqual([]);
    expect(transcriptSegment.findMany).not.toHaveBeenCalled();
  });
});

/**
 * TASK-1124 AC-7, AC-9 — the service read: tenant and note checks, only what the note cites is
 * decrypted, an edited segment loses its flags, and the audit carries counts with no words.
 * Strings are synthetic (TASK-1118 scripts).
 */
import { NotFoundException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ContextItemType } from '@arcaai/domains';
import { ConsultationHistoryService } from '../consultation-history.service';

const TENANT = 'tenant-a';
const CID = 'cons-1';
const clsStore: Record<string, unknown> = {};
const cls = { get: vi.fn((key: string) => clsStore[key]), set: vi.fn() };
const events = { emit: vi.fn() };
const consultations = { findByIdOrNull: vi.fn() };
const contextItems = { findByIdOrNull: vi.fn(), findSegments: vi.fn() };
const reads = { findItem: vi.fn(), readContents: vi.fn() };
const summaryMetas = { findByContextItem: vi.fn(), decryptFieldsFromEntity: vi.fn() };
const secrets = { encrypt: vi.fn(), decrypt: vi.fn() };

const NOTE = 'Weight 366kg [S1 E1].\nNo change.';
const FLAG = { kind: 'quantity_out_of_band', reason: 'weight_kg', start: 11, end: 16 };
const segment = (id: string, segmentSeq: number, over: object = {}) => ({
  id,
  segmentSeq,
  currentVersionNumber: 1,
  metaData: { criticalTermFlags: [FLAG] },
  ...over,
});

const service = () =>
  new ConsultationHistoryService(
    consultations as never,
    {} as never,
    {} as never,
    contextItems as never,
    {} as never,
    reads as never,
    events as never,
    cls as never,
    { findAll: vi.fn(async () => []) } as never,
    undefined,
    undefined,
    undefined,
    undefined,
    summaryMetas as never,
    secrets as never,
  );
const read = () => service().getNoteCriticalTermFlags(CID, 'note-1', { admin: false });

beforeEach(() => {
  vi.clearAllMocks();
  clsStore.tenantId = TENANT;
  clsStore.user = { id: 'doctor-1', roles: ['DOCTOR'] };
  consultations.findByIdOrNull.mockResolvedValue({ id: CID, tenantId: TENANT });
  reads.findItem.mockResolvedValue({ id: 'note-1', consultationId: CID, type: ContextItemType.RAW_SUMMARY, currentVersionNumber: 1 });
  reads.readContents.mockImplementation(
    async (_tenant: string, ids: string[]) => new Map(ids.map((id) => [id, id === 'note-1' ? NOTE : 'now abouts 366kg'])),
  );
  summaryMetas.findByContextItem.mockResolvedValue(null);
  contextItems.findSegments.mockResolvedValue([]);
});

describe('TASK-1124 — getNoteCriticalTermFlags', () => {
  it('ties a cited flag to its line, and decrypts only the segments the note cites', async () => {
    contextItems.findSegments.mockResolvedValue([
      segment('seg-1', 1),
      segment('seg-2', 2),
      { id: 'seg-3', segmentSeq: 3, currentVersionNumber: 1, metaData: {} },
    ]);
    const out = await read();
    expect(out.lines).toEqual([
      {
        lineIndex: 0,
        line: 'Weight 366kg [S1 E1].',
        flags: [{ source: 'transcript', kind: 'quantity_out_of_band', reason: 'weight_kg', text: '366kg', label: 'S1' }],
      },
    ]);
    expect(out.counts).toEqual({ flaggedLines: 1, flags: 1, transcriptFlags: 2 });
    const asked = reads.readContents.mock.calls.flatMap(([, ids]) => ids);
    expect(asked).toContain('seg-1');
    expect(asked).not.toContain('seg-2');
    expect(asked).not.toContain('seg-3');
  });

  it('drops the flags of a segment the clinician edited', async () => {
    contextItems.findSegments.mockResolvedValue([segment('seg-1', 1, { currentVersionNumber: 2 })]);
    const out = await read();
    expect(out.lines).toEqual([]);
    expect(out.counts.transcriptFlags).toBe(0);
  });

  it('reads the side flags from the encrypted report', async () => {
    summaryMetas.findByContextItem.mockResolvedValue({ id: 'm', encryptedCoverageReport: Buffer.from('x') });
    summaryMetas.decryptFieldsFromEntity.mockResolvedValue({
      coverageReport: {
        lateralityFlags: [{ kind: 'laterality_conflict', reason: 'cited_segments_say_right', start: 0, end: 6, text: 'Weight', labels: ['S1'] }],
      },
    });
    expect((await read()).lines[0].flags[0]).toMatchObject({ source: 'laterality', label: 'S1' });
  });

  it('with no flags anywhere, answers an empty list', async () => {
    await expect(read()).resolves.toMatchObject({ available: true, lines: [], counts: { flaggedLines: 0, flags: 0, transcriptFlags: 0 } });
  });

  it('audits counts, never the flagged words', async () => {
    contextItems.findSegments.mockResolvedValue([segment('seg-1', 1)]);
    await read();
    const emitted = JSON.stringify(events.emit.mock.calls);
    expect(emitted).toContain('note_critical_term_flags');
    expect(emitted).not.toContain('366kg');
  });

  it("another tenant's consultation, another consultation's item, and a non-note are 404", async () => {
    reads.findItem.mockResolvedValue({ id: 'note-1', consultationId: CID, type: ContextItemType.CASE_NOTE, currentVersionNumber: 1 });
    await expect(read()).rejects.toBeInstanceOf(NotFoundException);
    reads.findItem.mockResolvedValue({ id: 'note-1', consultationId: 'other', type: ContextItemType.RAW_SUMMARY, currentVersionNumber: 1 });
    await expect(read()).rejects.toBeInstanceOf(NotFoundException);
    consultations.findByIdOrNull.mockResolvedValue({ id: CID, tenantId: 'tenant-b' });
    await expect(read()).rejects.toBeInstanceOf(NotFoundException);
    expect(contextItems.findSegments).not.toHaveBeenCalled();
  });
});

/**
 * TASK-1092 N7 — a history `item` entry carries its item's `metadata.subType`.
 *
 * HOPE files the live-note snapshot as a PRE_SUMMARY item (`_metadata.subType = 'LIVE_SOAP_SNAPSHOT'`).
 * The ALaaS reopen path reads the latest PRE_SUMMARY from the history feed and skips the snapshot by
 * `item.metadata?.subType === 'LIVE_SOAP_SNAPSHOT'` (X11) — but the entries carried no metadata, so
 * the filter never matched and the live snapshot was sent as the pre-summary. An entry now carries
 * `metadata: { subType }` when the item's metadata names one; nothing else of the metadata is served.
 *
 * Same harness as consultation-history.service.task1045.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ContextItemSource, ContextItemType } from '@arcaai/domains';
import type { ActivityItemEntry } from '@arcaai/types';
import { ConsultationHistoryService } from '../consultation-history.service';
import type { HistoryItemRow, HistoryVersionMetaRow } from '../IConsultationHistoryService';

const TENANT = 'tenant-a';
const CID = 'cons-1';
const SUPER_ADMIN = { id: 'sadmin-1', roles: ['SUPER_ADMIN'] };
const DOCTOR = { id: 'doctor-1', roles: ['DOCTOR'] };

const clsStore: Record<string, unknown> = {};
const cls = { get: vi.fn((key: string) => clsStore[key]), set: vi.fn() };
const events = { emit: vi.fn() };
const roleAssignments = { findAll: vi.fn(async () => [] as unknown[]) };

const consultations = { findByIdOrNull: vi.fn() };
const encounters = { findByConsultation: vi.fn() };
const approvals = { findByConsultation: vi.fn() };
const contextItems = { findEncounterArtifact: vi.fn() };
const versions = { getVersion: vi.fn() };
const reads = {
  pageItems: vi.fn(),
  listVersionMeta: vi.fn(),
  readContents: vi.fn(),
  findItem: vi.fn(),
  countEditedItems: vi.fn(),
  listLifecycleEvents: vi.fn(),
};
const feedback = { listForActivity: vi.fn() };
const runs = { findProducerOf: vi.fn(), listForConsultation: vi.fn() };

let rows: HistoryItemRow[] = [];
let metas: HistoryVersionMetaRow[] = [];

const t = (sec: number) => new Date(Date.UTC(2026, 9, 5, 9, 0, sec));

function row(id: string, sec: number, type: ContextItemType, extra: Partial<HistoryItemRow> = {}): HistoryItemRow {
  return {
    id,
    type,
    source: ContextItemSource.USER,
    encounterSeq: 1,
    segmentSeq: null,
    speaker: null,
    t0Ms: null,
    t1Ms: null,
    occurredAt: t(sec),
    currentVersionNumber: 1,
    mediaId: null,
    createdBy: 'doctor-1',
    createdAt: t(sec),
    ...extra,
  };
}

function seg(id: string, sec: number, seq: number, encounterSeq = 1, extra: Partial<HistoryItemRow> = {}): HistoryItemRow {
  return row(id, sec, ContextItemType.TRANSCRIPT_SEGMENT, {
    source: ContextItemSource.TRANSCRIPTION,
    encounterSeq,
    segmentSeq: seq,
    speaker: seq % 2 ? 'doctor' : 'patient',
    t0Ms: seq * 1000,
    t1Ms: seq * 1000 + 900,
    ...extra,
  });
}

/** A keyset-honouring fake of the read repository's page query. */
function pageFake(input: {
  after: { at: Date; id: string } | null;
  take: number;
  types?: ContextItemType[];
  encounterSeq?: number;
}): HistoryItemRow[] {
  const sorted = [...rows].sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return sorted
    .filter((r) => !input.types || input.types.includes(r.type))
    .filter((r) => input.encounterSeq === undefined || r.encounterSeq === input.encounterSeq)
    .filter((r) => {
      if (!input.after) return true;
      const d = r.occurredAt.getTime() - input.after.at.getTime();
      return d > 0 || (d === 0 && r.id > input.after.id);
    })
    .slice(0, input.take);
}

function makeService(opts: { feedback?: boolean; runs?: boolean } = {}): ConsultationHistoryService {
  return new ConsultationHistoryService(
    consultations as never,
    encounters as never,
    approvals as never,
    contextItems as never,
    versions as never,
    reads as never,
    events as never,
    cls as never,
    roleAssignments as never,
    opts.feedback === false ? undefined : (feedback as never),
    opts.runs === false ? undefined : (runs as never),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  for (const key of Object.keys(clsStore)) delete clsStore[key];
  clsStore.tenantId = TENANT;
  clsStore.user = SUPER_ADMIN;
  rows = [];
  metas = [];
  consultations.findByIdOrNull.mockResolvedValue({
    id: CID,
    tenantId: TENANT,
    status: 'STOPPED',
    processing: 'IDLE',
    processingReason: null,
    closedAt: null,
  });
  encounters.findByConsultation.mockResolvedValue([]);
  approvals.findByConsultation.mockResolvedValue([]);
  reads.pageItems.mockImplementation(async (input: Parameters<typeof pageFake>[0]) => pageFake(input));
  reads.listVersionMeta.mockImplementation(async (_tenant: string, ids: string[]) => metas.filter((m) => ids.includes(m.contextItemId)));
  reads.readContents.mockImplementation(async (_tenant: string, ids: string[]) => new Map(ids.map((id) => [id, `text of ${id}`])));
  reads.countEditedItems.mockResolvedValue(0);
  reads.listLifecycleEvents.mockResolvedValue([]);
  feedback.listForActivity.mockResolvedValue({ items: [], nextCursor: null });
  runs.findProducerOf.mockResolvedValue(null);
  runs.listForConsultation.mockResolvedValue([]);
});


function itemEntries(page: { items: unknown[] }): ActivityItemEntry[] {
  return page.items.filter((e): e is ActivityItemEntry => (e as ActivityItemEntry).entryType === 'item');
}

describe('ConsultationHistoryService — item metadata (TASK-1092 N7)', () => {
  it('carries metadata.subType, so the live-note snapshot can be told from a pre-summary', async () => {
    rows = [
      row('pre-1', 1, ContextItemType.PRE_SUMMARY, { metaData: { subType: 'LIVE_SOAP_SNAPSHOT', snapshotId: 's-1', sections: ['x'] } }),
      row('pre-2', 2, ContextItemType.PRE_SUMMARY, { metaData: { dnaWritingStyleId: 'dna-1' } }),
      row('note-1', 3, ContextItemType.SUMMARY),
    ];
    clsStore.user = DOCTOR;
    const items = itemEntries(await makeService().getActivity(CID, {}, { admin: false }));

    const byId = new Map(items.map((e) => [e.id, e]));
    expect(byId.get('pre-1')?.metadata).toEqual({ subType: 'LIVE_SOAP_SNAPSHOT' });
    expect(byId.get('pre-2')?.metadata).toBeUndefined();
    expect(byId.get('note-1')?.metadata).toBeUndefined();
  });

  it('serves the same field on the admin plane, and ignores a non-string subType', async () => {
    rows = [
      row('pre-1', 1, ContextItemType.PRE_SUMMARY, { metaData: { subType: 'LIVE_SOAP_SNAPSHOT' } }),
      row('pre-2', 2, ContextItemType.PRE_SUMMARY, { metaData: { subType: 7 } }),
      row('pre-3', 3, ContextItemType.PRE_SUMMARY, { metaData: null }),
    ];
    const items = itemEntries(await makeService().getActivity(CID, {}, { admin: true }));
    expect(items.map((e) => e.metadata)).toEqual([{ subType: 'LIVE_SOAP_SNAPSHOT' }, undefined, undefined]);
  });
});

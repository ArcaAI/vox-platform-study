/**
 * The activity page never lists an item whose body it did not decrypt.
 *
 * A page decrypts at most `HISTORY_DECRYPT_CAP_PER_PAGE` bodies (latest versions + up to three
 * run-preview segments per run). A long consultation used to exhaust that budget mid-page, so the
 * last encounter's NOTE came back with no `content` key at all — indistinguishable from an empty
 * note. The page now ENDS where the budget ends and hands back a cursor, so every entry it lists
 * carries its body and the next page continues where it stopped.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ContextItemSource, ContextItemType } from '@arcaai/domains';
import type { ActivityEntry, ActivityItemEntry, ActivitySegmentRunEntry } from '@arcaai/types';
import { ConsultationHistoryService, HISTORY_DECRYPT_CAP_PER_PAGE } from '../consultation-history.service';
import type { HistoryItemRow } from '../IConsultationHistoryService';

const TENANT = 'tenant-a';
const CID = 'cons-1';

const clsStore: Record<string, unknown> = {};
const cls = { get: vi.fn((key: string) => clsStore[key]), set: vi.fn() };
const events = { emit: vi.fn() };
const consultations = { findByIdOrNull: vi.fn() };
const encounters = { findByConsultation: vi.fn() };
const approvals = { findByConsultation: vi.fn() };
const reads = {
  pageItems: vi.fn(),
  listVersionMeta: vi.fn(),
  readContents: vi.fn(),
  findItem: vi.fn(),
  countEditedItems: vi.fn(),
  listLifecycleEvents: vi.fn(),
};

let rows: HistoryItemRow[] = [];
const t = (sec: number) => new Date(Date.UTC(2026, 9, 13, 9, 0, 0) + sec * 1000);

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
    createdBy: 'svc',
    createdAt: t(sec),
    ...extra,
  };
}

function pageFake(input: { after: { at: Date; id: string } | null; take: number; types?: ContextItemType[] }): HistoryItemRow[] {
  const sorted = [...rows].sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return sorted
    .filter((r) => !input.types || input.types.includes(r.type))
    .filter((r) => {
      if (!input.after) return true;
      const d = r.occurredAt.getTime() - input.after.at.getTime();
      return d > 0 || (d === 0 && r.id > input.after.id);
    })
    .slice(0, input.take);
}

function makeService(): ConsultationHistoryService {
  return new ConsultationHistoryService(
    consultations as never,
    encounters as never,
    approvals as never,
    {} as never,
    {} as never,
    reads as never,
    events as never,
    cls as never,
  );
}

/** A consultation shaped like the three-encounter live run: case notes, runs, then late NOTEs. */
function longConsultation(): void {
  let sec = 0;
  let seq = 0;
  const id = (prefix: string) => `${prefix}-${String(sec).padStart(4, '0')}`;
  for (let i = 0; i < 12; i += 1) rows.push(row(id('cn'), (sec += 1), ContextItemType.CASE_NOTE));
  for (let encounter = 1; encounter <= 3; encounter += 1) {
    for (let run = 0; run < 3; run += 1) {
      for (let s = 0; s < 4; s += 1) {
        seq += 1;
        rows.push(
          row(id('seg'), (sec += 1), ContextItemType.TRANSCRIPT_SEGMENT, {
            source: ContextItemSource.TRANSCRIPTION,
            encounterSeq: encounter,
            segmentSeq: seq,
            t0Ms: seq * 1000,
            t1Ms: seq * 1000 + 900,
          }),
        );
      }
      rows.push(row(id('pre'), (sec += 1), ContextItemType.PRE_SUMMARY, { source: ContextItemSource.AI, encounterSeq: encounter }));
    }
    rows.push(row(id('note'), (sec += 1), ContextItemType.RAW_SUMMARY, { source: ContextItemSource.AI, encounterSeq: encounter }));
  }
}

const isItem = (entry: ActivityEntry): entry is ActivityItemEntry => entry.entryType === 'item';
const isRun = (entry: ActivityEntry): entry is ActivitySegmentRunEntry => entry.entryType === 'segment_run';

beforeEach(() => {
  vi.clearAllMocks();
  for (const key of Object.keys(clsStore)) delete clsStore[key];
  clsStore.tenantId = TENANT;
  clsStore.user = { id: 'sadmin-1', roles: ['SUPER_ADMIN'] };
  rows = [];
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
  reads.listVersionMeta.mockResolvedValue([]);
  reads.readContents.mockImplementation(async (_tenant: string, ids: string[]) => new Map(ids.map((id) => [id, `text of ${id}`])));
  reads.countEditedItems.mockResolvedValue(0);
  reads.listLifecycleEvents.mockResolvedValue([]);
});

describe('ConsultationHistoryService — the decrypt budget ends the page, never an entry body', () => {
  it('every item listed on a full page carries its content, and a run its preview', async () => {
    longConsultation();
    const page = await makeService().getActivity(CID, { limit: 100 }, { admin: false });

    expect(page.hasMore).toBe(true);
    expect(page.nextCursor).not.toBeNull();
    const decrypted = reads.readContents.mock.calls.flatMap((call) => call[1] as string[]);
    expect(decrypted.length).toBeLessThanOrEqual(HISTORY_DECRYPT_CAP_PER_PAGE);
    for (const entry of page.items) {
      if (isItem(entry)) expect(entry.latestVersion.content, entry.id).toBe(`text of ${entry.id}`);
      if (isRun(entry)) expect(entry.preview, entry.runId).not.toBe('');
    }
  });

  it('walking the cursor reaches every NOTE with its content', async () => {
    longConsultation();
    const service = makeService();
    const notes: ActivityItemEntry[] = [];
    let cursor: string | undefined;
    for (let guard = 0; guard < 10; guard += 1) {
      const page = await service.getActivity(CID, { limit: 100, ...(cursor ? { cursor } : {}) }, { admin: false });
      notes.push(...page.items.filter(isItem).filter((entry) => entry.kind === 'NOTE'));
      if (!page.hasMore || !page.nextCursor) break;
      cursor = page.nextCursor;
    }
    expect(notes.map((note) => note.encounterSeq)).toEqual([1, 2, 3]);
    for (const note of notes) expect(note.latestVersion.content).toBe(`text of ${note.id}`);
  });

  it('a page that fits the budget is unchanged: everything in one page, no cursor', async () => {
    rows = [row('cn-1', 1, ContextItemType.CASE_NOTE), row('note-1', 2, ContextItemType.RAW_SUMMARY, { source: ContextItemSource.AI })];
    const page = await makeService().getActivity(CID, { limit: 100 }, { admin: false });
    expect(page.hasMore).toBe(false);
    expect(page.items.filter(isItem).map((entry) => entry.latestVersion.content)).toEqual(['text of cn-1', 'text of note-1']);
  });
});

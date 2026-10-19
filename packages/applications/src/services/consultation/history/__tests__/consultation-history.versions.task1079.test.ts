/**
 * TASK-1079 lane B1 — the consultation history read side, console defects D-2 / D-3 / D-4 / OD-6.
 *
 *  - `aiRuns` admits AI-sourced items only: ASR output (source TRANSCRIPTION, transcript segments,
 *    the full transcript, the recording) is not an AI run (owner OD-2);
 *  - an item's CURRENT version never 404s: with no version row for it, the item itself is served as
 *    a synthesized current version (`synthesized: true`), and `listItemVersions` lists that one;
 *  - a missing version row never reads as `changeSource: 'unknown'` — it is derived from the item;
 *  - the single-version read is tenant-scoped like the version listing (404-over-403);
 *  - version authors carry a display name (`changedByName`): the user's name, a service account's
 *    display name, `System` for platform writes, null when unresolvable (owner OD-6).
 */
import { NotFoundException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ContextItemSource, ContextItemType } from '@arcaai/domains';
import type { ActivityItemEntry } from '@arcaai/types';
import { ConsultationHistoryService } from '../consultation-history.service';
import type { HistoryItemRow, HistoryVersionMetaRow } from '../IConsultationHistoryService';

const TENANT = 'tenant-a';
const CID = 'cons-1';
const SUPER_ADMIN = { id: 'sadmin-1', roles: ['SUPER_ADMIN'] };
const DOCTOR_ID = '01900000-0000-7000-8000-000000000001';
const SVC_ID = '01900000-0000-7000-8000-0000000000aa';
const SYSTEM_USER_ID = '60000000-0000-0000-0000-000000000000';

const clsStore: Record<string, unknown> = {};
const cls = { get: vi.fn((key: string) => clsStore[key]), set: vi.fn() };
const events = { emit: vi.fn() };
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
  resolveActorNames: vi.fn(),
};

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
    createdBy: DOCTOR_ID,
    createdAt: t(sec),
    ...extra,
  };
}

function makeService(): ConsultationHistoryService {
  return new ConsultationHistoryService(
    consultations as never,
    encounters as never,
    approvals as never,
    contextItems as never,
    versions as never,
    reads as never,
    events as never,
    cls as never,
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
  reads.pageItems.mockImplementation(async (input: { types?: ContextItemType[]; sources?: string[] }) =>
    rows.filter((r) => (!input.types || input.types.includes(r.type)) && (!input.sources || input.sources.includes(String(r.source)))),
  );
  reads.listVersionMeta.mockImplementation(async (_tenant: string, ids: string[]) => metas.filter((m) => ids.includes(m.contextItemId)));
  reads.readContents.mockImplementation(async (_tenant: string, ids: string[]) => new Map(ids.map((id) => [id, `text of ${id}`])));
  reads.countEditedItems.mockResolvedValue(0);
  reads.listLifecycleEvents.mockResolvedValue([]);
  reads.resolveActorNames.mockImplementation(
    async (ids: string[]) =>
      new Map(
        ids.flatMap((id) =>
          id === DOCTOR_ID ? [[id, 'Asha Menon'] as const] : id === SVC_ID ? [[id, 'ALaaS bridge (service account)'] as const] : [],
        ),
      ),
  );
  versions.getVersion.mockResolvedValue(null);
});

describe('D-2 — the aiRuns filter is AI output only', () => {
  it('reads AI-sourced items only and never transcript segments, the full transcript or the recording', async () => {
    rows = [
      row('seg-1', 1, ContextItemType.TRANSCRIPT_SEGMENT, { source: ContextItemSource.TRANSCRIPTION, segmentSeq: 1 }),
      row('ft-1', 2, ContextItemType.FULL_TRANSCRIPT, { source: ContextItemSource.TRANSCRIPTION }),
      row('pre-1', 3, ContextItemType.PRE_SUMMARY, { source: ContextItemSource.AI }),
      row('note-1', 4, ContextItemType.RAW_SUMMARY, { source: ContextItemSource.AI }),
    ];
    const page = await makeService().getActivity(CID, { aiRuns: true }, { admin: true });

    const input = reads.pageItems.mock.calls[0][0] as { sources: string[]; types: ContextItemType[] };
    expect(input.sources).toEqual([ContextItemSource.AI]);
    expect(input.types).not.toContain(ContextItemType.TRANSCRIPT_SEGMENT);
    expect(input.types).not.toContain(ContextItemType.FULL_TRANSCRIPT);
    expect(input.types).not.toContain(ContextItemType.AUDIO_RECORDING);
    expect(page.items.map((e) => (e.entryType === 'item' ? e.id : e.entryType))).toEqual(['pre-1', 'note-1']);
  });

  it('without aiRuns the transcript is still listed', async () => {
    rows = [row('seg-1', 1, ContextItemType.TRANSCRIPT_SEGMENT, { source: ContextItemSource.TRANSCRIPTION, segmentSeq: 1 })];
    const page = await makeService().getActivity(CID, {}, { admin: true });
    expect(page.items.map((e) => e.entryType)).toEqual(['segment_run']);
    expect((reads.pageItems.mock.calls[0][0] as { sources?: string[] }).sources).toBeUndefined();
  });
});

describe('D-4 — a missing version row derives changeSource from the item', () => {
  it.each([
    [ContextItemSource.AI, ContextItemType.PRE_SUMMARY, 'ai_generated'],
    [ContextItemSource.TRANSCRIPTION, ContextItemType.FULL_TRANSCRIPT, 'transcription'],
    [ContextItemSource.USER, ContextItemType.CASE_NOTE, 'initial'],
  ])('source %s → %s', async (source, type, expected) => {
    rows = [row('item-1', 1, type, { source })];
    const page = await makeService().getActivity(CID, { grouping: 'none' }, { admin: true });
    const item = page.items[0] as ActivityItemEntry;
    expect(item.latestVersion.changeSource).toBe(expected);
    expect(JSON.stringify(page.items)).not.toContain('unknown');
  });

  it('a recorded version keeps its own changeSource', async () => {
    rows = [row('note-1', 1, ContextItemType.RAW_SUMMARY, { source: ContextItemSource.AI })];
    metas = [
      { contextItemId: 'note-1', versionNumber: 1, changeSource: 'ai_model', changedBy: 'system', changeReason: 'ai_draft_v1', createdAt: t(1) },
    ];
    const page = await makeService().getActivity(CID, {}, { admin: true });
    expect((page.items[0] as ActivityItemEntry).latestVersion.changeSource).toBe('ai_model');
  });
});

describe('OD-6 — version authors carry a display name', () => {
  it('the feed`s latest version names its author: a user, System for platform writes', async () => {
    rows = [
      row('case-1', 1, ContextItemType.CASE_NOTE),
      row('note-1', 2, ContextItemType.RAW_SUMMARY, { source: ContextItemSource.AI, createdBy: SYSTEM_USER_ID }),
      row('pre-1', 3, ContextItemType.PRE_SUMMARY, { source: ContextItemSource.AI }),
    ];
    metas = [{ contextItemId: 'pre-1', versionNumber: 1, changeSource: 'ai_model', changedBy: 'system', changeReason: null, createdAt: t(3) }];
    const page = await makeService().getActivity(CID, {}, { admin: true });
    const byId = new Map(page.items.map((e) => [(e as ActivityItemEntry).id, (e as ActivityItemEntry).latestVersion]));
    expect(byId.get('case-1')).toMatchObject({ changedBy: DOCTOR_ID, changedByName: 'Asha Menon' });
    expect(byId.get('note-1')).toMatchObject({ changedBy: SYSTEM_USER_ID, changedByName: 'System' });
    expect(byId.get('pre-1')).toMatchObject({ changedBy: 'system', changedByName: 'System' });
    // One batched lookup for the page, never one per item; platform markers are not looked up.
    expect(reads.resolveActorNames).toHaveBeenCalledTimes(1);
    expect(reads.resolveActorNames.mock.calls[0][0]).toEqual([DOCTOR_ID]);
  });

  it('the version list names each author; an unresolvable id stays null', async () => {
    reads.findItem.mockResolvedValue({
      id: 'note-1',
      consultationId: CID,
      type: ContextItemType.MODIFIED_SUMMARY,
      currentVersionNumber: 3,
      source: ContextItemSource.USER,
      createdBy: DOCTOR_ID,
      createdAt: t(1),
    });
    metas = [
      { contextItemId: 'note-1', versionNumber: 1, changeSource: 'ai_model', changedBy: 'system', changeReason: null, createdAt: t(1) },
      { contextItemId: 'note-1', versionNumber: 2, changeSource: 'manual', changedBy: SVC_ID, changeReason: null, createdAt: t(2) },
      {
        contextItemId: 'note-1',
        versionNumber: 3,
        changeSource: 'manual',
        changedBy: '01900000-0000-7000-8000-0000000000ff',
        changeReason: null,
        createdAt: t(3),
      },
    ];
    const list = await makeService().listItemVersions(CID, 'note-1', { admin: true });
    expect(list.map((v) => [v.versionNumber, v.changedByName])).toEqual([
      [3, null],
      [2, 'ALaaS bridge (service account)'],
      [1, 'System'],
    ]);
  });

  it('a failed name lookup never fails the read', async () => {
    reads.resolveActorNames.mockRejectedValue(new Error('db down'));
    rows = [row('case-1', 1, ContextItemType.CASE_NOTE)];
    const page = await makeService().getActivity(CID, {}, { admin: true });
    expect((page.items[0] as ActivityItemEntry).latestVersion).toMatchObject({ changedBy: DOCTOR_ID, changedByName: null });
  });
});

describe('D-3 — the current version of a readable item never 404s', () => {
  const header = {
    id: 'pre-1',
    consultationId: CID,
    type: ContextItemType.PRE_SUMMARY,
    currentVersionNumber: 1,
    source: ContextItemSource.AI,
    createdBy: SYSTEM_USER_ID,
    createdAt: t(5),
    mediaId: null,
  };

  beforeEach(() => {
    reads.findItem.mockResolvedValue(header);
  });

  it('getItemVersion serves the item itself as a synthesized current version when no row exists', async () => {
    const detail = await makeService().getItemVersion(CID, 'pre-1', 1, { admin: true });
    expect(detail).toEqual({
      contextItemId: 'pre-1',
      versionNumber: 1,
      content: 'text of pre-1',
      changeSource: 'ai_generated',
      changedBy: SYSTEM_USER_ID,
      changedByName: 'System',
      changeReason: null,
      createdAt: t(5).toISOString(),
      synthesized: true,
    });
    expect(reads.readContents).toHaveBeenCalledWith(TENANT, ['pre-1']);
  });

  it('a non-current version without a row is still 404', async () => {
    reads.findItem.mockResolvedValue({ ...header, currentVersionNumber: 2 });
    await expect(makeService().getItemVersion(CID, 'pre-1', 1, { admin: true })).rejects.toBeInstanceOf(NotFoundException);
  });

  it('a recorded version row wins over synthesis', async () => {
    versions.getVersion.mockResolvedValue({
      contextItemId: 'pre-1',
      versionNumber: 1,
      content: 'snapshot body',
      changeSource: 'ai_model',
      changedBy: DOCTOR_ID,
      changeReason: 'initial_creation',
      createdAt: t(6),
    });
    const detail = await makeService().getItemVersion(CID, 'pre-1', 1, { admin: true });
    expect(detail).toMatchObject({ content: 'snapshot body', changeSource: 'ai_model', changedByName: 'Asha Menon' });
    expect(detail.synthesized).toBeUndefined();
  });

  it('listItemVersions lists the one synthesized current version when there are no rows', async () => {
    const list = await makeService().listItemVersions(CID, 'pre-1', { admin: true });
    expect(list).toEqual([
      {
        versionNumber: 1,
        changeSource: 'ai_generated',
        changedBy: SYSTEM_USER_ID,
        changedByName: 'System',
        changeReason: null,
        createdAt: t(5).toISOString(),
        synthesized: true,
      },
    ]);
    expect(JSON.stringify(list)).not.toContain('text of');
  });

  it('the single-version read is tenant-scoped (another tenant`s row is never served)', async () => {
    await makeService()
      .getItemVersion(CID, 'pre-1', 1, { admin: true })
      .catch(() => undefined);
    expect(versions.getVersion).toHaveBeenCalledWith('pre-1', 1, TENANT);
  });

  it('the diff reads both sides tenant-scoped', async () => {
    versions.getVersion.mockImplementation(async (_id: string, n: number) => ({
      id: `v-${n}`,
      contextItemId: 'pre-1',
      versionNumber: n,
      content: `b${n}`,
      createdAt: t(n),
    }));
    await makeService().diffItemVersions(CID, 'pre-1', 2, 1, { admin: true });
    expect(versions.getVersion).toHaveBeenCalledWith('pre-1', 1, TENANT);
    expect(versions.getVersion).toHaveBeenCalledWith('pre-1', 2, TENANT);
  });
});

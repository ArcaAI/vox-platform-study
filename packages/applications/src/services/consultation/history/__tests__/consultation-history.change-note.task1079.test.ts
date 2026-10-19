/**
 * TASK-1079 round 9 — every recorded version carries `changeNote` (the human-readable note a writer
 * left in `metaData.changeNote`, e.g. "Append 2nd encounter transcript"; null when none): the version
 * listing, the activity feed's `include=versions` list and the single-version read.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ContextItemSource, ContextItemType } from '@arcaai/domains';
import type { ActivityItemEntry } from '@arcaai/types';
import { ConsultationHistoryService } from '../consultation-history.service';
import type { HistoryItemRow, HistoryVersionMetaRow } from '../IConsultationHistoryService';

const TENANT = 'tenant-a';
const CID = 'cons-1';
const clsStore: Record<string, unknown> = {};
const cls = { get: vi.fn((key: string) => clsStore[key]), set: vi.fn() };
const consultations = { findByIdOrNull: vi.fn() };
const encounters = { findByConsultation: vi.fn() };
const approvals = { findByConsultation: vi.fn() };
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
const t = (sec: number) => new Date(Date.UTC(2026, 9, 5, 9, 0, sec));

const row: HistoryItemRow = {
  id: 'ft-1',
  type: ContextItemType.FULL_TRANSCRIPT,
  source: ContextItemSource.TRANSCRIPTION,
  encounterSeq: 2,
  segmentSeq: null,
  speaker: null,
  t0Ms: null,
  t1Ms: null,
  occurredAt: t(9),
  currentVersionNumber: 2,
  mediaId: null,
  createdBy: 'system',
  createdAt: t(1),
};
const metas: HistoryVersionMetaRow[] = [
  {
    contextItemId: 'ft-1',
    versionNumber: 1,
    changeSource: 'ai',
    changedBy: 'system',
    changeReason: 'stt_session_final',
    changeNote: 'Encounter 1 transcript',
    createdAt: t(1),
  },
  {
    contextItemId: 'ft-1',
    versionNumber: 2,
    changeSource: 'ai',
    changedBy: 'system',
    changeReason: 'stt_session_final',
    changeNote: 'Append 2nd encounter transcript',
    createdAt: t(9),
  },
];

const service = () =>
  new ConsultationHistoryService(
    consultations as never,
    encounters as never,
    approvals as never,
    { findEncounterArtifact: vi.fn() } as never,
    versions as never,
    reads as never,
    { emit: vi.fn() } as never,
    cls as never,
  );

beforeEach(() => {
  vi.clearAllMocks();
  clsStore.tenantId = TENANT;
  clsStore.user = { id: 'sadmin-1', roles: ['SUPER_ADMIN'] };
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
  reads.pageItems.mockResolvedValue([row]);
  reads.listVersionMeta.mockImplementation(async (_t: string, ids: string[]) => metas.filter((m) => ids.includes(m.contextItemId)));
  reads.readContents.mockImplementation(async (_t: string, ids: string[]) => new Map(ids.map((id) => [id, 'body'])));
  reads.findItem.mockResolvedValue({ id: 'ft-1', consultationId: CID, type: ContextItemType.FULL_TRANSCRIPT, currentVersionNumber: 2 });
  reads.countEditedItems.mockResolvedValue(1);
  reads.listLifecycleEvents.mockResolvedValue([]);
  reads.resolveActorNames.mockResolvedValue(new Map());
});

describe('version change notes (TASK-1079 r9)', () => {
  it('listItemVersions carries each version`s change note, newest first', async () => {
    const list = await service().listItemVersions(CID, 'ft-1', { admin: true });
    expect(list.map((v) => [v.versionNumber, v.changeNote])).toEqual([
      [2, 'Append 2nd encounter transcript'],
      [1, 'Encounter 1 transcript'],
    ]);
  });

  it('a version without a note reads changeNote null', async () => {
    reads.listVersionMeta.mockResolvedValue([{ ...metas[0], changeNote: undefined }]);
    const [only] = await service().listItemVersions(CID, 'ft-1', { admin: true });
    expect(only.changeNote).toBeNull();
  });

  it('the activity feed`s include=versions list carries the notes too', async () => {
    const page = await service().getActivity(CID, { include: ['versions'] }, { admin: true });
    const entry = page.items.find((item) => item.entryType === 'item') as ActivityItemEntry;
    expect(entry.versions?.map((v) => v.changeNote)).toEqual(['Append 2nd encounter transcript', 'Encounter 1 transcript']);
  });

  it('getItemVersion reads the note from the version row`s metadata', async () => {
    versions.getVersion.mockResolvedValue({
      contextItemId: 'ft-1',
      versionNumber: 2,
      content: 'body',
      changeSource: 'ai',
      changedBy: 'system',
      changeReason: 'stt_session_final',
      metaData: { changeNote: 'Append 2nd encounter transcript', segmentDigest: 'x' },
      createdAt: t(9),
    });
    const detail = await service().getItemVersion(CID, 'ft-1', 2, { admin: true });
    expect(detail.changeNote).toBe('Append 2nd encounter transcript');
    expect(detail).not.toHaveProperty('metaData');
  });
});

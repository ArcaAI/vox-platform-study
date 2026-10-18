/**
 * TASK-1074 (key-findings contract) — the per-encounter note read the ALaaS broker uses
 * (`history?kinds=NOTE`) carries each NOTE's OWN encounter's Key Findings beside its content, so a
 * reopened encounter 1 never shows encounter 2's findings. Optional: absent when unavailable.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ContextItemSource, ContextItemType } from '@arcaai/domains';
import type { ActivityItemEntry } from '@arcaai/types';
import { ConsultationHistoryService } from '../consultation-history.service';
import type { HistoryItemRow } from '../IConsultationHistoryService';

const TENANT = 'tenant-a';
const CID = 'cons-1';
const t = (sec: number) => new Date(Date.UTC(2026, 9, 18, 9, 0, 0) + sec * 1000);

function row(id: string, sec: number, type: ContextItemType, encounterSeq: number | null): HistoryItemRow {
  return {
    id,
    type,
    source: ContextItemSource.AI,
    encounterSeq,
    segmentSeq: null,
    speaker: null,
    t0Ms: null,
    t1Ms: null,
    occurredAt: t(sec),
    currentVersionNumber: 1,
    mediaId: null,
    createdBy: 'svc',
    createdAt: t(sec),
  };
}

const ROWS = [
  row('pre-1', 1, ContextItemType.PRE_SUMMARY, 1),
  row('note-1', 2, ContextItemType.RAW_SUMMARY, 1),
  row('note-2', 3, ContextItemType.RAW_SUMMARY, 2),
];

function makeService(keyFindings?: { forNote: ReturnType<typeof vi.fn> }) {
  const clsStore: Record<string, unknown> = { tenantId: TENANT, user: { id: 'sadmin-1', roles: ['SUPER_ADMIN'] } };
  const reads = {
    pageItems: vi.fn(async (input: { types?: ContextItemType[] }) => ROWS.filter((r) => !input.types || input.types.includes(r.type))),
    listVersionMeta: vi.fn().mockResolvedValue([]),
    readContents: vi.fn(async (_tenant: string, ids: string[]) => new Map(ids.map((id) => [id, `text of ${id}`]))),
    listLifecycleEvents: vi.fn().mockResolvedValue([]),
  };
  const args: unknown[] = [
    {
      findByIdOrNull: vi
        .fn()
        .mockResolvedValue({ id: CID, tenantId: TENANT, status: 'STOPPED', processing: 'IDLE', processingReason: null, closedAt: null }),
    },
    { findByConsultation: vi.fn().mockResolvedValue([]) },
    { findByConsultation: vi.fn().mockResolvedValue([]) },
    {},
    {},
    reads,
    { emit: vi.fn() },
    { get: vi.fn((key: string) => clsStore[key]), set: vi.fn() },
  ];
  const ctor = ConsultationHistoryService as unknown as new (...a: unknown[]) => ConsultationHistoryService;
  const full = new Array(ConsultationHistoryService.length).fill(undefined);
  args.forEach((value, index) => (full[index] = value));
  if (keyFindings) full[ConsultationHistoryService.length - 1] = keyFindings;
  return new ctor(...full);
}

const items = (entries: unknown[]) => entries.filter((e): e is ActivityItemEntry => (e as ActivityItemEntry).entryType === 'item');

describe('history NOTE items — keyFindings', () => {
  beforeEach(() => vi.clearAllMocks());

  it('each NOTE carries its own encounter`s findings, located in its own content; other kinds carry none', async () => {
    const forNote = vi.fn(async (note: { encounterSeq: number; content: string }) => ({
      keyFindings: [{ text: `finding of ${note.encounterSeq}`, type: 'X' }],
      keyFindingsEncounterSeq: note.encounterSeq,
    }));
    const page = await makeService({ forNote }).getActivity(CID, { kinds: ['NOTE', 'PRE_SUMMARY'] } as never, { admin: false });
    const byId = new Map(items(page.items).map((entry) => [entry.id, entry]));
    expect(byId.get('note-1')).toMatchObject({ keyFindings: [{ text: 'finding of 1', type: 'X' }], keyFindingsEncounterSeq: 1 });
    expect(byId.get('note-2')).toMatchObject({ keyFindings: [{ text: 'finding of 2', type: 'X' }], keyFindingsEncounterSeq: 2 });
    expect(byId.get('pre-1')).not.toHaveProperty('keyFindings');
    expect(forNote).toHaveBeenCalledWith({ consultationId: CID, encounterSeq: 1, content: 'text of note-1' });
  });

  it('absent when the reader is not wired, answers nothing, or throws — the page still renders', async () => {
    const unwired = await makeService().getActivity(CID, { kinds: ['NOTE'] } as never, { admin: false });
    expect(items(unwired.items).every((entry) => !('keyFindings' in entry))).toBe(true);

    const failing = await makeService({ forNote: vi.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValue(null) }).getActivity(
      CID,
      { kinds: ['NOTE'] } as never,
      { admin: false },
    );
    expect(items(failing.items).map((entry) => entry.latestVersion.content)).toEqual(['text of note-1', 'text of note-2']);
    expect(items(failing.items).every((entry) => !('keyFindings' in entry))).toBe(true);
  });
});

/**
 * TASK-1143 — the admin read plane behind the session detail.
 *
 *  - AC-11/12/13 recording: same shape as the business route, gated, 404 across tenants, one audit
 *    row with ids and counts;
 *  - AC-14/18 transcript: segments on the recording timeline, decrypted within a budget, `seqs`
 *    resolves a note's labels, no N+1, audited without text;
 *  - AC-17/19 attachments and recap: every status, a link only for READY, opening is audited;
 *  - AC-18 provenance: cited rows placed on the timeline; a note with none says so;
 *  - AC-9/10 activity: processing moves, failed uploads and recording offsets on the ADMIN plane,
 *    the business plane byte-identical.
 */
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ContextItemSource, ContextItemType, SysEventType } from '@arcaai/domains';
import type { ActivityAttachmentFailureEntry, ActivityItemEntry, ActivityLifecycleEntry, ActivitySegmentRunEntry } from '@arcaai/types';
import { ConsultationHistoryService } from '../consultation-history.service';
import type { HistoryItemRow } from '../IConsultationHistoryService';

const TENANT = 'tenant-a';
const CID = 'cons-1';
const SUPER_ADMIN = { id: 'sadmin-1', roles: ['SUPER_ADMIN'] };
const DOCTOR = { id: 'doctor-1', roles: ['DOCTOR'] };
const ADMIN = { admin: true };
const BUSINESS = { admin: false };

const clsStore: Record<string, unknown> = {};
const cls = { get: vi.fn((key: string) => clsStore[key]), set: vi.fn() };
const events = { emit: vi.fn() };
const consultations = { findByIdOrNull: vi.fn() };
const encounters = { findByConsultation: vi.fn() };
const approvals = { findByConsultation: vi.fn() };
const contextItems = { findEncounterArtifact: vi.fn(), findAudioRecordings: vi.fn() };
const versions = { getVersion: vi.fn() };
const reads = {
  pageItems: vi.fn(),
  listVersionMeta: vi.fn(),
  readContents: vi.fn(),
  findItem: vi.fn(),
  countEditedItems: vi.fn(),
  listLifecycleEvents: vi.fn(),
  resolveActorNames: vi.fn(),
  listSessionBindings: vi.fn(),
  listSegmentAnchors: vi.fn(),
  listCitedTranscriptSegments: vi.fn(),
};
const summaryMetas = { findByContextItem: vi.fn() };
const secrets = { tag: 'secrets' };
const media = { fetchById: vi.fn() };
const blob = { presignGet: vi.fn() };
const attachments = { findByConsultation: vi.fn(), findByIdOrNull: vi.fn(), decryptFileName: vi.fn(), findFailedByConsultation: vi.fn() };

const t = (sec: number) => new Date(Date.UTC(2026, 10, 4, 9, 0, sec));

const manifest = {
  codec: 'opus',
  totalMs: 30_000,
  parts: [{ audioRecordingId: 'ar-1', mediaId: 'm-1', encounterSeq: 1, sttSessionId: 's1', startMs: 0, durationMs: 30_000 }],
};

function segmentRow(seq: number, t0Ms: number, sttSessionId = 's1'): HistoryItemRow {
  return {
    id: `seg-${seq}`,
    type: ContextItemType.TRANSCRIPT_SEGMENT,
    source: ContextItemSource.TRANSCRIPTION,
    encounterSeq: 1,
    segmentSeq: seq,
    speaker: 'doctor',
    t0Ms,
    t1Ms: t0Ms + 900,
    occurredAt: t(seq),
    currentVersionNumber: 1,
    mediaId: null,
    createdBy: 'system',
    createdAt: t(seq),
    metaData: { sttSessionId, criticalTermFlags: [] },
  };
}

function noteRow(id: string, sec: number): HistoryItemRow {
  return {
    id,
    type: ContextItemType.RAW_SUMMARY,
    source: ContextItemSource.AI,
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
    metaData: null,
  };
}

function attachmentRow(extra: Record<string, unknown> = {}) {
  return {
    id: 'att-1',
    tenantId: TENANT,
    consultationId: CID,
    encounterSeq: 1,
    purpose: 'ATTACHMENT',
    kind: 'DOCUMENT',
    status: 'READY',
    declaredMime: 'application/pdf',
    declaredSizeBytes: 1024,
    declaredSha256: 'abc',
    bucketName: 'bucket-a',
    objectKey: 'consultations/cons-1/att-1.pdf',
    encryptedFileName: Buffer.from('cipher'),
    failureCode: null,
    contextItemId: 'item-att-1',
    createdBy: 'doctor-1',
    createdAt: t(3),
    updatedAt: t(4),
    completedAt: t(4),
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
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    summaryMetas as never,
    secrets as never,
    media as never,
    blob as never,
    attachments as never,
  );
}

const auditRows = () => events.emit.mock.calls.filter(([type]) => type === SysEventType.ResourceViewed).map(([, payload]) => payload);

beforeEach(() => {
  vi.clearAllMocks();
  for (const key of Object.keys(clsStore)) delete clsStore[key];
  clsStore.tenantId = TENANT;
  clsStore.user = SUPER_ADMIN;
  consultations.findByIdOrNull.mockResolvedValue({ id: CID, tenantId: TENANT, status: 'STOPPED', processing: 'IDLE', closedAt: null });
  encounters.findByConsultation.mockResolvedValue([]);
  approvals.findByConsultation.mockResolvedValue([]);
  contextItems.findAudioRecordings.mockResolvedValue([{ id: 'rec-item', currentVersionNumber: 2, metaData: { manifest } }]);
  reads.pageItems.mockResolvedValue([]);
  reads.listVersionMeta.mockResolvedValue([]);
  reads.readContents.mockImplementation(async (_tenant: string, ids: string[]) => new Map(ids.map((id) => [id, `PHI text of ${id}`])));
  reads.countEditedItems.mockResolvedValue(0);
  reads.listLifecycleEvents.mockResolvedValue([]);
  reads.resolveActorNames.mockImplementation(async (ids: string[]) => new Map(ids.map((id) => [id, `Name of ${id}`])));
  reads.listSessionBindings.mockResolvedValue(new Map([['s1', 0]]));
  reads.listSegmentAnchors.mockResolvedValue([
    { sttSessionId: 's1', t1Ms: 10_000, at: t(10) },
    { sttSessionId: 's1', t1Ms: 25_000, at: t(25) },
  ]);
  reads.listCitedTranscriptSegments.mockResolvedValue([]);
  media.fetchById.mockImplementation(async (id: string) => ({ id, uri: `s3://hope-audio/${id}.ogg` }));
  blob.presignGet.mockImplementation(async ({ key }: { key: string }) => `https://store/${key}?sig`);
  attachments.findByConsultation.mockResolvedValue([]);
  attachments.findFailedByConsultation.mockResolvedValue([]);
  attachments.decryptFileName.mockResolvedValue('referral letter.pdf');
  summaryMetas.findByContextItem.mockResolvedValue(null);
});

describe('getRecording', () => {
  it('answers the parts and audits one row: who, which consultation and parts, no links', async () => {
    const result = await makeService().getRecording(CID);

    expect(result).toMatchObject({ contextItemId: 'rec-item', versionNumber: 2, codec: 'opus', totalMs: 30_000 });
    expect(result.parts[0]).toMatchObject({ audioRecordingId: 'ar-1', url: 'https://store/m-1.ogg?sig' });
    const rows = auditRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      resourceId: CID,
      forceAuditLog: true,
      responsibleEntityId: SUPER_ADMIN.id,
      data: { action: 'consultation_session_detail_read', consultationId: CID, plane: 'admin', view: 'recording', partCount: 1, audioRecordingIds: ['ar-1'] },
    });
    expect(JSON.stringify(rows)).not.toContain('store/');
  });

  it('a re-sign is marked on its audit row', async () => {
    await makeService().getRecording(CID, { resign: true });
    expect(auditRows()[0].data).toMatchObject({ view: 'recording', resign: true });
  });

  it('is 404 RECORDING_NOT_READY with no audio, unaudited', async () => {
    contextItems.findAudioRecordings.mockResolvedValue([]);
    const error = await makeService().getRecording(CID).catch((e) => e);
    expect(error).toBeInstanceOf(NotFoundException);
    expect((error as NotFoundException).getResponse()).toMatchObject({ code: 'RECORDING_NOT_READY' });
    expect(auditRows()).toHaveLength(0);
  });

  it('a doctor is 403 before any row is read', async () => {
    clsStore.user = DOCTOR;
    const error = await makeService().getRecording(CID).catch((e) => e);
    expect(error).toBeInstanceOf(ForbiddenException);
    expect((error as ForbiddenException).getResponse()).toMatchObject({ code: 'CONSULTATION_HISTORY_FORBIDDEN' });
    expect(consultations.findByIdOrNull).not.toHaveBeenCalled();
  });

  it('another tenant`s consultation is 404, never 403', async () => {
    consultations.findByIdOrNull.mockResolvedValue({ id: CID, tenantId: 'tenant-b' });
    await expect(makeService().getRecording(CID)).rejects.toBeInstanceOf(NotFoundException);
    expect(contextItems.findAudioRecordings).not.toHaveBeenCalled();
  });
});

describe('readSegmentRange', () => {
  it('serves the numbered range as `getTranscript` serves a segment, ungated and unaudited for the caller to do both', async () => {
    reads.pageItems.mockResolvedValue([segmentRow(3, 5_000), segmentRow(2, 1_000)]);
    const items = await makeService().readSegmentRange(TENANT, CID, 2, 3);

    expect(reads.pageItems).toHaveBeenCalledWith({
      tenantId: TENANT,
      consultationId: CID,
      after: null,
      take: 2,
      types: [ContextItemType.TRANSCRIPT_SEGMENT],
      segmentSeqFrom: 2,
      segmentSeqTo: 3,
    });
    expect(items.map((item) => item.idx)).toEqual([2, 3]);
    expect(items[0]).toEqual({ id: 'seg-2', idx: 2, encounterSeq: 1, offsetMs: 1_000, durationMs: 900, speaker: 'doctor', text: 'PHI text of seg-2' });
    expect(auditRows()).toHaveLength(0);
  });

  it('keeps the cross-mic flag', async () => {
    reads.pageItems.mockResolvedValue([{ ...segmentRow(1, 0), metaData: { sttSessionId: 's1', crossMicDuplicateOf: 'seg-0' } }]);
    const [item] = await makeService().readSegmentRange(TENANT, CID, 1, 1);
    expect(item.crossMicDuplicate).toBe(true);
  });
});

describe('getTranscript', () => {
  it('serves decrypted segments on the recording timeline, audited with counts only', async () => {
    reads.pageItems.mockResolvedValue([segmentRow(1, 1_000), segmentRow(2, 5_000)]);
    const page = await makeService().getTranscript(CID, {});

    expect(page).toMatchObject({ consultationId: CID, hasMore: false, nextCursor: null });
    expect(page.items[0]).toEqual({
      id: 'seg-1',
      idx: 1,
      encounterSeq: 1,
      offsetMs: 1_000,
      durationMs: 900,
      speaker: 'doctor',
      text: 'PHI text of seg-1',
    });
    const rows = auditRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].data).toMatchObject({ view: 'transcript', segmentCount: 2 });
    expect(JSON.stringify(rows)).not.toContain('PHI text');
    expect(JSON.stringify(rows)).not.toContain('doctor"');
  });

  it('places a second mic inside its own part, not at the shared binding', async () => {
    contextItems.findAudioRecordings.mockResolvedValue([
      {
        id: 'rec-item',
        metaData: {
          manifest: {
            codec: 'opus',
            totalMs: 20_000,
            parts: [
              { audioRecordingId: 'ar-a', mediaId: 'm-a', encounterSeq: 1, sttSessionId: 'mic-a', startMs: 0, durationMs: 10_000 },
              { audioRecordingId: 'ar-b', mediaId: 'm-b', encounterSeq: 1, sttSessionId: 'mic-b', startMs: 10_000, durationMs: 10_000 },
            ],
          },
        },
      },
    ]);
    reads.listSessionBindings.mockResolvedValue(
      new Map([
        ['mic-a', 0],
        ['mic-b', 0],
      ]),
    );
    reads.pageItems.mockResolvedValue([segmentRow(1, 2_000, 'mic-a'), segmentRow(2, 2_000, 'mic-b')]);
    const page = await makeService().getTranscript(CID, {});
    expect(page.items.map((item) => item.offsetMs)).toEqual([2_000, 12_000]);
  });

  it('keeps t0Ms when the consultation has no stored audio', async () => {
    contextItems.findAudioRecordings.mockResolvedValue([]);
    reads.pageItems.mockResolvedValue([segmentRow(1, 7_000)]);
    const page = await makeService().getTranscript(CID, {});
    expect(page.items[0].offsetMs).toBe(7_000);
    expect(reads.listSessionBindings).not.toHaveBeenCalled();
  });

  it('marks the suppressed copy of a cross-mic duplicate', async () => {
    reads.pageItems.mockResolvedValue([{ ...segmentRow(1, 0), metaData: { sttSessionId: 's1', crossMicDuplicateOf: { segmentSeq: 9 } } }]);
    const page = await makeService().getTranscript(CID, {});
    expect(page.items[0].crossMicDuplicate).toBe(true);
  });

  it('pages with a cursor, one read and one timeline per page', async () => {
    reads.pageItems.mockResolvedValue([segmentRow(1, 0), segmentRow(2, 1_000), segmentRow(3, 2_000)]);
    const service = makeService();
    const first = await service.getTranscript(CID, { limit: 2 });

    expect(reads.pageItems).toHaveBeenCalledTimes(1);
    expect(reads.pageItems.mock.calls[0][0]).toMatchObject({ tenantId: TENANT, consultationId: CID, after: null, take: 3, types: [ContextItemType.TRANSCRIPT_SEGMENT] });
    expect(first.items).toHaveLength(2);
    expect(first.hasMore).toBe(true);
    expect(first.nextCursor).toBeTruthy();
    expect(contextItems.findAudioRecordings).toHaveBeenCalledTimes(1);
    expect(reads.listSessionBindings).toHaveBeenCalledTimes(1);

    reads.pageItems.mockResolvedValue([segmentRow(3, 2_000)]);
    await service.getTranscript(CID, { limit: 2, cursor: first.nextCursor as string });
    expect(reads.pageItems.mock.calls[1][0].after).toMatchObject({ id: 'seg-2' });
  });

  it('a page decrypts in Vault batches, never one read per segment', async () => {
    reads.pageItems.mockResolvedValue(Array.from({ length: 50 }, (_, i) => segmentRow(i + 1, i * 1_000)));
    await makeService().getTranscript(CID, {});
    expect(reads.readContents.mock.calls.length).toBe(3);
    expect(reads.readContents.mock.calls.flatMap(([, ids]) => ids)).toHaveLength(50);
  });

  it('clamps an over-long page to the decrypt budget', async () => {
    await makeService().getTranscript(CID, { limit: 500 });
    expect(reads.pageItems.mock.calls[0][0].take).toBe(51);
  });

  it('resolves labels through `seqs` and narrows by encounter', async () => {
    await makeService().getTranscript(CID, { seqs: [7, 12], encounterSeq: 2 });
    expect(reads.pageItems.mock.calls[0][0]).toMatchObject({ segmentSeqs: [7, 12], encounterSeq: 2 });
  });

  it('refuses a bad cursor', async () => {
    await expect(makeService().getTranscript(CID, { cursor: '%%%' })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('a doctor is 403 and another tenant is 404', async () => {
    clsStore.user = DOCTOR;
    await expect(makeService().getTranscript(CID, {})).rejects.toBeInstanceOf(ForbiddenException);
    clsStore.user = SUPER_ADMIN;
    consultations.findByIdOrNull.mockResolvedValue({ id: CID, tenantId: 'tenant-b' });
    await expect(makeService().getTranscript(CID, {})).rejects.toBeInstanceOf(NotFoundException);
    expect(reads.pageItems).not.toHaveBeenCalled();
  });
});

describe('attachments', () => {
  it('lists every status with its failure reason and decrypted name, audited with counts only', async () => {
    attachments.findByConsultation.mockResolvedValue([
      attachmentRow(),
      attachmentRow({ id: 'att-2', status: 'FAILED', failureCode: 'CHECKSUM_MISMATCH', contextItemId: null, kind: 'CASE_NOTE', purpose: 'FEEDBACK', completedAt: null }),
      attachmentRow({ id: 'att-foreign', tenantId: 'tenant-b' }),
    ]);
    const list = await makeService().listAttachments(CID);

    expect(list.map((row) => row.attachmentId)).toEqual(['att-1', 'att-2']);
    expect(list[0]).toEqual({
      attachmentId: 'att-1',
      kind: 'document',
      purpose: 'attachment',
      status: 'READY',
      failureCode: null,
      mime: 'application/pdf',
      sizeBytes: 1024,
      encounterSeq: 1,
      fileName: 'referral letter.pdf',
      contextItemId: 'item-att-1',
      createdBy: 'doctor-1',
      createdByName: 'Name of doctor-1',
      createdAt: t(3).toISOString(),
      completedAt: t(4).toISOString(),
    });
    expect(list[1]).toMatchObject({ kind: 'case_note', purpose: 'feedback', status: 'FAILED', failureCode: 'CHECKSUM_MISMATCH', completedAt: null });
    expect(JSON.stringify(list)).not.toContain('objectKey');
    const rows = auditRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].data).toMatchObject({ view: 'attachments', attachmentCount: 2 });
    expect(JSON.stringify(rows)).not.toContain('referral');
  });

  it('an unreadable file name is null, not a failed list', async () => {
    attachments.findByConsultation.mockResolvedValue([attachmentRow()]);
    attachments.decryptFileName.mockRejectedValue(new Error('vault down'));
    const [row] = await makeService().listAttachments(CID);
    expect(row.fileName).toBeNull();
  });

  it('opening a READY file gives a link and audits it', async () => {
    attachments.findByIdOrNull.mockResolvedValue(attachmentRow());
    const detail = await makeService().getAttachment(CID, 'att-1');

    expect(detail).toMatchObject({ attachmentId: 'att-1', url: 'https://store/consultations/cons-1/att-1.pdf?sig', fileName: 'referral letter.pdf' });
    expect(typeof detail.expiresAt).toBe('string');
    expect(blob.presignGet).toHaveBeenCalledWith({ bucket: 'bucket-a', key: 'consultations/cons-1/att-1.pdf', expiresInSeconds: 3600 });
    const rows = auditRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].data).toMatchObject({ view: 'attachment_open', attachmentId: 'att-1', kind: 'document', status: 'READY', urlIssued: true });
    expect(JSON.stringify(rows)).not.toContain('referral');
    expect(JSON.stringify(rows)).not.toContain('store/');
  });

  it('a FAILED file has no link', async () => {
    attachments.findByIdOrNull.mockResolvedValue(attachmentRow({ status: 'FAILED', failureCode: 'CONTENT_MISMATCH' }));
    const detail = await makeService().getAttachment(CID, 'att-1');
    expect(detail).toMatchObject({ status: 'FAILED', failureCode: 'CONTENT_MISMATCH', url: null, expiresAt: null });
    expect(blob.presignGet).not.toHaveBeenCalled();
    expect(auditRows()[0].data).toMatchObject({ urlIssued: false });
  });

  it('a link that cannot be signed answers nulls', async () => {
    attachments.findByIdOrNull.mockResolvedValue(attachmentRow());
    blob.presignGet.mockRejectedValue(new Error('store down'));
    expect(await makeService().getAttachment(CID, 'att-1')).toMatchObject({ url: null, expiresAt: null });
  });

  it.each([
    ['another tenant`s', { tenantId: 'tenant-b' }],
    ['another consultation`s', { consultationId: 'cons-2' }],
  ])('%s attachment is 404', async (_label, extra) => {
    attachments.findByIdOrNull.mockResolvedValue(attachmentRow(extra));
    await expect(makeService().getAttachment(CID, 'att-1')).rejects.toBeInstanceOf(NotFoundException);
    expect(auditRows()).toHaveLength(0);
  });

  it('an unknown attachment is 404', async () => {
    attachments.findByIdOrNull.mockResolvedValue(null);
    await expect(makeService().getAttachment(CID, 'nope')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('a doctor is 403 before the row is read', async () => {
    clsStore.user = DOCTOR;
    await expect(makeService().listAttachments(CID)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(makeService().getAttachment(CID, 'att-1')).rejects.toBeInstanceOf(ForbiddenException);
    expect(attachments.findByConsultation).not.toHaveBeenCalled();
    expect(attachments.findByIdOrNull).not.toHaveBeenCalled();
  });
});

describe('getNoteProvenance', () => {
  beforeEach(() => {
    reads.findItem.mockResolvedValue({ id: 'note-1', consultationId: CID, type: ContextItemType.RAW_SUMMARY, currentVersionNumber: 1 });
  });

  it('places cited segments on the recording timeline, audited with counts only', async () => {
    const citationsMap = { segmentCitedIds: ['ts-1', 'ts-2'], claims: [{ id: 'c1', text: 'PHI claim', evidence: [{ segmentId: 'ts-3' }] }] };
    summaryMetas.findByContextItem.mockResolvedValue({ contextItemId: 'note-1', modelName: 'gpt', citationsMap, generatedAt: t(40) });
    reads.listCitedTranscriptSegments.mockResolvedValue([
      { id: 'ts-1', idx: 0, t0Ms: 2_000, t1Ms: 2_900, speaker: 'doctor', charStart: 0, charEnd: 4, sttSessionId: 's1' },
      { id: 'ts-2', idx: 1, t0Ms: 3_000, t1Ms: 3_900, speaker: null, charStart: 5, charEnd: 9, sttSessionId: null },
    ]);
    const result = await makeService().getNoteProvenance(CID, 'note-1');

    expect(reads.listCitedTranscriptSegments).toHaveBeenCalledWith(TENANT, CID, ['ts-1', 'ts-2', 'ts-3']);
    expect(result).toMatchObject({ contextItemId: 'note-1', modelName: 'gpt', citationsMap, generatedAt: t(40).toISOString() });
    expect(result.citedSegments).toEqual([
      { id: 'ts-1', idx: 0, t0Ms: 2_000, t1Ms: 2_900, speaker: 'doctor', charStart: 0, charEnd: 4, recordingOffsetMs: 2_000 },
      { id: 'ts-2', idx: 1, t0Ms: 3_000, t1Ms: 3_900, speaker: null, charStart: 5, charEnd: 9, recordingOffsetMs: null },
    ]);
    const rows = auditRows();
    expect(rows[0].data).toMatchObject({ view: 'note_provenance', contextItemId: 'note-1', citedSegmentCount: 2, hasProvenance: true });
    expect(JSON.stringify(rows)).not.toContain('PHI claim');
  });

  it('a signed note with no recorded provenance has no source, not a 404', async () => {
    reads.findItem.mockResolvedValue({ id: 'note-1', consultationId: CID, type: ContextItemType.SIGNED_NOTE, currentVersionNumber: 1 });
    const result = await makeService().getNoteProvenance(CID, 'note-1');
    expect(result).toEqual({
      contextItemId: 'note-1',
      modelName: null,
      redactionApplied: null,
      entityFaithfulnessScore: null,
      coverageScore: null,
      ragTriadScore: null,
      sensorScores: null,
      citationsMap: null,
      generatedAt: null,
      citedSegments: [],
    });
    expect(auditRows()[0].data).toMatchObject({ hasProvenance: false, citedSegmentCount: 0 });
  });

  it('an item that is not a note is 404, and so is another consultation`s', async () => {
    reads.findItem.mockResolvedValue({ id: 'x', consultationId: CID, type: ContextItemType.TRANSCRIPT_SEGMENT, currentVersionNumber: 1 });
    await expect(makeService().getNoteProvenance(CID, 'x')).rejects.toBeInstanceOf(NotFoundException);
    reads.findItem.mockResolvedValue({ id: 'note-2', consultationId: 'cons-2', type: ContextItemType.RAW_SUMMARY, currentVersionNumber: 1 });
    await expect(makeService().getNoteProvenance(CID, 'note-2')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('a doctor is 403', async () => {
    clsStore.user = DOCTOR;
    await expect(makeService().getNoteProvenance(CID, 'note-1')).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('getActivity upgrades', () => {
  const lifecycleRows = [
    { id: 'a1', createdAt: t(0), data: { event: 'started', seq: 1 }, responsibleUserId: 'doctor-1', responsibleServiceAccountId: null },
    {
      id: 'a2',
      createdAt: t(12),
      data: { event: 'processing_changed', seq: 2, status: 'RECORDING', processing: 'SUMMARIZING', processingReason: 'NOTE_REQUESTED', encounterSeq: 1 },
      responsibleUserId: null,
      responsibleServiceAccountId: null,
    },
    { id: 'a3', createdAt: t(50), data: { event: 'transcript_final', seq: 3 }, responsibleUserId: null, responsibleServiceAccountId: null },
    { id: 'a4', createdAt: t(55), data: { event: 'stopped', seq: 4 }, responsibleUserId: 'doctor-1', responsibleServiceAccountId: null },
  ];

  it('the admin plane lists processing moves, the business plane does not', async () => {
    reads.listLifecycleEvents.mockResolvedValue(lifecycleRows);
    const service = makeService();

    const admin = (await service.getActivity(CID, {}, ADMIN)).items as ActivityLifecycleEntry[];
    expect(admin.map((entry) => entry.type)).toEqual(['started', 'processing_changed', 'stopped']);
    expect(admin[1]).toMatchObject({ status: 'RECORDING', processing: 'SUMMARIZING', processingReason: 'NOTE_REQUESTED', encounterSeq: 1 });

    const business = (await service.getActivity(CID, {}, BUSINESS)).items as ActivityLifecycleEntry[];
    expect(business.map((entry) => entry.type)).toEqual(['started', 'stopped']);
  });

  it('a processing move a service account caused names it as a machine', async () => {
    reads.listLifecycleEvents.mockResolvedValue([{ ...lifecycleRows[1], responsibleServiceAccountId: 'svc-1' }]);
    const items = (await makeService().getActivity(CID, {}, ADMIN)).items as ActivityLifecycleEntry[];
    expect(items.find((entry) => entry.type === 'processing_changed')?.actor).toEqual({ userId: 'svc-1', credentialClass: 'service_account' });
  });

  it('processing moves alone do not displace the derived lifecycle fallback', async () => {
    reads.listLifecycleEvents.mockResolvedValue([lifecycleRows[1]]);
    encounters.findByConsultation.mockResolvedValue([{ seq: 1, visitType: 'x', startedAt: t(0), endedAt: null }]);
    const items = (await makeService().getActivity(CID, {}, ADMIN)).items as ActivityLifecycleEntry[];
    expect(items.map((entry) => entry.type)).toEqual(['opened', 'processing_changed']);
  });

  it('names the actor on an admin lifecycle entry, one batched lookup', async () => {
    reads.listLifecycleEvents.mockResolvedValue(lifecycleRows);
    const items = (await makeService().getActivity(CID, {}, ADMIN)).items as ActivityLifecycleEntry[];
    expect(items[0].actorName).toBe('Name of doctor-1');
    expect(reads.resolveActorNames).toHaveBeenCalledTimes(1);
  });

  it('sets recordingOffsetMs inside a part and leaves it absent outside', async () => {
    reads.listLifecycleEvents.mockResolvedValue(lifecycleRows);
    const items = (await makeService().getActivity(CID, {}, ADMIN)).items as ActivityLifecycleEntry[];
    // Speech ran 09:00:00 to 09:00:30; `stopped` at :55 is past the part's end and its tolerance.
    expect(items.find((entry) => entry.type === 'started')?.recordingOffsetMs).toBe(0);
    expect(items.find((entry) => entry.type === 'processing_changed')?.recordingOffsetMs).toBe(12_000);
    expect(items.find((entry) => entry.type === 'stopped')).not.toHaveProperty('recordingOffsetMs');
  });

  it('a segment and a segment run take the offset from their own timing, not the wall clock', async () => {
    reads.pageItems.mockResolvedValue([segmentRow(1, 4_000), noteRow('note-1', 20)]);
    const grouped = (await makeService().getActivity(CID, {}, ADMIN)).items;
    expect((grouped[0] as ActivitySegmentRunEntry).recordingOffsetMs).toBe(4_000);
    expect((grouped[1] as ActivityItemEntry).recordingOffsetMs).toBe(20_000);

    const flat = (await makeService().getActivity(CID, { grouping: 'none' }, ADMIN)).items;
    expect((flat[0] as ActivityItemEntry).recordingOffsetMs).toBe(4_000);
  });

  it('no stored audio means no offsets and no anchor read', async () => {
    contextItems.findAudioRecordings.mockResolvedValue([]);
    reads.listLifecycleEvents.mockResolvedValue(lifecycleRows);
    const items = await makeService().getActivity(CID, {}, ADMIN);
    expect(JSON.stringify(items)).not.toContain('recordingOffsetMs');
    expect(reads.listSegmentAnchors).not.toHaveBeenCalled();
  });

  it('a failed timeline read leaves the feed standing', async () => {
    contextItems.findAudioRecordings.mockRejectedValue(new Error('db hiccup'));
    reads.listLifecycleEvents.mockResolvedValue(lifecycleRows);
    const page = await makeService().getActivity(CID, {}, ADMIN);
    expect(page.items).toHaveLength(3);
  });

  it('lists failed uploads on the admin plane, under ATTACHMENT, without a file name', async () => {
    attachments.findFailedByConsultation.mockResolvedValue([
      attachmentRow({ id: 'att-f', status: 'FAILED', failureCode: 'CHECKSUM_MISMATCH', contextItemId: null, completedAt: t(15) }),
      attachmentRow({ id: 'att-e', status: 'EXPIRED', contextItemId: null, completedAt: null, updatedAt: t(200) }),
    ]);
    const items = (await makeService().getActivity(CID, {}, ADMIN)).items as ActivityAttachmentFailureEntry[];

    expect(items[0]).toEqual({
      entryType: 'attachment_failure',
      attachmentId: 'att-f',
      occurredAt: t(15).toISOString(),
      kind: 'document',
      status: 'FAILED',
      failureCode: 'CHECKSUM_MISMATCH',
      encounterSeq: 1,
      actor: { userId: 'doctor-1' },
      actorName: 'Name of doctor-1',
      recordingOffsetMs: 15_000,
    });
    expect(items[1]).toMatchObject({ attachmentId: 'att-e', status: 'EXPIRED', occurredAt: t(200).toISOString() });
    expect(attachments.decryptFileName).not.toHaveBeenCalled();
  });

  it('failed uploads follow the kinds filter', async () => {
    attachments.findFailedByConsultation.mockResolvedValue([attachmentRow({ status: 'FAILED' })]);
    await makeService().getActivity(CID, { kinds: ['NOTE'] }, ADMIN);
    expect(attachments.findFailedByConsultation).not.toHaveBeenCalled();
    const items = (await makeService().getActivity(CID, { kinds: ['ATTACHMENT'] }, ADMIN)).items;
    expect(items.some((entry) => entry.entryType === 'attachment_failure')).toBe(true);
  });

  it('the business plane is byte-identical: no new entries, fields or reads', async () => {
    reads.listLifecycleEvents.mockResolvedValue(lifecycleRows);
    reads.pageItems.mockResolvedValue([segmentRow(1, 4_000), noteRow('note-1', 20)]);
    attachments.findFailedByConsultation.mockResolvedValue([attachmentRow({ status: 'FAILED' })]);

    const page = await makeService().getActivity(CID, {}, BUSINESS);
    const body = JSON.stringify(page);

    for (const added of ['recordingOffsetMs', 'attachment_failure', 'processing_changed', 'actorName']) expect(body).not.toContain(added);
    expect(contextItems.findAudioRecordings).not.toHaveBeenCalled();
    expect(reads.listSegmentAnchors).not.toHaveBeenCalled();
    expect(attachments.findFailedByConsultation).not.toHaveBeenCalled();
  });
});

describe('getRecap on the admin plane', () => {
  it('reads through the shared logic and audits with ids only', async () => {
    contextItems.findEncounterArtifact.mockResolvedValue({ id: 'recap-1', content: 'PHI recap', currentVersionNumber: 2, metaData: { ledgerItemId: 'ledger-1' }, updatedAt: t(70) });
    const recap = await makeService().getRecap(CID, 1, ADMIN);
    expect(recap).toMatchObject({ encounterSeq: 1, contextItemId: 'recap-1', text: 'PHI recap', ledgerContextItemId: 'ledger-1' });
    expect(auditRows()[0].data).toMatchObject({ action: 'consultation_session_detail_read', view: 'recap', plane: 'admin', encounterSeq: 1 });
    expect(JSON.stringify(auditRows())).not.toContain('PHI recap');
  });
});

/**
 * S1 — these reads carry an action of their own, which the webhook matcher leaves out
 * (`webhook-silent-reads.task1143.test.ts`). The older reads keep theirs.
 */
describe('the audit action of a session-detail read', () => {
  const actions = () => auditRows().map((row) => (row.data as { action: string }).action);

  it.each([
    ['transcript', () => makeService().getTranscript(CID, {})],
    ['attachments', () => makeService().listAttachments(CID)],
  ] as const)('%s', async (_name, read) => {
    await read();
    expect(actions()).toEqual(['consultation_session_detail_read']);
  });

  it('opening an attachment', async () => {
    attachments.findByIdOrNull.mockResolvedValue(attachmentRow());
    await makeService().getAttachment(CID, 'att-1');
    expect(actions()).toEqual(['consultation_session_detail_read']);
  });

  it('provenance, with and without a record', async () => {
    reads.findItem.mockResolvedValue({ id: 'note-1', consultationId: CID, type: ContextItemType.SIGNED_NOTE, currentVersionNumber: 1 });
    await makeService().getNoteProvenance(CID, 'note-1');
    summaryMetas.findByContextItem.mockResolvedValue({ contextItemId: 'note-1', modelName: 'gpt', citationsMap: {}, generatedAt: t(40) });
    await makeService().getNoteProvenance(CID, 'note-1');
    expect(actions()).toEqual(['consultation_session_detail_read', 'consultation_session_detail_read']);
  });

  it('the recap of the business plane keeps its older action, so its webhook is unchanged', async () => {
    contextItems.findEncounterArtifact.mockResolvedValue({ id: 'recap-1', content: 'PHI recap', currentVersionNumber: 2, metaData: { ledgerItemId: 'ledger-1' }, updatedAt: t(70) });
    await makeService().getRecap(CID, 1, {});
    expect(auditRows()[0].data).toMatchObject({ action: 'consultation_history_read', view: 'recap', plane: 'business' });
  });

  it('the activity feed of the admin plane keeps its older action too', async () => {
    await makeService().getActivity(CID, {}, ADMIN);
    expect(actions()).toEqual(['consultation_history_read']);
  });
});

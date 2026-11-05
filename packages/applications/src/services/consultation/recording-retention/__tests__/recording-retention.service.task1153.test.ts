/** TASK-1153 — the daily sweep: which recordings expire, under which tenant's window. */
import { describe, expect, it, vi } from 'vitest';
import { ConsultationStatus, ResourceStatusType, TenantBucketPurpose, TranscriptionJobStatus } from '@arcaai/domains';
import { RecordingRetentionService } from '../recording-retention.service';

const NOW = new Date('2026-11-05T00:00:00Z');
const OLD = new Date('2026-09-01T00:00:00Z');
const RECENT = new Date('2026-11-01T00:00:00Z');
const A = '01900000-0000-7000-8000-00000000000a';
const B = '01900000-0000-7000-8000-00000000000b';
const CID = '01900000-0000-7000-8000-0000000000c1';

interface Options {
  days?: Record<string, unknown>;
  unreadable?: string[];
  objects?: Record<string, { key: string; size: number; lastModified?: Date }[]>;
  jobs?: Record<string, unknown>[];
  consultations?: Record<string, unknown>[];
  metadata?: Record<string, Record<string, unknown>>;
  buckets?: Record<string, unknown>[];
  failDelete?: string;
  lockTaken?: boolean;
}

const bucketOf = (tenantId: string, name: string) => ({
  tenantId,
  name,
  purpose: TenantBucketPurpose.AUDIO,
  resourceStatus: ResourceStatusType.ENABLED,
});
const session = (sid: string, lastModified = OLD, day = '2026/09/01') => [
  { key: `${day}/streams/${sid}/raw/complete.wav`, size: 100, lastModified },
  { key: `${day}/streams/${sid}/transcript.json`, size: 5, lastModified },
];
const consultation = (over: Record<string, unknown> = {}) => ({
  id: CID,
  tenantId: A,
  status: ConsultationStatus.CLOSED_COMPLETE,
  closedAt: OLD,
  lastActivityAt: OLD,
  ...over,
});
const job = (sid: string, over: Record<string, unknown> = {}) => ({
  id: `job-${sid}`,
  tenantId: A,
  streamSessionId: sid,
  consultationId: CID,
  status: TranscriptionJobStatus.COMPLETED,
  ...over,
});

function world(opts: Options = {}) {
  const deleted: string[] = [];
  const calls: string[] = [];
  const settings = {
    resolve: vi.fn((_key: string, tenantId: string) => {
      if (opts.unreadable?.includes(tenantId)) throw new Error('settings backend down');
      return { value: opts.days?.[tenantId] ?? 0 };
    }),
  };
  const objectsOf = (bucket: string) => opts.objects?.[bucket] ?? [];
  const blob = {
    listObjects: vi.fn(async ({ bucket }: { bucket: string }) => ({ objects: objectsOf(bucket), isTruncated: false })),
    getObject: vi.fn(async ({ key }: { key: string }) => {
      const metadata = opts.metadata?.[key];
      if (!metadata) throw new Error('no such key');
      return Buffer.from(JSON.stringify(metadata));
    }),
    deleteObject: vi.fn(async ({ key }: { key: string }) => {
      if (key === opts.failDelete) throw new Error('storage down');
      calls.push(`delete:${key}`);
      deleted.push(key);
    }),
  };
  const filterIn = (rows: Record<string, unknown>[], filters: Record<string, { in: string[] }>) =>
    rows.filter((row) => Object.entries(filters).every(([field, condition]) => condition.in.includes(row[field] as string)));
  const transcriptRecord = {
    expireRecordingParts: vi.fn(async (input: { consultationId: string; sttSessionIds: string[] }) => {
      calls.push(`expire:${input.sttSessionIds.join(',')}`);
      return { expired: input.sttSessionIds.length, changed: true };
    }),
  };
  const events = { emit: vi.fn() };
  const store = new Map<string, unknown>();
  const cls = {
    run: (fn: () => unknown) => fn(),
    set: (key: string, value: unknown) => store.set(key, value),
    get: (key: string) => store.get(key),
    getId: () => 'test',
  };
  const redis = opts.lockTaken ? { eval: vi.fn(async () => null), del: vi.fn(async () => 1) } : undefined;
  const service = new RecordingRetentionService(
    { findAllCrossTenant: vi.fn(async () => opts.buckets ?? [bucketOf(A, 'bucket-a')]) } as never,
    { findAll: vi.fn(async ({ filters }: never) => filterIn(opts.jobs ?? [], filters)) } as never,
    { findAll: vi.fn(async ({ filters }: never) => filterIn(opts.consultations ?? [], filters)) } as never,
    settings as never,
    blob as never,
    transcriptRecord as never,
    events as never,
    cls as never,
    redis as never,
  );
  service.now = () => NOW;
  return { service, deleted, calls, settings, transcriptRecord, blob, events };
}

describe('RecordingRetentionService', () => {
  it('AC-4: deletes nothing when no tier has a value', async () => {
    const { service, deleted, blob } = world({ objects: { 'bucket-a': session('s1') } });
    const result = await service.purgeExpired();
    expect(deleted).toEqual([]);
    expect(blob.listObjects).not.toHaveBeenCalled();
    expect(result.tenants).toEqual([expect.objectContaining({ tenantId: A, skipped: 'KEEP' })]);
  });

  it('AC-5: skips and reports a tenant whose window cannot be read, and carries on with the next', async () => {
    const { service, deleted } = world({
      buckets: [bucketOf(A, 'bucket-a'), bucketOf(B, 'bucket-b')],
      days: { [B]: 30 },
      unreadable: [A],
      objects: { 'bucket-a': session('s1'), 'bucket-b': session('s2') },
    });
    const result = await service.purgeExpired();
    expect(deleted.every((key) => key.includes('/s2/'))).toBe(true);
    expect(deleted).toHaveLength(2);
    expect(result.tenants[0]).toMatchObject({ tenantId: A, skipped: 'SETTING_UNREADABLE' });
  });

  it.each([[7], [-1], [1.5], ['30'], [99_999]])('AC-5: refuses a window of %s written around validation', async (value) => {
    const { service, deleted } = world({ days: { [A]: value }, objects: { 'bucket-a': session('s1') } });
    const result = await service.purgeExpired();
    expect(deleted).toEqual([]);
    expect(result.tenants[0].skipped).toBe('SETTING_INVALID');
  });

  it('AC-2: each tenant is judged by its own window', async () => {
    const { service, deleted, settings } = world({
      buckets: [bucketOf(A, 'bucket-a'), bucketOf(B, 'bucket-b')],
      days: { [A]: 30, [B]: 3650 },
      objects: { 'bucket-a': session('s1'), 'bucket-b': session('s2') },
    });
    await service.purgeExpired();
    expect(settings.resolve).toHaveBeenCalledWith('recordings.retentionDays', A);
    expect(settings.resolve).toHaveBeenCalledWith('recordings.retentionDays', B);
    expect(deleted.every((key) => key.includes('/s1/'))).toBe(true);
  });

  it('AC-6: records the expiry before deleting, and removes the whole session folder', async () => {
    const { service, deleted, calls, transcriptRecord } = world({
      days: { [A]: 30 },
      objects: { 'bucket-a': [...session('s1'), ...session('s2')] },
      jobs: [job('s1'), job('s2')],
      consultations: [consultation()],
    });
    const result = await service.purgeExpired();
    expect(transcriptRecord.expireRecordingParts).toHaveBeenCalledWith({ consultationId: CID, sttSessionIds: ['s1', 's2'] });
    expect(calls[0]).toBe('expire:s1,s2');
    expect(deleted).toHaveLength(4);
    expect(result.tenants[0]).toMatchObject({ foldersDeleted: 2, objectsDeleted: 4, bytesDeleted: 210, consultationsExpired: 1 });
  });

  it('AC-6: a storage failure leaves that object for the next run, and the rest go', async () => {
    const objects = session('s1');
    const { service, deleted } = world({
      days: { [A]: 30 },
      objects: { 'bucket-a': objects },
      jobs: [job('s1')],
      consultations: [consultation()],
      failDelete: objects[0].key,
    });
    const result = await service.purgeExpired();
    expect(deleted).toEqual([objects[1].key]);
    expect(result.tenants[0].objectsFailed).toBe(1);
  });

  it.each([
    ['still recording', { status: ConsultationStatus.RECORDING }],
    ['paused', { status: ConsultationStatus.PAUSED }],
    ['closed inside the window', { closedAt: RECENT }],
    ['active inside the window', { lastActivityAt: RECENT }],
  ])('AC-8: leaves a consultation %s', async (_label, over) => {
    const { service, deleted, transcriptRecord } = world({
      days: { [A]: 30 },
      objects: { 'bucket-a': session('s1') },
      jobs: [job('s1')],
      consultations: [consultation(over)],
    });
    await service.purgeExpired();
    expect(deleted).toEqual([]);
    expect(transcriptRecord.expireRecordingParts).not.toHaveBeenCalled();
  });

  it('AC-8: leaves the whole consultation when one of its jobs is still running', async () => {
    const { service, deleted } = world({
      days: { [A]: 30 },
      objects: { 'bucket-a': [...session('s1'), ...session('s2')] },
      jobs: [job('s1'), job('s2', { status: TranscriptionJobStatus.PROCESSING })],
      consultations: [consultation()],
    });
    await service.purgeExpired();
    expect(deleted).toEqual([]);
  });

  it('AC-8: leaves a folder with an object newer than the window', async () => {
    const { service, deleted } = world({ days: { [A]: 30 }, objects: { 'bucket-a': session('s1', RECENT) } });
    await service.purgeExpired();
    expect(deleted).toEqual([]);
  });

  it('AC-9: a standalone session past its window goes, with no manifest write', async () => {
    const { service, deleted, transcriptRecord } = world({
      days: { [A]: 30 },
      objects: { 'bucket-a': session('s1') },
      jobs: [job('s1', { consultationId: null })],
    });
    await service.purgeExpired();
    expect(deleted).toHaveLength(2);
    expect(transcriptRecord.expireRecordingParts).not.toHaveBeenCalled();
  });

  it('a folder whose job belongs to another tenant is refused and reported', async () => {
    const { service, deleted } = world({
      days: { [A]: 30 },
      objects: { 'bucket-a': session('s1') },
      jobs: [job('s1', { tenantId: B, consultationId: null })],
    });
    const result = await service.purgeExpired();
    expect(deleted).toEqual([]);
    expect(result.tenants[0].tenantMismatch).toBe(1);
  });

  it('a consultation named only by metadata.json is judged by that consultation', async () => {
    const key = '2026/09/01/streams/s1/metadata.json';
    const { service, deleted } = world({
      days: { [A]: 30 },
      objects: { 'bucket-a': [...session('s1'), { key, size: 1, lastModified: OLD }] },
      metadata: { [key]: { consultation_id: CID } },
      consultations: [consultation({ lastActivityAt: RECENT })],
    });
    await service.purgeExpired();
    expect(deleted).toEqual([]);
  });

  it('keeps a session whose metadata.json cannot be read', async () => {
    const key = '2026/09/01/streams/s1/metadata.json';
    const { service, deleted } = world({
      days: { [A]: 30 },
      objects: { 'bucket-a': [...session('s1'), { key, size: 1, lastModified: OLD }] },
    });
    const result = await service.purgeExpired();
    expect(deleted).toEqual([]);
    expect(result.tenants[0].metadataUnreadable).toBe(1);
  });

  it('never touches attachments, unknown keys, or a bucket that is not enabled audio', async () => {
    const lastModified = OLD;
    const { service, deleted, blob } = world({
      days: { [A]: 30 },
      buckets: [
        bucketOf(A, 'bucket-a'),
        { ...bucketOf(A, 'attachments'), purpose: 'ATTACHMENTS' },
        { ...bucketOf(A, 'archived'), resourceStatus: ResourceStatusType.ARCHIVED },
      ],
      objects: {
        'bucket-a': [
          { key: `consultations/${CID}/attachments/a1/file.pdf`, size: 1, lastModified },
          { key: `consultations/2026/09/${CID}/attachments/a2/a2.wav`, size: 1, lastModified },
          { key: `consultations/2026/09/${CID}/feedback/a3/a3.wav`, size: 1, lastModified },
          { key: 'loose/file.bin', size: 1, lastModified },
        ],
      },
    });
    await service.purgeExpired();
    expect(deleted).toEqual([]);
    expect(blob.listObjects.mock.calls.every(([params]) => (params as { bucket: string }).bucket === 'bucket-a')).toBe(true);
  });

  it('runs once at a time across gateway replicas', async () => {
    const { service, deleted } = world({ lockTaken: true, days: { [A]: 30 }, objects: { 'bucket-a': session('s1') } });
    const result = await service.purgeExpired();
    expect(result.skipped).toBe('locked');
    expect(deleted).toEqual([]);
  });

  it('re-running changes nothing once the folders are gone', async () => {
    const { service } = world({ days: { [A]: 30 } });
    const result = await service.purgeExpired();
    expect(result.tenants[0]).toMatchObject({ foldersDeleted: 0, objectsDeleted: 0 });
  });
});

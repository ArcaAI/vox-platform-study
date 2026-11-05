/** TASK-1153 — the one-off cleanup: only folders nothing refers to, and only from an approved plan. */
import { describe, expect, it, vi } from 'vitest';
import { RecordingOrphanCleanupService, RecordingCleanupPlanChangedError } from '../recording-orphan-cleanup.service';

const BEFORE = new Date('2026-10-18T08:10:39Z');
const OLD = new Date('2026-10-01T00:00:00Z');
const AFTER = new Date('2026-11-01T00:00:00Z');
const TENANT = '01900000-0000-7000-8000-00000000000a';
const OTHER = '01900000-0000-7000-8000-00000000000b';
const BUCKET = 'hope-recordings-a';

const session = (sid: string, lastModified = OLD) => [
  { key: `2026/10/01/streams/${sid}/raw/complete.wav`, size: 100, lastModified },
  { key: `2026/10/01/streams/${sid}/metadata.json`, size: 10, lastModified },
];

interface Options {
  objects?: { key: string; size: number; etag?: string; lastModified?: Date }[];
  metadata?: Record<string, Record<string, unknown> | null>;
  jobs?: Record<string, unknown>[];
  recordings?: Record<string, unknown>[];
  consultations?: Record<string, unknown>[];
  media?: Record<string, unknown>[];
  bucketRow?: boolean;
  failDelete?: string;
  /** Rows that appear only after the plan was compared. */
  lateJobs?: Record<string, unknown>[];
  /** What a listing of one folder finds once the plan was compared. */
  lateObjects?: { key: string; size: number; etag?: string; lastModified?: Date }[];
  /** The row reads fail once the plan was compared. */
  lateReadsFail?: boolean;
}

function world(opts: Options = {}) {
  let objects = [...(opts.objects ?? [])];
  const deleted: string[] = [];
  const provider = {
    listObjects: vi.fn(async ({ prefix }: { prefix?: string }) => ({
      objects: prefix ? (opts.lateObjects ?? objects).filter((object) => object.key.startsWith(prefix)) : objects,
      isTruncated: false,
    })),
    getObject: vi.fn(async ({ key }: { key: string }) => {
      const metadata = opts.metadata?.[key];
      if (metadata === null) throw new Error('unreadable');
      return Buffer.from(JSON.stringify(metadata ?? {}));
    }),
    deleteObject: vi.fn(async ({ key }: { key: string }) => {
      if (key === opts.failDelete) throw new Error('storage down');
      deleted.push(key);
      objects = objects.filter((object) => object.key !== key);
    }),
  };
  const filterIn = (rows: Record<string, unknown>[], filters: Record<string, { in: string[] }>) =>
    rows.filter((row) => Object.entries(filters).every(([field, condition]) => condition.in.includes(row[field] as string)));
  let jobReads = 0;
  const jobFind = vi.fn(async ({ filters }: { filters: Record<string, { in: string[] }> }) => {
    jobReads += 1;
    if (jobReads > 1 && opts.lateReadsFail) throw new Error('database down');
    const all = jobReads > 1 ? [...(opts.jobs ?? []), ...(opts.lateJobs ?? [])] : (opts.jobs ?? []);
    return filterIn(all, filters);
  });
  const events = { emit: vi.fn(), emitAsync: vi.fn(async () => []) };
  const store = new Map<string, unknown>();
  const cls = { run: (fn: () => unknown) => fn(), set: (key: string, value: unknown) => store.set(key, value), get: (key: string) => store.get(key), getId: () => 'test' };
  const factory = {
    getProvider: vi.fn(async () => provider),
    getProviderForBucket: vi.fn(async () => provider),
  };
  const service = new RecordingOrphanCleanupService(
    { findAllCrossTenant: vi.fn(async () => (opts.bucketRow === false ? [] : [{ tenantId: TENANT, name: BUCKET }])) } as never,
    { findAll: jobFind } as never,
    { findAll: vi.fn(async ({ filters }: never) => filterIn(opts.recordings ?? [], filters)) } as never,
    { findAll: vi.fn(async ({ filters }: never) => filterIn(opts.consultations ?? [], filters)) } as never,
    { findAll: vi.fn(async () => opts.media ?? []) } as never,
    factory as never,
    events as never,
    cls as never,
  );
  return { service, deleted, provider, factory, events };
}

const dry = { bucket: BUCKET, before: BEFORE, apply: false as const };
const approved = (expectHash: string) => ({ ...dry, apply: true as const, expectHash, actor: 'owner-1' });

describe('RecordingOrphanCleanupService', () => {
  it('AC-10: a dry run changes nothing and reports what it would delete', async () => {
    const key = '2026/10/01/streams/s1/metadata.json';
    const { service, deleted } = world({ objects: session('s1'), metadata: { [key]: { consultation_id: 'gone', tenant_id: TENANT } } });
    const report = await service.run(dry);
    expect(deleted).toEqual([]);
    expect(report.delete).toMatchObject({ folders: 1, objects: 2, bytes: 110 });
    expect(report.delete.byReason).toEqual({ consultation_gone: 1 });
    expect(report.planHash).toMatch(/^[0-9a-f]{64}$/);
    expect(report.folders).toEqual([{ prefix: '2026/10/01/streams/s1/', reason: 'consultation_gone', objects: 2, bytes: 110 }]);
  });

  it('the plan hash is stable, and changes when an object does', async () => {
    const objects = session('s1');
    const first = await world({ objects }).service.run(dry);
    const again = await world({ objects: [...objects].reverse() }).service.run(dry);
    const changed = await world({ objects: [{ ...objects[0], size: 101 }, objects[1]] }).service.run(dry);
    const rewritten = await world({ objects: [{ ...objects[0], etag: 'other' }, objects[1]] }).service.run(dry);
    expect(again.planHash).toBe(first.planHash);
    expect(changed.planHash).not.toBe(first.planHash);
    expect(rewritten.planHash).not.toBe(first.planHash);
  });

  it.each([
    ['has_job', { jobs: [{ streamSessionId: 's1' }] }],
    ['registered', { recordings: [{ sttSessionId: 's1' }] }],
    ['consultation_exists', { consultations: [{ id: 'c1' }] }],
    ['media_row', { media: [{ uri: `s3://${BUCKET}/2026/10/01/streams/s1/raw/complete.wav` }] }],
  ])('keeps a session that has a reason to exist: %s', async (reason, extra) => {
    const key = '2026/10/01/streams/s1/metadata.json';
    const { service } = world({ objects: session('s1'), metadata: { [key]: { consultation_id: 'c1' } }, ...extra });
    const report = await service.run(dry);
    expect(report.delete.folders).toBe(0);
    expect(report.keep.byReason).toEqual({ [reason]: 1 });
  });

  it('keeps a folder with an object newer than the cutoff, or with no known time', async () => {
    const dated = await world({ objects: session('s1', AFTER) }).service.run(dry);
    const undated = await world({ objects: [{ key: '2026/10/01/streams/s1/a', size: 1 }] }).service.run(dry);
    expect(dated.keep.byReason).toEqual({ too_new: 1 });
    expect(undated.keep.byReason).toEqual({ too_new: 1 });
  });

  it('keeps a session whose metadata.json is unreadable or names another tenant', async () => {
    const key = '2026/10/01/streams/s1/metadata.json';
    const unreadable = await world({ objects: session('s1'), metadata: { [key]: null } }).service.run(dry);
    const foreign = await world({ objects: session('s1'), metadata: { [key]: { tenant_id: OTHER } } }).service.run(dry);
    expect(unreadable.keep.byReason).toEqual({ metadata_unreadable: 1 });
    expect(foreign.keep.byReason).toEqual({ tenant_mismatch: 1 });
  });

  it('classifies crashed sessions, standalone sessions, batch folders and attachments', async () => {
    const objects = [
      { key: '2026/10/01/streams/crashed/raw/chunks/0.pcm', size: 1, lastModified: OLD },
      ...session('alone'),
      { key: '2026/10/jobs/gone/raw/a.wav', size: 1, lastModified: OLD },
      { key: '2026/10/jobs/kept/raw/a.wav', size: 1, lastModified: OLD },
      { key: 'consultations/gone/attachments/a/f.pdf', size: 1, lastModified: OLD },
      { key: 'consultations/kept/attachments/a/f.pdf', size: 1, lastModified: OLD },
      { key: 'loose/file.bin', size: 1, lastModified: OLD },
    ];
    const report = await world({ objects, jobs: [{ id: 'kept' }], consultations: [{ id: 'kept' }] }).service.run(dry);
    expect(report.delete.byReason).toEqual({ no_metadata: 1, no_consultation_id: 1, job_gone: 1, consultation_gone: 1 });
    expect(report.keep.byReason).toEqual({ has_job: 1, consultation_exists: 1, unknown_layout: 1 });
  });

  it('AC-11: refuses to apply without the plan the owner approved', async () => {
    const { service, deleted } = world({ objects: session('s1') });
    await expect(service.run(approved('0'.repeat(64)))).rejects.toBeInstanceOf(RecordingCleanupPlanChangedError);
    expect(deleted).toEqual([]);
  });

  it('AC-12: applies the approved plan, touching only its keys, and evidences it', async () => {
    const objects = [...session('s1'), ...session('kept')];
    const opts = { objects, jobs: [{ streamSessionId: 'kept' }] };
    const { planHash } = await world(opts).service.run(dry);
    const { service, deleted, events } = world(opts);
    const report = await service.run(approved(planHash));
    expect(deleted.sort()).toEqual(session('s1').map((object) => object.key).sort());
    expect(report.applied).toEqual({ objectsDeleted: 2, bytesDeleted: 110, objectsFailed: 0, foldersSkipped: 0, skippedByReason: {}, stillListed: 0 });
    // Awaited, not fired: the process exits straight after, and the audit job must be queued by then.
    expect(events.emit).not.toHaveBeenCalled();
    const [, audit] = events.emitAsync.mock.calls[0] as unknown as [string, { tenantId: string; data: Record<string, unknown> }];
    expect(audit.tenantId).toBe(TENANT);
    expect(audit.data).toMatchObject({ actor: 'owner-1', ticket: 'TASK-1153', planHash, objectsDeleted: 2, bytesDeleted: 110 });
  });

  it('AC-11: skips a session that gained a job after the plan was compared', async () => {
    const opts = { objects: session('s1') };
    const { planHash } = await world(opts).service.run(dry);
    const { service, deleted } = world({ ...opts, lateJobs: [{ streamSessionId: 's1' }] });
    const report = await service.run(approved(planHash));
    expect(deleted).toEqual([]);
    expect(report.applied).toMatchObject({ foldersSkipped: 1, skippedByReason: { has_job: 1 } });
  });

  it.each([
    ['grew', [...session('s1'), { key: '2026/10/01/streams/s1/chunks/1.wav', size: 1, lastModified: OLD }]],
    ['was rewritten', [{ ...session('s1')[0], etag: 'other' }, session('s1')[1]]],
    ['changed size', [{ ...session('s1')[0], size: 101 }, session('s1')[1]]],
  ])('AC-11: skips a session that %s after the plan was compared', async (_name, lateObjects) => {
    const opts = { objects: session('s1') };
    const { planHash } = await world(opts).service.run(dry);
    const { service, deleted } = world({ ...opts, lateObjects });
    const report = await service.run(approved(planHash));
    expect(deleted).toEqual([]);
    expect(report.applied).toMatchObject({ foldersSkipped: 1, skippedByReason: { changed: 1 } });
  });

  it('skips a folder it cannot check, and still reports the run', async () => {
    const opts = { objects: session('s1') };
    const { planHash } = await world(opts).service.run(dry);
    const { service, deleted, events } = world({ ...opts, lateReadsFail: true });
    const report = await service.run(approved(planHash));
    expect(deleted).toEqual([]);
    expect(report.applied).toMatchObject({ foldersSkipped: 1, skippedByReason: { check_failed: 1 } });
    expect(events.emitAsync).toHaveBeenCalled();
  });

  it('judges each consultation\'s attachments on their own', async () => {
    const lastModified = OLD;
    const report = await world({
      objects: [
        { key: 'consultations/2026/09/gone/attachments/a1/a1.wav', size: 1, lastModified },
        { key: 'consultations/2026/09/alive/attachments/a2/a2.wav', size: 1, lastModified },
      ],
      consultations: [{ id: 'alive' }],
    }).service.run(dry);
    expect(report.folders.map((folder) => folder.prefix)).toEqual(['consultations/2026/09/gone/attachments/']);
    expect(report.keep.byReason).toEqual({ consultation_exists: 1 });
  });

  it('a stopped run leaves only the rest for a new dry run, whose hash differs', async () => {
    const objects = [...session('s1'), ...session('s2')];
    const { planHash } = await world({ objects }).service.run(dry);
    const rest = await world({ objects: session('s2') }).service.run(dry);
    expect(rest.planHash).not.toBe(planHash);
    expect(rest.delete.folders).toBe(1);
    await expect(world({ objects: session('s2') }).service.run(approved(planHash))).rejects.toBeInstanceOf(RecordingCleanupPlanChangedError);
  });

  it('reports what a failed delete left behind', async () => {
    const opts = { objects: session('s1') };
    const { planHash } = await world(opts).service.run(dry);
    const { service } = world({ ...opts, failDelete: session('s1')[0].key });
    const report = await service.run(approved(planHash));
    expect(report.applied).toMatchObject({ objectsDeleted: 1, objectsFailed: 1, stillListed: 1 });
  });

  it('reaches a bucket with no tenant row through the platform provider', async () => {
    const { service, factory } = world({ objects: session('s1'), bucketRow: false });
    const report = await service.run({ ...dry, bucket: 'hope-recordings-gone' });
    expect(factory.getProvider).toHaveBeenCalled();
    expect(report.tenantId).toBeNull();
    expect(report.delete.folders).toBe(1);
  });

  it('refuses a bucket that is not a recordings bucket', async () => {
    const { service } = world({ bucketRow: false });
    await expect(service.run({ ...dry, bucket: 'hope-models' })).rejects.toThrow(/not a recordings bucket/);
  });
});

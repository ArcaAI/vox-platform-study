/**
 * TASK-1153 — the sweep and the cleanup against a real PostgreSQL and MinIO: real `in` and `startsWith`
 * filters, real deletes, and the recording read after expiry.
 *
 * OPT-IN, like `recording-backfill.integration.test.ts`: without `HOPE_INTEG_DB=1` nothing connects. It
 * owns a throwaway tenant and bucket and removes them afterwards. Run it on its own, with the package's
 * Vitest config and this file as the only include.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { randomUUID } from 'node:crypto';
import { GoneException } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
// eslint-disable-next-line no-restricted-imports -- allow-list: integration test fixture, no tenant context is established
import { CorePrismaClient, getExtendedPrismaClient, getPlatformAdminPrismaClient_Unscoped } from '@arcaai/database';
import {
  AudioRecordingRepository,
  ConsultationEncounterRepository,
  ConsultationRepository,
  ContextItemRepository,
  ContextItemVersionRepository,
  MediaRepository,
  TenantBucketRepository,
  TenantFrontendConfigRepository,
  TranscriptionJobRepository,
} from '@arcaai/domains';
import { S3BlobProvider } from '../../../../baseServices/storage/providers/s3-blob.provider';
import { readConsultationRecording } from '../../../history/consultation-recording';
import { wavHeaderBytes } from '../../../recording-backfill/recording-backfill.plan';
import { RecordingBackfillService } from '../../../recording-backfill/recording-backfill.service';
import { TranscriptRecordService } from '../../../transcript-record/transcript-record.service';
import { RecordingOrphanCleanupService } from '../../recording-orphan-cleanup.service';
import { RecordingRetentionService } from '../../recording-retention.service';

const enabled = process.env.HOPE_INTEG_DB === '1' && !!process.env.DATABASE_URL;

const TENANT = randomUUID();
const BUCKET = `hope-recordings-task-1153-${TENANT.slice(0, 8)}`;
const CID = randomUUID();
const ATTACHED = randomUUID();
const STANDALONE = randomUUID();
const ORPHAN = randomUUID();
const LATER_ORPHAN = randomUUID();
const GONE_JOB = randomUUID();
const DAY = 24 * 60 * 60 * 1000;

const wav = (ms: number) => Buffer.concat([wavHeaderBytes(16_000), Buffer.alloc(ms * 32)]);
const folder = (sid: string) => `2026/09/01/streams/${sid}/`;

describe.skipIf(!enabled)('recording retention against real storage and database (TASK-1153)', () => {
  let prisma: CorePrismaClient;
  let blob: S3BlobProvider;
  let sweep: RecordingRetentionService;
  let cleanup: RecordingOrphanCleanupService;
  let backfill: RecordingBackfillService;
  let media: MediaRepository;
  let items: ContextItemRepository;
  let days = 0;

  const listed = async () => (await blob.listObjects({ bucket: BUCKET })).objects.map((object) => object.key).sort();
  const put = (key: string, body: Buffer | string) => blob.putObject({ bucket: BUCKET, key, body: Buffer.from(body), contentType: 'application/octet-stream' } as never);

  beforeAll(async () => {
    const extended = getExtendedPrismaClient();
    prisma = getPlatformAdminPrismaClient_Unscoped();
    await prisma.$connect();
    const db = { getDatabaseService: () => extended, startTransaction: async () => {}, endTransaction: () => {} } as never;
    media = new MediaRepository(db);
    items = new ContextItemRepository(db);
    const consultations = new ConsultationRepository(db);
    const jobs = new TranscriptionJobRepository(db);
    const audio = new AudioRecordingRepository(db);
    const buckets = new TenantBucketRepository(db);
    const emitter = { emit: vi.fn(() => true), emitAsync: vi.fn(async () => []) };
    const cls = { get: () => undefined, set: () => undefined, run: (work: () => unknown) => work(), isActive: () => false, getId: () => 'test' };

    blob = new S3BlobProvider({
      endpoint: process.env.S3_ENDPOINT as string,
      accessKeyId: process.env.S3_ACCESS_KEY as string,
      secretAccessKey: process.env.S3_SECRET_KEY as string,
      forcePathStyle: true,
    } as never);
    await blob.createBucket(BUCKET);
    await put(`${folder(ATTACHED)}raw/complete.wav`, wav(1_000));
    await put(`${folder(ATTACHED)}raw/chunks/0.pcm`, 'pcm');
    await put(`${folder(ATTACHED)}transcript.json`, '{}');
    await put(`${folder(STANDALONE)}raw/complete.wav`, wav(500));
    await put(`${folder(ORPHAN)}raw/complete.wav`, wav(500));
    await put(`${folder(ORPHAN)}metadata.json`, JSON.stringify({ consultation_id: randomUUID(), tenant_id: TENANT }));
    await put(`2026/09/jobs/${GONE_JOB}/raw/a.wav`, wav(100));

    const user = await (prisma as any).user.findFirst({ select: { id: true } });
    await (prisma as any).tenantBucket.create({ data: { tenantId: TENANT, name: BUCKET, slug: BUCKET, bucketType: 'SYSTEM', purpose: 'AUDIO' } });
    await (prisma as any).consultation.create({
      data: { id: CID, tenantId: TENANT, patientId: 'task-1153', appointmentDate: new Date('2026-09-01'), doctorId: user.id, status: 'CLOSED_COMPLETE', currentEncounterSeq: 1 },
    });
    await (prisma as any).transcriptionJob.createMany({
      data: [
        { tenantId: TENANT, jobType: 'STREAMING', status: 'COMPLETED', consultationId: CID, streamSessionId: ATTACHED, metaData: { encounterSeq: 1 } },
        { tenantId: TENANT, jobType: 'STREAMING', status: 'COMPLETED', consultationId: null, streamSessionId: STANDALONE, metaData: {} },
      ],
    });

    const transcriptRecord = new TranscriptRecordService(
      items,
      new ContextItemVersionRepository(db),
      consultations,
      jobs,
      audio,
      emitter as never,
      cls as never,
      undefined,
      undefined,
      undefined,
      new ConsultationEncounterRepository(db),
    );
    const facade = {
      listObjects: (params: never) => blob.listObjects(params),
      getObject: (params: never) => blob.getObject(params),
      deleteObject: (params: never) => blob.deleteObject(params),
      getObjectRange: (bucket: string, key: string, start: number, end: number) => blob.getObjectRange({ bucket, key, start, end }),
    };
    backfill = new RecordingBackfillService(
      buckets,
      jobs,
      consultations,
      items,
      audio,
      media,
      new TenantFrontendConfigRepository(db),
      { resolveEffective: async () => ({ value: 'RAW_AND_PROCESSED' }) } as never,
      facade as never,
      transcriptRecord,
      emitter as never,
      cls as never,
    );
    await backfill.run({ apply: true, tenantId: TENANT });

    const onlyThisBucket = { findAllCrossTenant: async () => (await buckets.findAllCrossTenant()).filter((row) => row.name === BUCKET) };
    sweep = new RecordingRetentionService(
      onlyThisBucket as never,
      jobs,
      consultations,
      { resolve: () => ({ value: days }) } as never,
      facade as never,
      transcriptRecord,
      emitter as never,
      cls as never,
    );
    sweep.now = () => new Date(Date.now() + 40 * DAY);
    cleanup = new RecordingOrphanCleanupService(
      buckets,
      jobs,
      audio,
      consultations,
      media,
      { getProviderForBucket: async () => blob, getProvider: async () => blob } as never,
      emitter as never,
      cls as never,
    );
  });

  afterAll(async () => {
    if (!enabled) return;
    const client = prisma as any;
    await client.audioRecording.deleteMany({ where: { tenantId: TENANT } });
    await client.media.deleteMany({ where: { tenantId: TENANT } });
    await client.contextItemVersion.deleteMany({ where: { tenantId: TENANT } });
    await client.contextItem.deleteMany({ where: { tenantId: TENANT } });
    await client.transcriptionJob.deleteMany({ where: { tenantId: TENANT } });
    await client.consultation.deleteMany({ where: { tenantId: TENANT } });
    await client.tenantBucket.deleteMany({ where: { tenantId: TENANT } });
    for (const key of await listed()) await blob.deleteObject({ bucket: BUCKET, key });
    await blob.deleteBucket(BUCKET);
    await prisma.$disconnect();
  });

  it('the cleanup keeps what rows refer to, and a dry run deletes nothing', async () => {
    const before = await listed();
    const report = await cleanup.run({ bucket: BUCKET, before: new Date(Date.now() + DAY), apply: false });
    expect(report.delete.byReason).toEqual({ consultation_gone: 1, job_gone: 1 });
    // The attached session was registered by the backfill above, so its Media rows answer first.
    expect(report.keep.byReason).toEqual({ has_job: 1, media_row: 1 });
    expect(await listed()).toEqual(before);
  });

  it('the cleanup refuses a plan that changed, and applies the approved one', async () => {
    const options = { bucket: BUCKET, before: new Date(Date.now() + DAY) };
    const { planHash } = await cleanup.run({ ...options, apply: false });

    await put(`${folder(LATER_ORPHAN)}metadata.json`, '{}');
    await expect(cleanup.run({ ...options, apply: true, expectHash: planHash, actor: 'integration' })).rejects.toThrow(/approved/);
    await blob.deleteObject({ bucket: BUCKET, key: `${folder(LATER_ORPHAN)}metadata.json` });

    const report = await cleanup.run({ ...options, apply: true, expectHash: planHash, actor: 'integration' });
    expect(report.applied).toMatchObject({ objectsDeleted: 3, objectsFailed: 0, foldersSkipped: 0, stillListed: 0 });
    const left = await listed();
    expect(left.some((key) => key.startsWith(folder(ATTACHED)))).toBe(true);
    expect(left.some((key) => key.startsWith(folder(STANDALONE)))).toBe(true);
    expect(left.some((key) => key.startsWith(folder(ORPHAN)) || key.includes(GONE_JOB))).toBe(false);
  });

  it('the sweep does nothing at keep, and expires the rest at a window', async () => {
    days = 0;
    await sweep.purgeExpired();
    expect((await listed()).length).toBeGreaterThan(0);

    days = 30;
    const { tenants } = await sweep.purgeExpired();
    expect(tenants[0]).toMatchObject({ retentionDays: 30, consultationsExpired: 1, foldersDeleted: 2, objectsFailed: 0 });
    expect(await listed()).toEqual([]);
    expect(await (prisma as any).transcriptionJob.count({ where: { tenantId: TENANT } })).toBe(2);
    expect(await (prisma as any).consultation.count({ where: { id: CID } })).toBe(1);

    const containers = await items.findAudioRecordings(CID);
    await expect(
      readConsultationRecording(CID, containers.map((item) => ({ id: item.id, currentVersionNumber: item.currentVersionNumber, metadata: item.metaData as Record<string, unknown> })), {
        media: { fetchById: (id: string) => media.findById(id) } as never,
        blob: blob as never,
        logger: { warn: () => undefined },
      }),
    ).rejects.toBeInstanceOf(GoneException);
  });

  it('a second sweep changes nothing', async () => {
    const { tenants } = await sweep.purgeExpired();
    expect(tenants[0]).toMatchObject({ foldersDeleted: 0, objectsDeleted: 0, consultationsExpired: 0 });
  });
});

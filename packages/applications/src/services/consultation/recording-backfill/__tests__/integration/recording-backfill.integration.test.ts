/**
 * TASK-1152 — the backfill against a real PostgreSQL and MinIO: real repositories, the real
 * manifest write, real range reads, and a signed link that serves the registered WAV.
 *
 * OPT-IN, like `connection-default-lifecycle.integration.test.ts`: without `HOPE_INTEG_DB=1` nothing
 * connects. It owns a throwaway tenant and bucket and removes them afterwards, and it shares its seed
 * across three steps, so it is not for `pnpm test:integration`, whose setup resets the database before
 * every test. Run it on its own, with the package's Vitest config and this file as the only include.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { randomUUID } from 'node:crypto';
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
import { TranscriptRecordService } from '../../../transcript-record/transcript-record.service';
import { WAV_HEADER_BYTES, wavHeaderBytes } from '../../recording-backfill.plan';
import { RecordingBackfillService } from '../../recording-backfill.service';

const enabled = process.env.HOPE_INTEG_DB === '1' && !!process.env.DATABASE_URL;

const TENANT = randomUUID();
const BUCKET = `task-1152-${TENANT.slice(0, 8)}`;
const CID = randomUUID();
const FIRST = randomUUID();
const SECOND = randomUUID();
const SR = 16_000;

const wav = (ms: number) => Buffer.concat([wavHeaderBytes(SR), Buffer.alloc(ms * 32)]);

describe.skipIf(!enabled)('recording backfill against real storage and database (TASK-1152)', () => {
  let prisma: CorePrismaClient;
  let blob: S3BlobProvider;
  let service: RecordingBackfillService;
  let media: MediaRepository;
  let items: ContextItemRepository;

  const counts = async () => ({
    media: await (prisma as any).media.count({ where: { tenantId: TENANT } }),
    audio: await (prisma as any).audioRecording.count({ where: { tenantId: TENANT } }),
    versions: await (prisma as any).contextItemVersion.count({ where: { tenantId: TENANT } }),
  });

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
    const emitter = { emit: vi.fn(() => true) };
    const cls = { get: () => undefined, set: () => undefined, run: (work: () => unknown) => work(), isActive: () => false };

    blob = new S3BlobProvider({
      endpoint: process.env.S3_ENDPOINT as string,
      accessKeyId: process.env.S3_ACCESS_KEY as string,
      secretAccessKey: process.env.S3_SECRET_KEY as string,
      forcePathStyle: true,
    } as never);
    await blob.createBucket(BUCKET);
    await blob.putObject({ bucket: BUCKET, key: `2026/11/04/streams/${FIRST}/raw/complete.wav`, body: wav(2_000), contentType: 'audio/wav' } as never);
    await blob.putObject({ bucket: BUCKET, key: `2026/11/04/streams/${FIRST}/processed/complete.wav`, body: wav(2_000), contentType: 'audio/wav' } as never);
    await blob.putObject({ bucket: BUCKET, key: `2026/11/04/streams/${SECOND}/raw/complete.wav`, body: wav(1_000), contentType: 'audio/wav' } as never);

    const user = await (prisma as any).user.findFirst({ select: { id: true } });
    await (prisma as any).tenantBucket.create({ data: { tenantId: TENANT, name: BUCKET, slug: BUCKET, bucketType: 'SYSTEM', purpose: 'AUDIO' } });
    await (prisma as any).consultation.create({
      data: { id: CID, tenantId: TENANT, patientId: 'task-1152', appointmentDate: new Date('2026-11-04'), doctorId: user.id, status: 'CLOSED_COMPLETE', currentEncounterSeq: 2, recordingCursorMs: 2_500 },
    });
    await (prisma as any).consultationEncounter.createMany({
      data: [
        { tenantId: TENANT, consultationId: CID, seq: 1, visitType: 'INITIAL', recordingStartMs: 0, recordingEndMs: 1_500 },
        { tenantId: TENANT, consultationId: CID, seq: 2, visitType: 'INITIAL', recordingStartMs: 1_500, recordingEndMs: 2_500 },
      ],
    });
    // A settled session: its span stops at the last segment, before its audio does.
    await (prisma as any).transcriptionJob.createMany({
      data: [
        { tenantId: TENANT, jobType: 'STREAMING', status: 'COMPLETED', consultationId: CID, streamSessionId: FIRST, createdAt: new Date('2026-11-04T08:00:00Z'), metaData: { encounterSeq: 1, recordingOffsetMs: 0, recordingSpanMs: 1_500 } },
        { tenantId: TENANT, jobType: 'STREAMING', status: 'COMPLETED', consultationId: CID, streamSessionId: SECOND, createdAt: new Date('2026-11-04T09:00:00Z'), metaData: { encounterSeq: 2, recordingOffsetMs: 1_500, recordingSpanMs: 1_000 } },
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
    service = new RecordingBackfillService(
      new TenantBucketRepository(db),
      jobs,
      consultations,
      items,
      audio,
      media,
      new TenantFrontendConfigRepository(db),
      { resolveEffective: async () => ({ value: 'RAW_AND_PROCESSED' }) } as never,
      // The service facade takes the range positionally; the provider takes an object.
      {
        listObjects: (params: never) => blob.listObjects(params),
        getObject: (params: never) => blob.getObject(params),
        getObjectRange: (bucket: string, key: string, start: number, end: number) => blob.getObjectRange({ bucket, key, start, end }),
      } as never,
      transcriptRecord,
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
    await client.consultationEncounter.deleteMany({ where: { tenantId: TENANT } });
    await client.consultation.deleteMany({ where: { tenantId: TENANT } });
    await client.tenantBucket.deleteMany({ where: { tenantId: TENANT } });
    for (const key of [`2026/11/04/streams/${FIRST}/raw/complete.wav`, `2026/11/04/streams/${FIRST}/processed/complete.wav`, `2026/11/04/streams/${SECOND}/raw/complete.wav`]) {
      await blob.deleteObject({ bucket: BUCKET, key });
    }
    await blob.deleteBucket(BUCKET);
    await prisma.$disconnect();
  });

  it('a dry run counts both sessions and writes nothing', async () => {
    const { tenants } = await service.run({ apply: false, tenantId: TENANT });
    expect(tenants[0]).toMatchObject({ folders: 2, audioMs: 3_000, sessions: { pending: 2, registered: 0 } });
    expect(tenants[0].bytes).toBe(2 * (WAV_HEADER_BYTES + 64_000) + WAV_HEADER_BYTES + 32_000);
    expect(await counts()).toEqual({ media: 0, audio: 0, versions: 0 });
  });

  it('apply makes the consultation playable, end to end, and the link serves the WAV', async () => {
    const { tenants } = await service.run({ apply: true, tenantId: TENANT });
    expect(tenants[0]).toMatchObject({ sessions: { registered: 2 }, consultations: { written: 1, failed: 0 } });
    expect(await counts()).toEqual({ media: 3, audio: 2, versions: 1 });

    const containers = await items.findAudioRecordings(CID);
    const recording = await readConsultationRecording(CID, containers.map((item) => ({ id: item.id, currentVersionNumber: item.currentVersionNumber, metadata: item.metaData as Record<string, unknown> })), {
      media: { fetchById: (id: string) => media.findById(id) } as never,
      blob: blob as never,
      logger: { warn: () => undefined },
    });
    expect(recording.parts.map((part) => [part.startMs, part.durationMs])).toEqual([
      [0, 2_000],
      [2_000, 1_000],
    ]);
    expect(recording.totalMs).toBe(3_000);
    expect(recording.codec).toBe('pcm_s16le');

    const response = await fetch(recording.parts[1].url as string, { headers: { Range: 'bytes=0-3' } });
    expect(response.status).toBe(206);
    expect(Buffer.from(await response.arrayBuffer()).toString('latin1')).toBe('RIFF');

    const consultation = await (prisma as any).consultation.findUnique({ where: { id: CID } });
    expect(consultation.recordingCursorMs).toBe(3_000);
    const encounters = await (prisma as any).consultationEncounter.findMany({ where: { consultationId: CID }, orderBy: { seq: 'asc' } });
    expect(encounters.map((row: any) => [row.recordingStartMs, row.recordingEndMs])).toEqual([
      [0, 2_000],
      [2_000, 3_000],
    ]);
  });

  it('a second run changes nothing', async () => {
    const before = await counts();
    const { tenants } = await service.run({ apply: true, tenantId: TENANT });
    expect(tenants[0]).toMatchObject({ sessions: { alreadyRegistered: 2, registered: 0, pending: 0 }, consultations: { written: 0 } });
    expect(await counts()).toEqual(before);
  });
});

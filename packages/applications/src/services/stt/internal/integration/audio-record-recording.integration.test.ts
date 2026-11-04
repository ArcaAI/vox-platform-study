/**
 * TASK-1143 F1 — a stored capture reaches the recording an admin plays, against a real PostgreSQL.
 *
 * `POST internal/stt/audio-records` is the only writer of the recording manifest, and the write is a
 * real Prisma `create`: only the database client can say a field is not a column of `AudioRecording`.
 * A mocked repository cannot prove this, and for that reason it stayed broken.
 *
 * Every row belongs to a tenant, doctor and consultation made up for this run, and is removed
 * afterwards. Object storage is a stand-in: signing a link is not what is under test.
 */
import { randomUUID } from 'node:crypto';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
// eslint-disable-next-line no-restricted-imports -- allow-list: integration test fixture, tenant context not yet established
import { getExtendedPrismaClient, getPlatformAdminPrismaClient_Unscoped, setTenantContextProvider } from '@arcaai/database';
import {
  AudioRecordingRepository,
  ConsultationApprovalRepository,
  ConsultationEncounterRepository,
  ConsultationRepository,
  ContextItemRepository,
  ContextItemVersionRepository,
  MediaRepository,
  TranscriptionJobRepository,
} from '@arcaai/domains';
import { ConsultationHistoryService } from '../../../consultation/history/consultation-history.service';
import { TranscriptRecordService } from '../../../consultation/transcript-record/transcript-record.service';
import { SttInternalService } from '../sttInternal.service';

const ids = () => ({ tenantId: randomUUID(), doctorId: randomUUID(), consultationId: randomUUID() });

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the wiring below stands in for the Nest container
type Any = any;

describe('TASK-1143 F1 audio record to recording (integration)', () => {
  const base = getPlatformAdminPrismaClient_Unscoped() as Any;
  let current = ids();

  const unitOfWork = { getDatabaseService: () => getExtendedPrismaClient() } as Any;
  const cls = {
    get: (key: string) => {
      if (key === 'tenantId') return current.tenantId;
      if (key === 'user') return { id: current.doctorId, roles: ['SUPER_ADMIN'] };
      return undefined;
    },
  } as Any;

  const events = new EventEmitter2();
  const media = new MediaRepository(unitOfWork);
  const audio = new AudioRecordingRepository(unitOfWork);
  const consultations = new ConsultationRepository(unitOfWork);
  const items = new ContextItemRepository(unitOfWork);
  const versions = new ContextItemVersionRepository(unitOfWork);
  const jobs = new TranscriptionJobRepository(unitOfWork);

  const record = new TranscriptRecordService(items, versions, consultations, jobs, audio, events, cls);

  const internal = new SttInternalService(
    jobs,
    items,
    media,
    audio,
    events,
    cls,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    record as Any,
    undefined,
    undefined,
    consultations,
  );

  const history = new ConsultationHistoryService(
    consultations,
    new ConsultationEncounterRepository(unitOfWork),
    new ConsultationApprovalRepository(unitOfWork),
    items,
    versions,
    {} as Any,
    events,
    cls,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    { fetchById: (id: string) => media.findById(id) } as Any,
    { presignGet: async ({ bucket, key }: { bucket: string; key: string }) => `https://store.invalid/${bucket}/${key}` } as Any,
  );

  const capture = (overrides: Record<string, unknown> = {}) =>
    ({
      consultationId: current.consultationId,
      tenantId: current.tenantId,
      storagePath: `s3://recordings/${current.consultationId}/${randomUUID()}.wav`,
      filename: 'capture.wav',
      fileSizeBytes: 1024,
      mimeType: 'audio/wav',
      durationMs: 4000,
      sttSessionId: randomUUID(),
      codec: 'pcm',
      ...overrides,
    }) as Any;

  beforeAll(() => {
    // PHI encrypt-on-write is not under test, and a recording part carries no content.
    vi.stubEnv('SECRETS_PROVIDER', 'env');
    setTenantContextProvider({ getTenantId: () => current.tenantId, isSuperAdmin: () => false });
  });

  afterAll(() => {
    setTenantContextProvider(null);
    vi.unstubAllEnvs();
  });

  beforeEach(async () => {
    current = ids();
    await base.user.create({ data: { id: current.doctorId, username: `it-${current.doctorId}`, password: 'not-a-credential' } });
    await base.consultation.create({
      data: {
        id: current.consultationId,
        tenantId: current.tenantId,
        patientId: `it-${current.consultationId}`,
        appointmentDate: new Date('2026-11-04T00:00:00.000Z'),
        doctorId: current.doctorId,
      },
    });
  });

  afterEach(async () => {
    const { tenantId, consultationId, doctorId } = current;
    await base.$executeRaw`DELETE FROM core."AudioRecording" WHERE "tenantId" = ${tenantId}`;
    await base.$executeRaw`DELETE FROM core."ContextItemVersion" WHERE "tenantId" = ${tenantId}`;
    await base.$executeRaw`DELETE FROM core."ContextItem" WHERE "tenantId" = ${tenantId}`;
    await base.$executeRaw`DELETE FROM core."Media" WHERE "tenantId" = ${tenantId}`;
    await base.$executeRaw`DELETE FROM core."Consultation" WHERE id = ${consultationId}`;
    await base.$executeRaw`DELETE FROM core."User" WHERE id = ${doctorId}`;
  });

  it('stores a capture, and the admin recording read plays it from the manifest', async () => {
    const stored = await internal.createAudioRecord(capture());

    const row = await base.audioRecording.findUnique({ where: { id: stored.audioRecordingId } });
    expect(row).toMatchObject({ tenantId: current.tenantId, mediaId: stored.mediaId, duration: 4000, codec: 'pcm', recordingStartMs: 0 });

    const recording = await history.getRecording(current.consultationId);
    expect(recording.totalMs).toBe(4000);
    expect(recording.parts).toHaveLength(1);
    expect(recording.parts[0]).toMatchObject({ audioRecordingId: stored.audioRecordingId, startMs: 0, durationMs: 4000 });
    expect(recording.parts[0]?.url).toContain(`https://store.invalid/recordings/${current.consultationId}/`);
    expect(recording.parts[0]?.expiresAt).not.toBeNull();
  });

  it('a second capture lands after the first on one timeline', async () => {
    const first = await internal.createAudioRecord(capture());
    const second = await internal.createAudioRecord(capture({ durationMs: 2500 }));

    const recording = await history.getRecording(current.consultationId);
    expect(recording.totalMs).toBe(6500);
    expect(recording.parts.map((part) => [part.audioRecordingId, part.startMs, part.durationMs])).toEqual([
      [first.audioRecordingId, 0, 4000],
      [second.audioRecordingId, 4000, 2500],
    ]);
  });
});

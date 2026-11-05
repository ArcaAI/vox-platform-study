/**
 * TASK-1152 — the recording backfill: which stored sessions become parts, and which are skipped.
 * Repositories and storage are in-memory doubles; the manifest write is covered by
 * `transcript-record.rebuild-manifest.task1152.test.ts`.
 */
import { describe, expect, it, vi } from 'vitest';
import { ConsultationStatus, ContextItemFactory, TenantBucketPurpose, TranscriptionJobStatus } from '@arcaai/domains';
import { RecordingBackfillService, type RecordingBackfillTenantReport } from '../recording-backfill.service';
import { chooseStoredSide, indexStoredSessions, parseWavHeader, wavHeaderBytes } from '../recording-backfill.plan';

const TENANT = '01900000-0000-7000-8000-000000000001';
const OTHER = '01900000-0000-7000-8000-000000000002';
const BUCKET = 'hope-recordings-a';
const CID = '01900000-0000-7000-8000-0000000000c1';
const SR = 16_000;
/** 16 kHz mono s16le: 32 bytes per millisecond. */
const wavSize = (ms: number) => 44 + ms * 32;

interface JobRow {
  id: string;
  tenantId: string;
  streamSessionId: string;
  consultationId: string | null;
  status: TranscriptionJobStatus;
  createdAt: Date;
  metaData: Record<string, unknown>;
  createdBy?: string;
}

const job = (sid: string, at: string, over: Partial<JobRow> = {}): JobRow => ({
  id: `job-${sid}`,
  tenantId: TENANT,
  streamSessionId: sid,
  consultationId: CID,
  status: TranscriptionJobStatus.COMPLETED,
  createdAt: new Date(at),
  metaData: { encounterSeq: 1 },
  ...over,
});

interface Options {
  jobs?: JobRow[];
  /** Key to size, in the tenant's bucket. */
  objects?: Record<string, number>;
  metadata?: Record<string, unknown>;
  captureMode?: string | null;
  captureUnreadable?: boolean;
  platformMode?: string;
  status?: ConsultationStatus;
  consultationTenant?: string;
  noConsultation?: boolean;
  headerOverride?: Buffer;
  failRebuild?: boolean;
}

const stored = (sid: string, ms: number, side: 'raw' | 'processed' = 'raw', day = '2026/11/04') => ({
  [`${day}/streams/${sid}/${side}/complete.wav`]: wavSize(ms),
});

function world(opts: Options = {}) {
  const jobs = opts.jobs ?? [];
  const objects = new Map(Object.entries(opts.objects ?? {}));
  const media: Array<{ id: string; uri: string; tenantId: string; size: number; mimeType: string }> = [];
  const audio: Array<Record<string, any>> = [];
  const containers: Array<ReturnType<typeof ContextItemFactory.CreateAudioRecording>> = [];
  const rebuilds: Array<{ consultationId: string; codec: string | null; parts: readonly any[] }> = [];
  const tenantSeen: Array<string | undefined> = [];
  const clsStore = new Map<string, unknown>();

  const consultation = {
    id: CID,
    tenantId: opts.consultationTenant ?? TENANT,
    status: opts.status ?? ConsultationStatus.CLOSED_COMPLETE,
    currentEncounterSeq: 2,
  };

  const blob = {
    listObjects: vi.fn(async () => ({ objects: [...objects].map(([key, size]) => ({ key, size })), isTruncated: false })),
    getObjectRange: vi.fn(async () => opts.headerOverride ?? wavHeaderBytes(SR)),
    getObject: vi.fn(async () => Buffer.from(JSON.stringify(opts.metadata ?? {}), 'utf8')),
    putObject: vi.fn(),
    deleteObject: vi.fn(),
  };
  const repos = {
    buckets: { findAllCrossTenant: vi.fn(async () => [{ tenantId: TENANT, name: BUCKET, purpose: TenantBucketPurpose.AUDIO }]) },
    jobs: { findAll: vi.fn(async () => jobs) },
    consultations: { findByIdOrNull: vi.fn(async () => (opts.noConsultation ? null : consultation)) },
    items: {
      findAudioRecordings: vi.fn(async () => containers),
      create: vi.fn(async (item: (typeof containers)[number]) => {
        containers.push(item);
        return item;
      }),
    },
    audio: {
      findAll: vi.fn(async ({ filters }: { filters: { sttSessionId: string } }) => audio.filter((row) => row.sttSessionId === filters.sttSessionId)),
      getNextSequenceNumber: vi.fn(async () => audio.length + 1),
      create: vi.fn(async (row: Record<string, any>) => {
        tenantSeen.push(clsStore.get('tenantId') as string | undefined);
        audio.push(row);
        return row;
      }),
    },
    media: {
      findAll: vi.fn(async ({ filters }: { filters: { uri: string } }) => media.filter((row) => row.uri === filters.uri)),
      create: vi.fn(async (row: (typeof media)[number]) => {
        media.push(row);
        return row;
      }),
    },
    frontend: {
      findAll: vi.fn(async () => {
        if (opts.captureUnreadable) throw new Error('down');
        return opts.captureMode === undefined ? [] : [{ captureMode: opts.captureMode }];
      }),
    },
  };
  const settings = { resolveEffective: vi.fn(async () => ({ value: opts.platformMode ?? 'RAW_AND_PROCESSED' })) };
  const transcriptRecord = {
    rebuildRecordingManifest: vi.fn(async (input: (typeof rebuilds)[number]) => {
      if (opts.failRebuild) throw new Error('boom');
      rebuilds.push(input);
      const parts = input.parts.reduce<any[]>((acc, part) => [...acc, { ...part, startMs: acc.reduce((sum, p) => sum + p.durationMs, 0) }], []);
      const totalMs = parts.reduce((sum, p) => sum + p.durationMs, 0);
      const container = containers[0];
      container.metaData = { manifest: { codec: input.codec, totalMs, parts } };
      return { contextItemId: container.id, versionNumber: 1, totalMs, changed: true };
    }),
  };
  const cls = {
    run: vi.fn(async (work: () => Promise<unknown>) => work()),
    set: vi.fn((key: string, value: unknown) => void clsStore.set(key, value)),
    get: vi.fn((key: string) => clsStore.get(key)),
  };
  const emitter = { emit: vi.fn() };

  const service = new RecordingBackfillService(
    repos.buckets as never,
    repos.jobs as never,
    repos.consultations as never,
    repos.items as never,
    repos.audio as never,
    repos.media as never,
    repos.frontend as never,
    settings as never,
    blob as never,
    transcriptRecord as never,
    emitter as never,
    cls as never,
  );
  return { service, blob, media, audio, containers, rebuilds, tenantSeen, transcriptRecord, emitter };
}

const one = async (w: ReturnType<typeof world>, options: Parameters<RecordingBackfillService['run']>[0] = { apply: false }): Promise<RecordingBackfillTenantReport> => {
  const report = await w.service.run(options);
  return report.tenants[0];
};

describe('recording backfill plan helpers', () => {
  it('reads a canonical WAV header', () => {
    expect(parseWavHeader(wavHeaderBytes(16_000))).toEqual({ sampleRate: 16_000, channels: 1, bytesPerSecond: 32_000 });
  });

  it('refuses anything that is not a canonical WAV header', () => {
    expect(parseWavHeader(Buffer.alloc(44))).toBeNull();
    expect(parseWavHeader(Buffer.from('RIFF'))).toBeNull();
  });

  it('indexes sessions and takes the newest day when one spans midnight', () => {
    const index = indexStoredSessions([
      { key: '2026/11/03/streams/s1/raw/complete.wav', size: 100 },
      { key: '2026/11/04/streams/s1/raw/complete.wav', size: 200 },
      { key: '2026/11/04/streams/s1/processed/complete.wav', size: 200 },
      { key: '2026/11/04/streams/s1/metadata.json', size: 10 },
      { key: '2026/11/04/streams/s1/raw/chunk_0000.pcm', size: 10 },
      { key: 'unrelated/file.wav', size: 10 },
    ]);
    expect([...index.keys()]).toEqual(['s1']);
    expect(index.get('s1')).toMatchObject({
      raw: { key: '2026/11/04/streams/s1/raw/complete.wav', size: 200 },
      processed: { key: '2026/11/04/streams/s1/processed/complete.wav', size: 200 },
      metadataKey: '2026/11/04/streams/s1/metadata.json',
    });
  });

  it('prefers processed, and raw when the two differ by more than 10 s', () => {
    expect(chooseStoredSide({ rawMs: 60_000, processedMs: 59_000 })).toEqual({ primary: 'processed', mismatch: false });
    expect(chooseStoredSide({ rawMs: 60_000, processedMs: 49_000 })).toEqual({ primary: 'raw', mismatch: true });
    expect(chooseStoredSide({ rawMs: 60_000, processedMs: null })).toEqual({ primary: 'raw', mismatch: false });
    expect(chooseStoredSide({ rawMs: null, processedMs: 60_000 })).toEqual({ primary: 'processed', mismatch: false });
    expect(chooseStoredSide({ rawMs: null, processedMs: null })).toBeNull();
  });
});

describe('RecordingBackfillService (TASK-1152)', () => {
  it('AC-1: a dry run writes nothing and counts what it would do', async () => {
    const w = world({ jobs: [job('s1', '2026-11-04T08:00:00Z')], objects: { ...stored('s1', 60_000), ...stored('s1', 60_000, 'processed') } });
    const report = await one(w);

    expect(report.sessions.pending).toBe(1);
    expect(report.sessions.registered).toBe(0);
    expect(report.consultations.pending).toBe(1);
    expect(report.audioMs).toBe(60_000);
    // Both stored sides are registered.
    expect(report.bytes).toBe(wavSize(60_000) * 2);
    expect(w.media).toHaveLength(0);
    expect(w.audio).toHaveLength(0);
    expect(w.containers).toHaveLength(0);
    expect(w.transcriptRecord.rebuildRecordingManifest).not.toHaveBeenCalled();
    expect(w.blob.putObject).not.toHaveBeenCalled();
    expect(w.blob.deleteObject).not.toHaveBeenCalled();
  });

  it('AC-2: registers the stored WAVs under the tenant, with no new objects', async () => {
    const w = world({ jobs: [job('s1', '2026-11-04T08:00:00Z')], objects: { ...stored('s1', 60_000), ...stored('s1', 60_000, 'processed') } });
    const report = await one(w, { apply: true });

    expect(report.sessions.registered).toBe(1);
    expect(w.media.map((row) => row.uri).sort()).toEqual([
      `s3://${BUCKET}/2026/11/04/streams/s1/processed/complete.wav`,
      `s3://${BUCKET}/2026/11/04/streams/s1/raw/complete.wav`,
    ]);
    expect(w.media[0]).toMatchObject({ mimeType: 'audio/wav', tenantId: TENANT });
    expect(w.audio[0]).toMatchObject({
      sttSessionId: 's1',
      codec: 'pcm_s16le',
      format: 'wav',
      duration: 60_000,
      sampleRate: SR,
      channels: 1,
      encounterSeq: 1,
    });
    expect(w.audio[0].mediaId).toBe(w.audio[0].processedMediaId);
    expect(w.audio[0].rawMediaId).toBeTruthy();
    expect(w.audio[0].recordedAt).toEqual(new Date('2026-11-04T08:00:00Z'));
    expect(w.rebuilds[0]).toMatchObject({ consultationId: CID, codec: 'pcm_s16le' });
    expect(w.tenantSeen).toEqual([TENANT]);
    expect(w.blob.putObject).not.toHaveBeenCalled();
    expect(w.emitter.emit).toHaveBeenCalled();
  });

  it('AC-3: orders parts by session start, whatever order they were listed in', async () => {
    const w = world({
      jobs: [job('later', '2026-11-04T09:00:00Z'), job('early', '2026-11-04T08:00:00Z')],
      objects: { ...stored('later', 10_000), ...stored('early', 20_000) },
    });
    await one(w, { apply: true });
    expect(w.rebuilds).toHaveLength(1);
    expect(w.rebuilds[0].parts.map((part) => part.sttSessionId)).toEqual(['early', 'later']);
  });

  it('AC-5: a second run changes nothing', async () => {
    const w = world({ jobs: [job('s1', '2026-11-04T08:00:00Z')], objects: stored('s1', 60_000) });
    await one(w, { apply: true });
    const second = await one(w, { apply: true });

    expect(second.sessions).toMatchObject({ alreadyRegistered: 1, pending: 0, registered: 0 });
    expect(w.media).toHaveLength(1);
    expect(w.audio).toHaveLength(1);
    expect(w.rebuilds).toHaveLength(1);
  });

  it('AC-5: a run stopped before the manifest is finished by the next, reusing its rows', async () => {
    const opts: Options = { jobs: [job('s1', '2026-11-04T08:00:00Z')], objects: stored('s1', 60_000) };
    const w = world(opts);
    const impl = w.transcriptRecord.rebuildRecordingManifest.getMockImplementation()!;
    w.transcriptRecord.rebuildRecordingManifest.mockImplementationOnce(async () => {
      throw new Error('stopped');
    });

    const first = await one(w, { apply: true });
    expect(first.consultations.failed).toBe(1);
    expect(first.failures).toEqual([{ consultationId: CID, error: 'Error' }]);
    expect(w.audio).toHaveLength(1);

    w.transcriptRecord.rebuildRecordingManifest.mockImplementation(impl);
    const second = await one(w, { apply: true });
    expect(second.sessions.registered).toBe(1);
    expect(w.media).toHaveLength(1);
    expect(w.audio).toHaveLength(1);
    expect(w.containers).toHaveLength(1);
  });

  it('TASK-1153: an expired session is not registered again, whether or not its job remains', async () => {
    const w = world({ jobs: [job('gone', '2026-11-04T08:00:00Z')], objects: {} });
    const container = ContextItemFactory.CreateAudioRecording(TENANT, CID);
    container.metaData = {
      manifest: {
        codec: 'opus',
        totalMs: 20_000,
        parts: [{ audioRecordingId: 'a', mediaId: 'm', encounterSeq: 1, sttSessionId: 'gone', startMs: 0, durationMs: 20_000, expiredAt: '2026-11-05T00:00:00Z' }],
      },
    };
    w.containers.push(container);

    const report = await one(w, { apply: true });
    expect(report.sessions).toMatchObject({ pending: 0, registered: 0 });
    expect(w.rebuilds).toHaveLength(0);
    expect(w.media).toHaveLength(0);
  });

  it('keeps a part already in the manifest and places a backfilled one before it', async () => {
    const w = world({
      jobs: [job('live', '2026-11-04T20:00:00Z'), job('old', '2026-11-04T08:00:00Z')],
      objects: { ...stored('live', 20_000), ...stored('old', 60_000) },
    });
    const container = ContextItemFactory.CreateAudioRecording(TENANT, CID);
    container.metaData = {
      manifest: {
        codec: 'opus',
        totalMs: 20_000,
        parts: [{ audioRecordingId: 'a-live', mediaId: 'm-live', encounterSeq: 1, sttSessionId: 'live', startMs: 0, durationMs: 20_000 }],
      },
    };
    w.containers.push(container);

    const report = await one(w, { apply: true });
    expect(report.sessions).toMatchObject({ alreadyRegistered: 1, registered: 1 });
    expect(w.rebuilds[0].parts.map((part) => [part.sttSessionId, part.durationMs])).toEqual([
      ['old', 60_000],
      ['live', 20_000],
    ]);
    expect(w.audio.some((row) => row.sttSessionId === 'live')).toBe(false);
  });

  it('leaves a consultation alone when all its sessions are registered', async () => {
    const w = world({ jobs: [job('live', '2026-11-04T20:00:00Z')], objects: stored('live', 20_000) });
    const container = ContextItemFactory.CreateAudioRecording(TENANT, CID);
    container.metaData = {
      manifest: { codec: 'opus', totalMs: 20_000, parts: [{ audioRecordingId: 'a', mediaId: 'm', encounterSeq: 1, sttSessionId: 'live', startMs: 0, durationMs: 20_000 }] },
    };
    w.containers.push(container);
    await one(w, { apply: true });
    expect(w.transcriptRecord.rebuildRecordingManifest).not.toHaveBeenCalled();
  });

  it('AC-6: skips a tenant on NONE, without reading its audio', async () => {
    const w = world({ captureMode: 'NONE', jobs: [job('s1', '2026-11-04T08:00:00Z')], objects: stored('s1', 60_000) });
    const report = await one(w, { apply: true });
    expect(report.skipped).toBe('CAPTURE_NONE');
    expect(w.blob.listObjects).not.toHaveBeenCalled();
    expect(w.audio).toHaveLength(0);
  });

  it('AC-6: a platform default of NONE skips a tenant with no opinion', async () => {
    const w = world({ captureMode: null, platformMode: 'NONE', jobs: [job('s1', '2026-11-04T08:00:00Z')], objects: stored('s1', 60_000) });
    expect((await one(w, { apply: true })).skipped).toBe('CAPTURE_NONE');
  });

  it('AC-6: RAW_ONLY registers only raw', async () => {
    const w = world({ captureMode: 'RAW_ONLY', jobs: [job('s1', '2026-11-04T08:00:00Z')], objects: { ...stored('s1', 60_000), ...stored('s1', 60_000, 'processed') } });
    await one(w, { apply: true });
    expect(w.media.map((row) => row.uri)).toEqual([`s3://${BUCKET}/2026/11/04/streams/s1/raw/complete.wav`]);
    expect(w.audio[0].processedMediaId ?? null).toBeNull();
    expect(w.audio[0].mediaId).toBe(w.audio[0].rawMediaId);
  });

  it('AC-6: PROCESSED_ONLY registers only processed, and a session with only raw has no audio to register', async () => {
    const w = world({
      captureMode: 'PROCESSED_ONLY',
      jobs: [job('s1', '2026-11-04T08:00:00Z'), job('s2', '2026-11-04T09:00:00Z')],
      objects: { ...stored('s1', 60_000), ...stored('s1', 60_000, 'processed'), ...stored('s2', 60_000) },
    });
    const report = await one(w, { apply: true });
    expect(w.media.map((row) => row.uri)).toEqual([`s3://${BUCKET}/2026/11/04/streams/s1/processed/complete.wav`]);
    expect(report.sessions).toMatchObject({ registered: 1, noAudio: 1 });
  });

  it('AC-7: an unreadable capture setting skips the tenant', async () => {
    const w = world({ captureUnreadable: true, jobs: [job('s1', '2026-11-04T08:00:00Z')], objects: stored('s1', 60_000) });
    const report = await one(w, { apply: true });
    expect(report.skipped).toBe('CAPTURE_SETTING_UNREADABLE');
    expect(w.blob.listObjects).not.toHaveBeenCalled();
  });

  it('AC-8: refuses a folder whose job belongs to another tenant', async () => {
    const w = world({ jobs: [job('s1', '2026-11-04T08:00:00Z', { tenantId: OTHER })], objects: stored('s1', 60_000) });
    const report = await one(w, { apply: true });
    expect(report.sessions.tenantMismatch).toBe(1);
    expect(w.audio).toHaveLength(0);
  });

  it('AC-8: refuses a consultation of another tenant', async () => {
    const w = world({ consultationTenant: OTHER, jobs: [job('s1', '2026-11-04T08:00:00Z')], objects: stored('s1', 60_000) });
    const report = await one(w, { apply: true });
    expect(report.sessions.tenantMismatch).toBe(1);
    expect(w.audio).toHaveLength(0);
  });

  it('AC-8: refuses metadata naming another tenant', async () => {
    const w = world({
      metadata: { tenant_id: OTHER, consultation_id: CID },
      objects: { ...stored('s1', 60_000), '2026/11/04/streams/s1/metadata.json': 10 },
    });
    expect((await one(w, { apply: true })).sessions.tenantMismatch).toBe(1);
  });

  it('AC-9: counts a folder with no consultation and leaves it', async () => {
    const w = world({ objects: { ...stored('s1', 60_000), '2026/11/04/streams/s1/metadata.json': 10 }, metadata: { tenant_id: TENANT, consultation_id: null } });
    const report = await one(w, { apply: true });
    expect(report.sessions.noConsultation).toBe(1);
    expect(w.audio).toHaveLength(0);
    expect(w.blob.deleteObject).not.toHaveBeenCalled();
  });

  it('AC-9: a consultation that no longer exists is counted the same way', async () => {
    const w = world({ noConsultation: true, jobs: [job('s1', '2026-11-04T08:00:00Z')], objects: stored('s1', 60_000) });
    expect((await one(w, { apply: true })).sessions.noConsultation).toBe(1);
    expect(w.audio).toHaveLength(0);
  });

  it('uses metadata.json for a session with no job, when the consultation exists in the tenant', async () => {
    const w = world({ metadata: { tenant_id: TENANT, consultation_id: CID, created_at: '2026-11-04T07:00:00Z' }, objects: { ...stored('s1', 60_000), '2026/11/04/streams/s1/metadata.json': 10 } });
    const report = await one(w, { apply: true });
    expect(report.sessions.registered).toBe(1);
    expect(w.audio[0].recordedAt).toEqual(new Date('2026-11-04T07:00:00Z'));
    // No job binds it to an encounter: the live path's fallback.
    expect(w.audio[0].encounterSeq).toBe(2);
  });

  it('AC-10: skips a consultation still recording', async () => {
    const w = world({ status: ConsultationStatus.RECORDING, jobs: [job('s1', '2026-11-04T08:00:00Z')], objects: stored('s1', 60_000) });
    const report = await one(w, { apply: true });
    expect(report.consultations.active).toBe(1);
    expect(w.audio).toHaveLength(0);
  });

  it('AC-10: skips a consultation with a job still running', async () => {
    const w = world({ jobs: [job('s1', '2026-11-04T08:00:00Z', { status: TranscriptionJobStatus.PROCESSING })], objects: stored('s1', 60_000) });
    expect((await one(w, { apply: true })).consultations.active).toBe(1);
  });

  it('skips empty and unreadable WAVs by name', async () => {
    const empty = world({ jobs: [job('s1', '2026-11-04T08:00:00Z')], objects: stored('s1', 0) });
    expect((await one(empty, { apply: true })).sessions.noAudio).toBe(1);

    const bad = world({ jobs: [job('s1', '2026-11-04T08:00:00Z')], objects: stored('s1', 60_000), headerOverride: Buffer.alloc(44) });
    expect((await one(bad, { apply: true })).sessions.unreadableWav).toBe(1);
    expect(bad.audio).toHaveLength(0);
  });

  it('counts a session with a job but no stored audio', async () => {
    const w = world({ jobs: [job('s1', '2026-11-04T08:00:00Z')], objects: {} });
    expect((await one(w)).sessions.jobWithoutAudio).toBe(1);
  });

  it('reports raw as primary when the sides differ, and counts it', async () => {
    const w = world({ jobs: [job('s1', '2026-11-04T08:00:00Z')], objects: { ...stored('s1', 60_000), ...stored('s1', 30_000, 'processed') } });
    const report = await one(w, { apply: true });
    expect(report.sessions.sideMismatch).toBe(1);
    expect(w.audio[0].mediaId).toBe(w.audio[0].rawMediaId);
    expect(w.audio[0].duration).toBe(60_000);
  });

  it('--consultation narrows the run to one consultation', async () => {
    const other = '01900000-0000-7000-8000-0000000000c2';
    const w = world({
      jobs: [job('s1', '2026-11-04T08:00:00Z'), job('s2', '2026-11-04T08:00:00Z', { consultationId: other })],
      objects: { ...stored('s1', 60_000), ...stored('s2', 60_000) },
    });
    await one(w, { apply: true, consultationId: CID });
    expect(w.rebuilds.map((r) => r.consultationId)).toEqual([CID]);
  });

  it('--limit caps the consultations written', async () => {
    const other = '01900000-0000-7000-8000-0000000000c2';
    const w = world({
      jobs: [job('s1', '2026-11-04T08:00:00Z'), job('s2', '2026-11-04T08:00:00Z', { consultationId: other })],
      objects: { ...stored('s1', 60_000), ...stored('s2', 60_000) },
    });
    await one(w, { apply: true, limit: 1 });
    expect(w.rebuilds).toHaveLength(1);
  });

  it('--tenant narrows the run to one tenant', async () => {
    const w = world({ jobs: [job('s1', '2026-11-04T08:00:00Z')], objects: stored('s1', 60_000) });
    const report = await w.service.run({ apply: true, tenantId: OTHER });
    expect(report.tenants).toEqual([]);
    expect(w.audio).toHaveLength(0);
  });

  it('a report holds ids and counts only', async () => {
    const w = world({ jobs: [job('s1', '2026-11-04T08:00:00Z')], objects: stored('s1', 60_000) });
    const report = await w.service.run({ apply: false });
    expect(report).toMatchObject({ apply: false });
    expect(JSON.stringify(report)).not.toMatch(/complete\.wav|s3:/);
  });
});

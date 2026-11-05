/**
 * TASK-1152 — `rebuildRecordingManifest` lays a consultation's parts end to end in one version.
 * Used by the recording backfill; the live path stays on `appendRecordingPart`.
 */
import { describe, expect, it, vi } from 'vitest';
import { ContextItemFactory, ContextItemType } from '@arcaai/domains';
import { TranscriptRecordService, type RecordingManifest } from '../transcript-record.service';
import { buildRecordingTimeline } from '../../history/recording-timeline';

const TENANT = '01900000-0000-7000-8000-000000000001';
const CID = '01900000-0000-7000-8000-0000000000c1';

const part = (id: string, durationMs: number, encounterSeq = 1) => ({
  audioRecordingId: `audio-${id}`,
  mediaId: `media-${id}`,
  encounterSeq,
  sttSessionId: id,
  durationMs,
});

function world(opts: { cursorMs?: number; container?: boolean; manifest?: RecordingManifest } = {}) {
  const container = ContextItemFactory.CreateAudioRecording(TENANT, CID);
  if (opts.manifest) container.metaData = { manifest: opts.manifest };
  const consultation = { id: CID, tenantId: TENANT, recordingCursorMs: opts.cursorMs ?? 0 };
  const audio = new Map<string, { id: string; recordingStartMs: number | null; encounterSeq: number | null; sttSessionId: string | null }>();
  const encounters = new Map<number, { id: string; seq: number; recordingStartMs: number | null; recordingEndMs: number | null }>([
    [1, { id: 'enc-1', seq: 1, recordingStartMs: 0, recordingEndMs: 59_872 }],
    [2, { id: 'enc-2', seq: 2, recordingStartMs: 59_872, recordingEndMs: 119_872 }],
  ]);
  const versions: Array<{ versionNumber: number; metaData?: Record<string, unknown>; changeReason?: string | null }> = [];
  const calls: string[] = [];

  const contextItemRepository = {
    findAudioRecordings: vi.fn(async () => (opts.container === false ? [] : [container])),
    update: vi.fn(async (_id: string, item: unknown) => {
      calls.push('manifest');
      return item;
    }),
  };
  const contextItemVersionRepository = {
    getLatestVersionNumber: vi.fn(async () => versions.length),
    create: vi.fn(async (version: (typeof versions)[number]) => {
      versions.push(version);
      return version;
    }),
  };
  const consultationRepository = {
    findByIdOrNull: vi.fn(async () => ({ ...consultation })),
    advanceRecordingCursor: vi.fn(async (_id: string, delta: number) => {
      calls.push('cursor');
      consultation.recordingCursorMs += delta;
      return { startMs: consultation.recordingCursorMs - delta, endMs: consultation.recordingCursorMs };
    }),
  };
  const audioRecordingRepository = {
    findByIdOrNull: vi.fn(async (id: string) => {
      if (!audio.has(id)) audio.set(id, { id, recordingStartMs: null, encounterSeq: null, sttSessionId: null });
      return audio.get(id);
    }),
    update: vi.fn(async (_id: string, row: unknown) => {
      calls.push('audio');
      return row;
    }),
  };
  const encounterRepository = {
    findBySeq: vi.fn(async (_id: string, seq: number) => encounters.get(seq) ?? null),
    update: vi.fn(async (_id: string, row: unknown) => {
      calls.push('encounter');
      return row;
    }),
  };
  const emitter = { emit: vi.fn() };
  const uow = { runInTransaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})) };

  const service = new TranscriptRecordService(
    contextItemRepository as never,
    contextItemVersionRepository as never,
    consultationRepository as never,
    {} as never,
    audioRecordingRepository as never,
    emitter as never,
    { get: vi.fn(() => undefined) } as never,
    undefined,
    undefined,
    uow as never,
    encounterRepository as never,
  );
  return { service, container, consultation, audio, encounters, versions, calls, emitter };
}

describe('rebuildRecordingManifest (TASK-1152)', () => {
  it('lays parts end to end in the order given, with no overlap', async () => {
    const w = world({ cursorMs: 119_872 });
    const result = await w.service.rebuildRecordingManifest({
      consultationId: CID,
      codec: 'pcm_s16le',
      parts: [part('a', 60_003, 1), part('b', 60_003, 2)],
    });

    const manifest = (w.container.metaData as { manifest: RecordingManifest }).manifest;
    expect(manifest.parts.map((p) => [p.sttSessionId, p.startMs, p.durationMs])).toEqual([
      ['a', 0, 60_003],
      ['b', 60_003, 60_003],
    ]);
    expect(manifest.totalMs).toBe(120_006);
    expect(manifest.codec).toBe('pcm_s16le');
    expect(result).toMatchObject({ changed: true, totalMs: 120_006, versionNumber: 1 });
    expect(w.versions).toHaveLength(1);
    expect(w.versions[0].changeReason).toBe('recording_backfill');
  });

  it('keeps a long audio tail from covering the next session', async () => {
    const w = world({ cursorMs: 600_000 });
    await w.service.rebuildRecordingManifest({ consultationId: CID, codec: 'pcm_s16le', parts: [part('a', 4_235_000), part('b', 60_000)] });
    const { parts } = (w.container.metaData as { manifest: RecordingManifest }).manifest;
    expect(parts[1].startMs).toBe(parts[0].startMs + parts[0].durationMs);
  });

  it('places sessions that share a bound offset one after the other', async () => {
    const w = world();
    await w.service.rebuildRecordingManifest({ consultationId: CID, codec: 'pcm_s16le', parts: [part('mic-1', 30_000), part('mic-2', 30_000)] });
    const { parts } = (w.container.metaData as { manifest: RecordingManifest }).manifest;
    expect(parts.map((p) => p.startMs)).toEqual([0, 30_000]);
  });

  it('puts each segment at its part start plus its time within the session', async () => {
    const w = world({ cursorMs: 119_872 });
    await w.service.rebuildRecordingManifest({ consultationId: CID, codec: 'pcm_s16le', parts: [part('a', 60_003, 1), part('b', 60_003, 2)] });
    const { parts } = (w.container.metaData as { manifest: RecordingManifest }).manifest;

    const timeline = buildRecordingTimeline({ parts, bindings: new Map([['a', 0], ['b', 59_872]]) });
    // A stored t0Ms is the session's bound offset plus its session-relative start.
    expect(timeline.partOffset({ sttSessionId: 'b', t0Ms: 59_872 + 1_500 })).toBe(60_003 + 1_500);
    expect(timeline.sessionOffset('b', 1_500)).toBe(60_003 + 1_500);
  });

  it('moves the rows and encounter windows to the new timeline, before the manifest', async () => {
    const w = world({ cursorMs: 119_872 });
    await w.service.rebuildRecordingManifest({ consultationId: CID, codec: 'pcm_s16le', parts: [part('a', 60_003, 1), part('b', 60_003, 2)] });

    expect(w.audio.get('audio-b')).toMatchObject({ recordingStartMs: 60_003, encounterSeq: 2, sttSessionId: 'b' });
    expect(w.encounters.get(1)).toMatchObject({ recordingStartMs: 0, recordingEndMs: 60_003 });
    expect(w.encounters.get(2)).toMatchObject({ recordingStartMs: 60_003, recordingEndMs: 120_006 });
    // The manifest goes last: a run stopped before it is finished by the next run.
    expect(w.calls.at(-1)).toBe('manifest');
  });

  it('advances the cursor to the end of the audio', async () => {
    const w = world({ cursorMs: 119_872 });
    await w.service.rebuildRecordingManifest({ consultationId: CID, codec: 'pcm_s16le', parts: [part('a', 60_003), part('b', 60_003)] });
    expect(w.consultation.recordingCursorMs).toBe(120_006);
  });

  it('never moves the cursor back', async () => {
    const w = world({ cursorMs: 500_000 });
    await w.service.rebuildRecordingManifest({ consultationId: CID, codec: 'pcm_s16le', parts: [part('a', 60_000)] });
    expect(w.consultation.recordingCursorMs).toBe(500_000);
  });

  it('writes nothing when the manifest would not change', async () => {
    const manifest: RecordingManifest = {
      codec: 'pcm_s16le',
      totalMs: 60_000,
      parts: [{ audioRecordingId: 'audio-a', mediaId: 'media-a', encounterSeq: 1, sttSessionId: 'a', startMs: 0, durationMs: 60_000 }],
    };
    const w = world({ manifest, cursorMs: 60_000 });
    const result = await w.service.rebuildRecordingManifest({ consultationId: CID, codec: 'pcm_s16le', parts: [part('a', 60_000)] });

    expect(result).toMatchObject({ changed: false, totalMs: 60_000 });
    expect(w.versions).toHaveLength(0);
    expect(w.calls).toEqual([]);
    expect(w.emitter.emit).not.toHaveBeenCalled();
  });

  it('re-lays a live part that is already in the manifest, keeping its codec', async () => {
    const manifest: RecordingManifest = {
      codec: 'opus',
      totalMs: 20_000,
      parts: [{ audioRecordingId: 'audio-live', mediaId: 'media-live', encounterSeq: 1, sttSessionId: 'live', startMs: 60_000, durationMs: 20_000 }],
    };
    const w = world({ manifest, cursorMs: 80_000 });
    await w.service.rebuildRecordingManifest({ consultationId: CID, codec: 'pcm_s16le', parts: [part('old', 70_000), part('live', 20_000)] });

    const rebuilt = (w.container.metaData as { manifest: RecordingManifest }).manifest;
    expect(rebuilt.parts.map((p) => [p.sttSessionId, p.startMs])).toEqual([
      ['old', 0],
      ['live', 70_000],
    ]);
    expect(rebuilt.codec).toBe('opus');
    expect(w.consultation.recordingCursorMs).toBe(90_000);
  });

  it('refuses to drop a part the manifest already holds', async () => {
    const manifest: RecordingManifest = {
      codec: 'opus',
      totalMs: 20_000,
      parts: [{ audioRecordingId: 'audio-live', mediaId: 'media-live', encounterSeq: 1, sttSessionId: 'live', startMs: 0, durationMs: 20_000 }],
    };
    const w = world({ manifest });
    await expect(w.service.rebuildRecordingManifest({ consultationId: CID, codec: 'pcm_s16le', parts: [part('old', 70_000)] })).rejects.toThrow(/audio-live/);
    expect(w.versions).toHaveLength(0);
  });

  it('needs the recording item to exist', async () => {
    const w = world({ container: false });
    await expect(w.service.rebuildRecordingManifest({ consultationId: CID, codec: 'pcm_s16le', parts: [part('a', 1_000)] })).rejects.toThrow(ContextItemType.AUDIO_RECORDING);
  });
});

describe('expireRecordingParts (TASK-1153)', () => {
  const placed = (id: string, startMs: number, durationMs: number) => ({ ...part(id, durationMs), startMs });
  const manifest = (): RecordingManifest => ({ codec: 'pcm_s16le', totalMs: 3_000, parts: [placed('a', 0, 1_000), placed('b', 1_000, 2_000)] });

  it('marks the named parts in one new version, and keeps every position on the timeline', async () => {
    const w = world({ manifest: manifest() });
    const result = await w.service.expireRecordingParts({ consultationId: CID, sttSessionIds: ['a'] });

    const after = (w.container.metaData as { manifest: RecordingManifest }).manifest;
    expect(result).toEqual({ expired: 1, changed: true });
    expect(after.parts[0].expiredAt).toEqual(expect.any(String));
    expect(after.parts[1].expiredAt).toBeUndefined();
    expect(after.parts.map((p) => [p.startMs, p.durationMs])).toEqual([
      [0, 1_000],
      [1_000, 2_000],
    ]);
    expect(after.totalMs).toBe(3_000);
    expect(w.versions).toHaveLength(1);
    expect(w.versions[0].changeReason).toBe('recording_expired');
  });

  it('writes nothing when the parts are already expired, or the consultation has no manifest', async () => {
    const w = world({ manifest: manifest() });
    await w.service.expireRecordingParts({ consultationId: CID, sttSessionIds: ['a', 'b'] });
    const second = await w.service.expireRecordingParts({ consultationId: CID, sttSessionIds: ['a', 'b'] });
    expect(second).toEqual({ expired: 0, changed: false });
    expect(w.versions).toHaveLength(1);

    const none = world({ container: false });
    expect(await none.service.expireRecordingParts({ consultationId: CID, sttSessionIds: ['a'] })).toEqual({ expired: 0, changed: false });
  });

  it('a later rebuild keeps the mark', async () => {
    const w = world({ manifest: manifest() });
    await w.service.expireRecordingParts({ consultationId: CID, sttSessionIds: ['a'] });
    await w.service.rebuildRecordingManifest({ consultationId: CID, codec: 'pcm_s16le', parts: [part('b', 2_000), part('a', 1_000), part('c', 500)] });
    const after = (w.container.metaData as { manifest: RecordingManifest }).manifest;
    expect(after.parts.find((p) => p.sttSessionId === 'a')?.expiredAt).toEqual(expect.any(String));
    expect(after.parts.find((p) => p.sttSessionId === 'b')?.expiredAt).toBeUndefined();
  });
});

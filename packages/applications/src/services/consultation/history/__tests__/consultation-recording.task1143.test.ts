/**
 * TASK-1143 (AC-11, AC-13) — the recording read shared by `GET consultations/:id/recording` and
 * `GET admin/consultations/:id/recording`: one manifest shape, one 404, one signing rule.
 */
import { NotFoundException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readConsultationRecording, recordingManifestOf, RECORDING_NOT_READY_CODE } from '../consultation-recording';

const CID = 'cons-1';
const manifest = {
  codec: 'opus',
  totalMs: 5_000,
  parts: [
    { audioRecordingId: 'ar-1', mediaId: 'm-1', encounterSeq: 1, sttSessionId: 's1', startMs: 0, durationMs: 3_000 },
    { audioRecordingId: 'ar-2', mediaId: 'm-2', encounterSeq: 2, sttSessionId: 's2', startMs: 3_000, durationMs: 2_000 },
  ],
};
const container = { id: 'rec-item', currentVersionNumber: 3, metadata: { manifest } };

const media = { fetchById: vi.fn() };
const blob = { presignGet: vi.fn() };
const logger = { warn: vi.fn() };

beforeEach(() => {
  vi.clearAllMocks();
  media.fetchById.mockImplementation(async (id: string) => ({ id, uri: `s3://hope-audio/${id}.ogg` }));
  blob.presignGet.mockImplementation(async ({ key }: { key: string }) => `https://store/${key}?sig`);
});

describe('recordingManifestOf', () => {
  it('reads the manifest, and is null without parts', () => {
    expect(recordingManifestOf({ manifest })).toMatchObject({ codec: 'opus', totalMs: 5_000 });
    expect(recordingManifestOf({ manifest: { codec: 'opus' } })).toBeNull();
    expect(recordingManifestOf(undefined)).toBeNull();
  });
});

describe('readConsultationRecording', () => {
  it('answers each part with a presigned URL and never the media id', async () => {
    const result = await readConsultationRecording(CID, [container], { media, blob, logger });

    expect(result).toMatchObject({ contextItemId: 'rec-item', versionNumber: 3, codec: 'opus', totalMs: 5_000 });
    expect(result.parts).toEqual([
      expect.objectContaining({ audioRecordingId: 'ar-1', encounterSeq: 1, startMs: 0, durationMs: 3_000, url: 'https://store/m-1.ogg?sig' }),
      expect.objectContaining({ audioRecordingId: 'ar-2', encounterSeq: 2, startMs: 3_000, durationMs: 2_000, url: 'https://store/m-2.ogg?sig' }),
    ]);
    expect(typeof result.parts[0].expiresAt).toBe('string');
    expect(JSON.stringify(result)).not.toContain('"mediaId"');
  });

  it('is 404 RECORDING_NOT_READY when no container holds a manifest', async () => {
    const error = await readConsultationRecording(CID, [{ id: 'empty', metadata: {} }], { media, blob, logger }).catch((e) => e);
    expect(error).toBeInstanceOf(NotFoundException);
    expect((error as NotFoundException).getResponse()).toMatchObject({ code: RECORDING_NOT_READY_CODE });
  });

  it('a part that cannot be signed answers nulls and the rest still play', async () => {
    blob.presignGet.mockImplementationOnce(async () => {
      throw new Error('store down');
    });
    const result = await readConsultationRecording(CID, [container], { media, blob, logger });
    expect(result.parts[0]).toMatchObject({ url: null, expiresAt: null });
    expect(result.parts[1].url).toContain('m-2');
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it('a part with no stored object answers nulls without signing', async () => {
    media.fetchById.mockResolvedValue({ uri: null });
    const result = await readConsultationRecording(CID, [container], { media, blob, logger });
    expect(result.parts.every((part) => part.url === null && part.expiresAt === null)).toBe(true);
    expect(blob.presignGet).not.toHaveBeenCalled();
  });

  it('unwired storage answers nulls rather than failing the read', async () => {
    const result = await readConsultationRecording(CID, [container], { logger });
    expect(result.parts.every((part) => part.url === null)).toBe(true);
  });
});

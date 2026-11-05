import { GoneException, NotFoundException } from '@nestjs/common';
import type { ConsultationRecording } from '@arcaai/types';
import { parseStorageUri } from '../../../common/storage-uri';
import type { IBlobStorageService } from '../../baseServices/storage/IBlobStorageService';
import type { IMediaService } from '../../media/media/IMediaService';
import type { RecordingManifest } from '../transcript-record/transcript-record.service';

/** 404 for a consultation with no recorded audio yet (vs a missing consultation). */
export const RECORDING_NOT_READY_CODE = 'RECORDING_NOT_READY';

/** TASK-1153 — 410 once retention has removed every part of the audio. */
export const RECORDING_EXPIRED_CODE = 'RECORDING_EXPIRED';

/**
 * Lifetime of a presigned read of a stored consultation file. Mirrors the other presigned media
 * reads (`StorageController`, the context timeline): long enough to play a consultation through.
 */
export const PRESIGNED_READ_TTL_SECONDS = 3600;

/** The AUDIO_RECORDING item, as whichever read loaded it. */
export interface RecordingContainer {
  id: string;
  currentVersionNumber?: number;
  metadata?: Record<string, unknown>;
}

export interface RecordingReadDeps {
  media?: Pick<IMediaService, 'fetchById'>;
  blob?: Pick<IBlobStorageService, 'presignGet'>;
  logger: { warn(message: unknown): void };
}

/** The manifest the transcript-record service keeps on the item (`metaData.manifest`), or null. */
export function recordingManifestOf(metadata: Record<string, unknown> | undefined): RecordingManifest | null {
  const manifest = metadata?.manifest as Partial<RecordingManifest> | undefined;
  if (!manifest || !Array.isArray(manifest.parts)) return null;
  return {
    codec: typeof manifest.codec === 'string' ? manifest.codec : null,
    totalMs: typeof manifest.totalMs === 'number' ? manifest.totalMs : 0,
    parts: manifest.parts,
  };
}

/**
 * The recording, part by part, each with a fresh presigned URL. 404 `RECORDING_NOT_READY` when there is
 * none, 410 `RECORDING_EXPIRED` when retention removed all of it. An expired part is left out, and the
 * others keep their positions.
 */
export async function readConsultationRecording(
  consultationId: string,
  containers: readonly RecordingContainer[],
  deps: RecordingReadDeps,
): Promise<ConsultationRecording> {
  const recording = containers
    .map((item) => ({ item, manifest: recordingManifestOf(item.metadata) }))
    .find((candidate): candidate is { item: RecordingContainer; manifest: RecordingManifest } => candidate.manifest !== null);
  if (!recording) {
    throw new NotFoundException({ code: RECORDING_NOT_READY_CODE, message: `Consultation ${consultationId} has no recorded audio yet.` });
  }

  const liveParts = recording.manifest.parts.filter((part) => !part.expiredAt);
  if (recording.manifest.parts.length > 0 && liveParts.length === 0) {
    throw new GoneException({ code: RECORDING_EXPIRED_CODE, message: `The audio of consultation ${consultationId} has passed its retention period and was removed.` });
  }

  const parts = await Promise.all(
    liveParts.map(async (part) => ({
      audioRecordingId: part.audioRecordingId,
      encounterSeq: part.encounterSeq,
      startMs: part.startMs,
      durationMs: part.durationMs,
      ...(await presignRecordingPart(consultationId, part.mediaId, deps)),
    })),
  );
  return {
    contextItemId: recording.item.id,
    versionNumber: recording.item.currentVersionNumber ?? 1,
    codec: recording.manifest.codec,
    totalMs: recording.manifest.totalMs,
    parts,
  };
}

/** A presigned GET for one part's stored object; a part that cannot be signed answers nulls. */
async function presignRecordingPart(
  consultationId: string,
  mediaId: string,
  deps: RecordingReadDeps,
): Promise<{ url: string | null; expiresAt: string | null }> {
  try {
    if (!deps.media || !deps.blob) throw new Error('Media or blob storage is not wired on this gateway');
    const media = await deps.media.fetchById(mediaId);
    const location = parseStorageUri(media?.uri);
    if (!location) return { url: null, expiresAt: null };
    const expiresAt = new Date(Date.now() + PRESIGNED_READ_TTL_SECONDS * 1000).toISOString();
    const url = await deps.blob.presignGet({ bucket: location.bucket, key: location.key, expiresInSeconds: PRESIGNED_READ_TTL_SECONDS });
    return { url, expiresAt };
  } catch (error) {
    deps.logger.warn({
      message: 'recording part could not be presigned',
      consultationId,
      mediaId,
      error: error instanceof Error ? error.message : String(error),
    });
    return { url: null, expiresAt: null };
  }
}

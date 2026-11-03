/**
 * TASK-1143 F1 — `AudioRecording` keeps identity, ownership and `createdAt`, and nothing else from the
 * base model: it has no `_version`, `updatedAt`, `createdBy` or `updatedBy` column. A key that is not a
 * column makes the Prisma `create` fail, and `internal/stt/audio-records` is the only writer of the
 * recording manifest.
 */
import { describe, expect, it } from 'vitest';
import { Prisma } from '@arcaai/database';
import { removeNullValues } from '../../../../common/removeNullValues';
import { AudioRecordingFactory } from '../../../../factories/generated/core/AudioRecordingFactory';
import { AudioRecordingEntityMapper } from '../AudioRecordingEntityMapper';

const COLUMNS = Object.keys(Prisma.AudioRecordingScalarFieldEnum);

describe('AudioRecordingEntityMapper writes only columns of AudioRecording', () => {
  const mapper = new AudioRecordingEntityMapper();
  const entity = () =>
    AudioRecordingFactory.CreateAudioRecording({
      tenantId: '00000000-0000-0000-0000-000000000001',
      contextItemId: 'ctx-1',
      mediaId: 'media-1',
      duration: 4000,
      codec: 'pcm',
      sttSessionId: 'session-1',
    });

  it('create payload: every key is a column', () => {
    const payload = removeNullValues(mapper.toPersistence(entity()));
    // Prisma ignores `undefined`, which is how an unloaded relation arrives here.
    const written = Object.entries(payload).flatMap(([key, value]) => (value === undefined ? [] : [key]));
    expect(written.filter((key) => !COLUMNS.includes(key))).toEqual([]);
    expect(payload).toMatchObject({ tenantId: '00000000-0000-0000-0000-000000000001', contextItemId: 'ctx-1', mediaId: 'media-1', duration: 4000 });
    expect(payload).toHaveProperty('id');
    expect(payload).toHaveProperty('createdAt');
  });

  it('update payload: tracked changes only, each a column', () => {
    const recording = entity();
    recording.encounterSeq = 2;
    recording.recordingStartMs = 4000;

    const changes = mapper.toPersistenceChanges(recording);
    expect(changes).toEqual({ encounterSeq: 2, recordingStartMs: 4000 });
  });
});

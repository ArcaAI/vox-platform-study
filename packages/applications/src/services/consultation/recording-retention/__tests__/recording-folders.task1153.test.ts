/** TASK-1153 — how a recordings bucket's keys group into the folders retention may act on. */
import { describe, expect, it } from 'vitest';
import { groupRecordingFolders } from '../recording-folders';

const at = new Date('2026-10-01T00:00:00Z');
const object = (key: string, size = 10, lastModified: Date | undefined = at) => ({ key, size, lastModified });

describe('groupRecordingFolders', () => {
  it('groups a session by day and id, with its size and newest object', () => {
    const newer = new Date('2026-10-02T00:00:00Z');
    const [folder] = groupRecordingFolders([
      object('2026/10/01/streams/s1/raw/complete.wav', 100),
      object('2026/10/01/streams/s1/raw/chunks/0.pcm', 5, newer),
      object('2026/10/01/streams/s1/metadata.json', 1),
    ]);
    expect(folder).toMatchObject({ prefix: '2026/10/01/streams/s1/', kind: 'stream', id: 's1', bytes: 106, newestAt: newer });
    expect(folder.metadataKey).toBe('2026/10/01/streams/s1/metadata.json');
    expect(folder.objects).toHaveLength(3);
  });

  it('keeps the two day folders of a session that crossed midnight apart', () => {
    const folders = groupRecordingFolders([object('2026/10/01/streams/s1/metadata.json'), object('2026/10/02/streams/s1/metadata.json')]);
    expect(folders.map((folder) => folder.prefix)).toEqual(['2026/10/01/streams/s1/', '2026/10/02/streams/s1/']);
  });

  it('recognises batch job, consultation and attachment folders at any depth', () => {
    const folders = groupRecordingFolders([
      object('2026/10/jobs/j1/raw/a.wav'),
      object('2026/10/01/jobs/j2/metadata.json'),
      object('2026/10/01/consultations/c1/j3/raw/a.wav'),
      object('consultations/c2/attachments/a1/file.pdf'),
    ]);
    expect(folders.map(({ kind, id, prefix }) => ({ kind, id, prefix }))).toEqual([
      { kind: 'consultation', id: 'c1', prefix: '2026/10/01/consultations/c1/' },
      { kind: 'job', id: 'j2', prefix: '2026/10/01/jobs/j2/' },
      { kind: 'job', id: 'j1', prefix: '2026/10/jobs/j1/' },
      { kind: 'attachment', id: 'c2', prefix: 'consultations/c2/attachments/' },
    ]);
  });

  it('reads the attachment key the platform writes, one folder per consultation and purpose', () => {
    const folders = groupRecordingFolders([
      object('consultations/2026/09/c1/attachments/a1/a1.wav'),
      object('consultations/2026/09/c1/feedback/a2/a2.wav'),
      object('consultations/2026/09/c2/attachments/a3/a3.wav'),
    ]);
    expect(folders.map(({ kind, id, prefix }) => ({ kind, id, prefix }))).toEqual([
      { kind: 'attachment', id: 'c1', prefix: 'consultations/2026/09/c1/attachments/' },
      { kind: 'attachment', id: 'c1', prefix: 'consultations/2026/09/c1/feedback/' },
      { kind: 'attachment', id: 'c2', prefix: 'consultations/2026/09/c2/attachments/' },
    ]);
  });

  it('never reads a year in a key as a consultation id', () => {
    const [folder] = groupRecordingFolders([object('consultations/2026/09/c1/other/file.bin')]);
    expect(folder).toMatchObject({ kind: 'unknown', prefix: 'consultations/2026/09/c1/other/file.bin' });
  });

  it('puts a key of any other shape in an unknown folder of its own, never with a neighbour', () => {
    const folders = groupRecordingFolders([object('loose/file.bin'), object('other.bin')]);
    expect(folders.map(({ kind, prefix }) => ({ kind, prefix }))).toEqual([
      { kind: 'unknown', prefix: 'loose/file.bin' },
      { kind: 'unknown', prefix: 'other.bin' },
    ]);
  });

  it('answers no newest time when any object has none, so an age rule cannot pass', () => {
    const [folder] = groupRecordingFolders([object('2026/10/01/streams/s1/a'), { key: '2026/10/01/streams/s1/b', size: 1 }]);
    expect(folder.newestAt).toBeNull();
  });
});

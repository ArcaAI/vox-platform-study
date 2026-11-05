import type { BlobObjectSummary } from '../../baseServices/storage/providers/IBlobStorageProvider';

export type RecordingFolderKind = 'stream' | 'job' | 'consultation' | 'attachment' | 'unknown';

/** One unit of a recordings bucket that retention decides on as a whole. No I/O here. */
export interface RecordingFolder {
  prefix: string;
  kind: RecordingFolderKind;
  id: string;
  objects: BlobObjectSummary[];
  bytes: number;
  /** Null when any object has no time, so an age rule can never pass on a guess. */
  newestAt: Date | null;
  metadataKey?: string;
}

const STREAM = /^(\d{4}\/\d{2}\/\d{2}\/streams\/([^/]+)\/)/;
const JOB = /^((?:[^/]+\/)*?jobs\/([^/]+)\/)/;
// `buildAttachmentObjectKey` writes `consultations/{yyyy}/{MM}/{id}/{attachments|feedback}/`, and audio attachments land in
// the recordings bucket. Older keys have no date. A year is never an id: it would make one folder of a year's attachments.
const ATTACHMENT = /^((?:[^/]+\/)*?consultations\/(?:\d{4}\/\d{2}\/)?([^/]+)\/(?:attachments|feedback)\/)/;
const CONSULTATION = /^((?:[^/]+\/)*?consultations\/(?!\d{4}\/)([^/]+)\/)/;

function folderOf(key: string): { prefix: string; kind: RecordingFolderKind; id: string } {
  const shapes: [RegExp, RecordingFolderKind][] = [
    [STREAM, 'stream'],
    [JOB, 'job'],
    [ATTACHMENT, 'attachment'],
    [CONSULTATION, 'consultation'],
  ];
  for (const [shape, kind] of shapes) {
    const match = shape.exec(key);
    if (match) return { prefix: match[1], kind, id: match[2] };
  }
  return { prefix: key, kind: 'unknown', id: key };
}

/** A session that crossed midnight has a folder per day, and each is its own entry. Sorted by prefix. */
export function groupRecordingFolders(objects: readonly BlobObjectSummary[]): RecordingFolder[] {
  const folders = new Map<string, RecordingFolder>();
  for (const object of objects) {
    const { prefix, kind, id } = folderOf(object.key);
    let folder = folders.get(prefix);
    if (!folder) {
      folder = { prefix, kind, id, objects: [], bytes: 0, newestAt: new Date(0) };
      folders.set(prefix, folder);
    }
    folder.objects.push(object);
    folder.bytes += object.size;
    if (kind === 'stream' && object.key === `${prefix}metadata.json`) folder.metadataKey = object.key;
    const known = object.lastModified;
    folder.newestAt = known && folder.newestAt ? (known > folder.newestAt ? known : folder.newestAt) : null;
  }
  return [...folders.values()].sort((a, b) => a.prefix.localeCompare(b.prefix));
}

/** The fields retention reads from a session's `metadata.json`. Null when it cannot be parsed. */
export function parseSessionMetadata(body: Buffer): { tenantId?: string; consultationId?: string } | null {
  try {
    const parsed = JSON.parse(body.toString('utf8')) as Record<string, unknown>;
    return {
      tenantId: typeof parsed.tenant_id === 'string' ? parsed.tenant_id : undefined,
      consultationId: typeof parsed.consultation_id === 'string' ? parsed.consultation_id : undefined,
    };
  } catch {
    return null;
  }
}

/** `in` filters, a bounded number of ids at a time. */
export async function findInChunks<T>(ids: readonly string[], read: (chunk: string[]) => Promise<T[]>, size = 500): Promise<T[]> {
  const rows: T[] = [];
  for (let start = 0; start < ids.length; start += size) {
    rows.push(...(await read(ids.slice(start, start + size))));
  }
  return rows;
}

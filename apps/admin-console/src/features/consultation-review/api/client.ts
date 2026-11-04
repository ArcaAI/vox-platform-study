/**
 * Consultation-review client. Gateway-relative — the shared core
 * prepends the `/api/hope` BFF mount, so nothing here reaches the gateway direct.
 *
 * There is no review route: the screen composes the session-detail reads, each already gated,
 * tenant-checked and audited with ids and counts.
 */
import type {
  ActivityItemEntry,
  AdminNoteProvenance,
  ConsultationActivityPage,
  ConsultationTranscriptPage,
  ConsultationTranscriptSegment,
  ItemVersionDetail,
} from '@arcaai/types';
import { getJson } from '@/shared/api';
import { buildReviewClaims, citedSegmentSeqs } from '../lib/review-claims';
import type { ConsultationReview } from './types';

const base = (id: string) => `admin/consultations/${encodeURIComponent(id)}`;

/** The gateway's ceilings for one activity or transcript page. */
const ACTIVITY_PAGE_MAX = 100;
export const TRANSCRIPT_PAGE_MAX = 50;

async function readNewestNote(id: string): Promise<ActivityItemEntry | null> {
  let newest: ActivityItemEntry | null = null;
  let cursor: string | undefined;
  do {
    const page = await getJson<ConsultationActivityPage>(`${base(id)}/activity`, { kinds: 'NOTE', grouping: 'none', limit: ACTIVITY_PAGE_MAX, cursor });
    for (const entry of page.items) {
      if (entry.entryType === 'item' && (!newest || Date.parse(entry.occurredAt) > Date.parse(newest.occurredAt))) newest = entry;
    }
    cursor = page.hasMore && page.nextCursor ? page.nextCursor : undefined;
  } while (cursor);
  return newest;
}

/** The feed leaves `content` out at its decrypt cap, which means "not loaded" rather than "empty". */
async function readNoteText(id: string, note: ActivityItemEntry): Promise<string | null> {
  if ('content' in note.latestVersion) return note.latestVersion.content ?? null;
  const version = await getJson<ItemVersionDetail>(`${base(id)}/items/${encodeURIComponent(note.id)}/versions/${note.latestVersion.number}`);
  return version.content ?? null;
}

export function getConsultationTranscriptPage(id: string, cursor?: string): Promise<ConsultationTranscriptPage> {
  return getJson(`${base(id)}/transcript`, { cursor, limit: TRANSCRIPT_PAGE_MAX });
}

async function readSegmentsBySeq(id: string, seqs: readonly number[]): Promise<ConsultationTranscriptSegment[]> {
  const chunks: number[][] = [];
  for (let start = 0; start < seqs.length; start += TRANSCRIPT_PAGE_MAX) chunks.push(seqs.slice(start, start + TRANSCRIPT_PAGE_MAX));
  const pages = await Promise.all(chunks.map((chunk) => getJson<ConsultationTranscriptPage>(`${base(id)}/transcript`, { seqs: chunk.join(','), limit: TRANSCRIPT_PAGE_MAX })));
  return pages.flatMap((page) => page.items);
}

/** The newest note + the claim/evidence map for one consultation. */
export async function getConsultationReview(consultationId: string): Promise<ConsultationReview> {
  const note = await readNewestNote(consultationId);
  if (!note) return { consultationId, noteId: null, claims: [] };
  const content = await readNoteText(consultationId, note);
  const [provenance, segments] = await Promise.all([
    getJson<AdminNoteProvenance>(`${base(consultationId)}/notes/${encodeURIComponent(note.id)}/provenance`),
    readSegmentsBySeq(consultationId, citedSegmentSeqs(content)),
  ]);
  return { consultationId, noteId: note.id, claims: buildReviewClaims(content, provenance.citationsMap, provenance.citedSegments, segments) };
}

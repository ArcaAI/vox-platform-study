import type { AdminCitedSegment } from '@arcaai/types';
import type { NoteClaim } from '@/shared/consultation-note/note-claims';

export { parseNoteClaims, type NoteClaim, type NoteSection } from '@/shared/consultation-note/note-claims';

export interface EvidenceClaim {
  text: string;
  offsets: number[];
}

/** `citationsMap.claims[].evidence[].segmentId`, placed through the provenance's cited segments. */
export function provenanceClaimOffsets(citationsMap: unknown, citedSegments: readonly AdminCitedSegment[]): EvidenceClaim[] {
  const claims = (citationsMap as { claims?: unknown } | null | undefined)?.claims;
  if (!Array.isArray(claims)) return [];
  const offsetById = new Map(citedSegments.flatMap((segment) => (segment.recordingOffsetMs === null ? [] : [[segment.id, segment.recordingOffsetMs] as const])));
  const placed: EvidenceClaim[] = [];
  for (const claim of claims as { text?: unknown; evidence?: unknown }[]) {
    if (typeof claim?.text !== 'string' || !Array.isArray(claim.evidence)) continue;
    const offsets = (claim.evidence as { segmentId?: unknown }[]).flatMap((span) => {
      const offset = typeof span?.segmentId === 'string' ? offsetById.get(span.segmentId) : undefined;
      return offset === undefined ? [] : [offset];
    });
    if (offsets.length > 0) placed.push({ text: claim.text, offsets });
  }
  return placed;
}

/** Where a claim's source plays. Empty means the note gives it no source that can be placed. */
export function claimOffsets(claim: Pick<NoteClaim, 'text' | 'segmentSeqs'>, offsetBySeq: ReadonlyMap<number, number>, evidence: readonly EvidenceClaim[]): number[] {
  const fromLabels = claim.segmentSeqs.flatMap((seq) => {
    const offset = offsetBySeq.get(seq);
    return offset === undefined ? [] : [offset];
  });
  if (fromLabels.length > 0) return [...new Set(fromLabels)];
  const text = claim.text.toLowerCase();
  return [...new Set(evidence.filter((candidate) => text.includes(candidate.text.toLowerCase())).flatMap((candidate) => candidate.offsets))];
}

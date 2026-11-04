import type { AdminCitedSegment, ConsultationTranscriptSegment } from '@arcaai/types';
import { parseNoteClaims } from '@/shared/consultation-note/note-claims';
import type { EvidenceSpan } from './transcript-highlights';

/**
 * A note, read as claims with their sources. A line's inline `[S7 E1]` label is its source. Without
 * one, `citationsMap.claims` may still hold evidence, but those entries are named-entity mentions, so
 * a match grounds some words of the line and not the line itself: it is `partial`, never `cited`.
 */
export type ClaimSource = 'cited' | 'partial' | 'other' | 'none';

/** Words the provenance found in the transcript. Its segment ids are a different identity from `ConsultationTranscriptSegment.id`. */
export interface ReviewQuote {
  text: string;
  speaker: string | null;
  /** Null when the evidence names no segment (a consultation with more than one transcript) or the segment has no time. */
  offsetMs: number | null;
}

export interface ReviewClaim {
  id: string;
  text: string;
  section: string | null;
  source: ClaimSource;
  segments: ConsultationTranscriptSegment[];
  quotes: ReviewQuote[];
  /** Labels naming an attachment or a recap rather than a segment, such as `A2`. */
  otherSources: string[];
  /** The provenance's lowest score for the words matched, when it has one. */
  confidence: number | null;
}

interface RawEvidence {
  startOffset?: unknown;
  quote?: unknown;
  segmentId?: unknown;
}

interface EvidenceEntry {
  pattern: RegExp;
  confidence: number | null;
  quotes: ReviewQuote[];
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Whole words, in any script: `BP` must not match inside "subpart". */
const wholeWords = (text: string) => new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(text)}(?![\\p{L}\\p{N}])`, 'iu');

function evidenceEntries(citationsMap: unknown, citedSegments: readonly AdminCitedSegment[]): EvidenceEntry[] {
  const claims = (citationsMap as { claims?: unknown } | null | undefined)?.claims;
  if (!Array.isArray(claims)) return [];
  const byId = new Map(citedSegments.map((segment) => [segment.id, segment]));
  const entries: EvidenceEntry[] = [];
  for (const claim of claims as ({ text?: unknown; confidence?: unknown; evidence?: unknown } | null)[]) {
    if (typeof claim?.text !== 'string' || !claim.text.trim() || !Array.isArray(claim.evidence)) continue;
    const quotes = (claim.evidence as RawEvidence[]).flatMap((span): ReviewQuote[] => {
      // The harness writes -1 for a mention it could not place in the transcript.
      if (typeof span?.quote !== 'string' || !span.quote.trim() || (typeof span.startOffset === 'number' && span.startOffset < 0)) return [];
      const segment = typeof span.segmentId === 'string' ? byId.get(span.segmentId) : undefined;
      return [{ text: span.quote, speaker: segment?.speaker ?? null, offsetMs: segment?.recordingOffsetMs ?? segment?.t0Ms ?? null }];
    });
    if (quotes.length > 0) entries.push({ pattern: wholeWords(claim.text.trim()), confidence: typeof claim.confidence === 'number' ? claim.confidence : null, quotes });
  }
  return entries;
}

/** The segment numbers a note's labels name, ascending. */
export function citedSegmentSeqs(content: string | null | undefined): number[] {
  const seqs = parseNoteClaims(content).flatMap((section) => section.claims.flatMap((claim) => claim.segmentSeqs));
  return [...new Set(seqs)].sort((a, b) => a - b);
}

export function buildReviewClaims(
  content: string | null | undefined,
  citationsMap: unknown,
  citedSegments: readonly AdminCitedSegment[],
  segments: readonly ConsultationTranscriptSegment[],
): ReviewClaim[] {
  const segmentBySeq = new Map(segments.map((segment) => [segment.idx, segment]));
  const entries = evidenceEntries(citationsMap, citedSegments);
  return parseNoteClaims(content).flatMap((section) =>
    section.claims
      .filter((claim) => claim.isClaim)
      .map((claim): ReviewClaim => {
        const cited = [...new Set(claim.segmentSeqs)].flatMap((seq) => segmentBySeq.get(seq) ?? []);
        const matched = entries.filter((entry) => entry.pattern.test(claim.text));
        const scores = matched.flatMap((entry) => entry.confidence ?? []);
        const quotes = matched.flatMap((entry) => entry.quotes);
        return {
          id: claim.id,
          text: claim.text,
          section: section.heading,
          source: cited.length > 0 ? 'cited' : quotes.length > 0 ? 'partial' : claim.otherSources.length > 0 ? 'other' : 'none',
          segments: cited,
          quotes,
          otherSources: claim.otherSources,
          confidence: scores.length > 0 ? Math.min(...scores) : null,
        };
      }),
  );
}

/** Where the quoted words sit in a segment's text. */
export function quoteSpans(text: string, quotes: readonly string[]): EvidenceSpan[] {
  const haystack = text.toLowerCase();
  // Lower-casing can change a string's length in a few scripts, and these offsets index the original.
  if (haystack.length !== text.length) return [];
  return quotes.flatMap((quote) => {
    const needle = quote.toLowerCase();
    const spans: EvidenceSpan[] = [];
    if (!needle) return spans;
    for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + needle.length)) {
      spans.push({ startOffset: at, endOffset: at + needle.length });
    }
    return spans;
  });
}

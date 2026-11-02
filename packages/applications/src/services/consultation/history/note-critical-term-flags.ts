/**
 * A note's critical-term flags, tied to the lines that cite them.
 *
 * Two sources: a transcript segment's flags (`metaData.criticalTermFlags`, positions only, so the span
 * is sliced from the decrypted segment), reached through the note's own citations; and the harness's
 * side check (`lateralityFlags` in the encrypted coverage report). Everything here reads: a flag is
 * data about the text, and the note is repeated as stored, never changed.
 */

export const NOTE_CRITICAL_TERM_FLAG_SOURCES = ['transcript', 'laterality'] as const;
export type NoteCriticalTermFlagSource = (typeof NOTE_CRITICAL_TERM_FLAG_SOURCES)[number];

export interface NoteCriticalTermFlag {
  source: NoteCriticalTermFlagSource;
  kind: string;
  reason: string;
  /** The flagged words. PHI. */
  text: string;
  /** The segment label or labels the flag rests on (`S12`, `S14, S15`). */
  label: string;
}

export interface NoteFlaggedLine {
  /** 0-based index of the line in the note, split on `\n`. */
  lineIndex: number;
  /** The line exactly as the note stores it. PHI. */
  line: string;
  flags: NoteCriticalTermFlag[];
}

export interface NoteCriticalTermFlags {
  noteId: string;
  consultationId: string;
  /** `false` when the note's text could not be read. */
  available: boolean;
  counts: {
    flaggedLines: number;
    flags: number;
    /** Every flag on the consultation's unedited transcript segments, cited or not. */
    transcriptFlags: number;
  };
  lines: NoteFlaggedLine[];
}

export interface FlaggedSegment {
  segmentSeq: number;
  text: string | null;
  flags: ReadonlyArray<{ kind: string; reason: string; start: number; end: number }>;
}

const CITATION = /\[([^\]]*\bS\d+[^\]]*)\]/g;
const SEGMENT_RANGE = /\bS(\d+)\s*-\s*S?(\d+)\b/g;
const SEGMENT_LABEL = /\bS(\d+)\b/g;
/** A garbled range must not make a read walk millions of numbers. */
const MAX_RANGE_LENGTH = 500;

/** The segment numbers `text`'s citation brackets name, in order, once each. */
export function citedSegmentSeqs(text: string): number[] {
  const seqs = new Set<number>();
  for (const [, body] of text.matchAll(CITATION)) {
    for (const [, first, last] of body.matchAll(SEGMENT_RANGE)) {
      const [from, to] = [Number(first), Number(last)];
      if (to - from > MAX_RANGE_LENGTH) continue;
      for (let seq = from; seq <= to; seq += 1) seqs.add(seq);
    }
    for (const [, seq] of body.replace(SEGMENT_RANGE, '').matchAll(SEGMENT_LABEL)) seqs.add(Number(seq));
  }
  return [...seqs];
}

/** The span at code-point offsets, the unit `apps/stt` and the harness count in. Null when it does not fit. */
function codePointSlice(text: string | null, start: number, end: number): string | null {
  if (text === null || start >= end) return null;
  const points = Array.from(text);
  return end <= points.length ? points.slice(start, end).join('') : null;
}

interface StoredLateralityFlag {
  kind: string;
  reason: string;
  start: number;
  end: number;
  text: string;
  labels: string[];
}

function lateralityFlagsOf(report: unknown): StoredLateralityFlag[] {
  const flags = (report as { lateralityFlags?: unknown } | null)?.lateralityFlags;
  if (!Array.isArray(flags)) return [];
  return flags.filter(
    (flag): flag is StoredLateralityFlag =>
      typeof flag?.text === 'string' &&
      flag.text.length > 0 &&
      typeof flag.kind === 'string' &&
      typeof flag.reason === 'string' &&
      Array.isArray(flag.labels),
  );
}

/** The UTF-16 offset of a stored span in `note`: at its own position, else where an edit moved it. */
function spanOffset(note: string, flag: StoredLateralityFlag): number {
  if (codePointSlice(note, flag.start, flag.end) === flag.text) return Array.from(note).slice(0, flag.start).join('').length;
  return note.indexOf(flag.text);
}

export function buildNoteCriticalTermFlags(input: {
  noteId: string;
  consultationId: string;
  noteContent: string | null;
  report: unknown;
  /** Flagged segments the note cites, unedited, with their decrypted text. */
  segments: readonly FlaggedSegment[];
  transcriptFlagCount: number;
}): NoteCriticalTermFlags {
  const { noteId, consultationId, noteContent, transcriptFlagCount } = input;
  const empty = { noteId, consultationId, counts: { flaggedLines: 0, flags: 0, transcriptFlags: transcriptFlagCount }, lines: [] };
  if (noteContent === null) return { ...empty, available: false };

  const noteLines = noteContent.split('\n');
  const bySeq = new Map(input.segments.map((segment) => [segment.segmentSeq, segment]));
  const flagsByLine = new Map<number, NoteCriticalTermFlag[]>();
  const add = (lineIndex: number, flag: NoteCriticalTermFlag) => flagsByLine.set(lineIndex, [...(flagsByLine.get(lineIndex) ?? []), flag]);

  noteLines.forEach((line, lineIndex) => {
    for (const seq of citedSegmentSeqs(line)) {
      const segment = bySeq.get(seq);
      for (const flag of segment?.flags ?? []) {
        const text = codePointSlice(segment?.text ?? null, flag.start, flag.end);
        if (text) add(lineIndex, { source: 'transcript', kind: flag.kind, reason: flag.reason, text, label: `S${seq}` });
      }
    }
  });
  for (const flag of lateralityFlagsOf(input.report)) {
    const offset = spanOffset(noteContent, flag);
    if (offset < 0) continue;
    const lineIndex = noteContent.slice(0, offset).split('\n').length - 1;
    add(lineIndex, { source: 'laterality', kind: flag.kind, reason: flag.reason, text: flag.text, label: flag.labels.join(', ') });
  }

  const lines = [...flagsByLine.entries()].sort(([a], [b]) => a - b).map(([lineIndex, flags]) => ({ lineIndex, line: noteLines[lineIndex], flags }));
  return {
    ...empty,
    available: true,
    counts: { flaggedLines: lines.length, flags: lines.reduce((sum, line) => sum + line.flags.length, 0), transcriptFlags: transcriptFlagCount },
    lines,
  };
}

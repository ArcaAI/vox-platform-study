/**
 * TASK-1100 (README Design §5, AC-7, AC-8, US-22-AC3) — merge a capture group's per-mic segments
 * into ONE chronological, de-duplicated dialogue.
 *
 * A capture group is N unmixed sessions, one per microphone. Each session's segments are timed on
 * its OWN audio clock (it starts at that session's first byte and freezes while paused), and the
 * segments of each session land in their own ingest batches, so neither `segmentSeq` nor the
 * recording timeline (`t0Ms`) interleaves two mics correctly. The wall-clock window stamped at
 * ingest (`wallStartMs`/`wallEndMs`, from the session's clock marks) does.
 *
 * Pure: no Nest, no repository, no clock. Used by the full-transcript rebuild and exported for the
 * live-note utterance assembly.
 */
import type { CrossMicDedupPolicy } from '../../settings-registry/descriptors/stt-capture-group.descriptors';

/** What the merge needs to know about one segment. */
export interface MicTimelineEntry {
  /** Stable identity of the segment (the context item id): the key of {@link MicTimelineMerge.duplicateOf}. */
  id: string;
  encounterSeq?: number | null;
  /** Citation identity; the final tie-break. Never rewritten by the merge. */
  segmentSeq?: number | null;
  /** Position on the consultation recording timeline (ms). The order when wall time is missing. */
  t0Ms?: number | null;
  t1Ms?: number | null;
  text: string;
  captureGroupId?: string;
  micId?: string;
  wallStartMs?: number;
  wallEndMs?: number;
  /** Raw utterance level (dBFS, ≤ 0). The louder copy of a cross-mic duplicate is the one kept. */
  levelDbfs?: number;
}

export interface MicTimelineMerge<T extends MicTimelineEntry> {
  /** The segments to render, in dialogue order. Every distinct turn is here. */
  ordered: T[];
  /** Suppressed segment id → the id of the segment it duplicates (which is in {@link ordered}). */
  duplicateOf: Map<string, string>;
}

/**
 * Order, then de-duplicate.
 *
 * 1. **Order** by `(encounterSeq, wallStartMs, segmentSeq)` within an encounter whose segments ALL
 *    carry a wall time, else `(encounterSeq, t0Ms, segmentSeq)`. Wall time and `t0Ms` are different
 *    clocks (epoch vs recording timeline), so one encounter is ordered on one of them, never a mix.
 * 2. **De-duplicate** (policy `enabled`): two segments of DIFFERENT mics of the SAME group and
 *    encounter whose windows overlap by ≥ `overlapRatio` of the LONGER one, and whose text matches by
 *    ≥ `similarity` ({@link textSimilarity}), are one utterance heard twice. The copy with the higher
 *    `levelDbfs` (the mic it was spoken into) is kept; a missing level loses to a measured one, and a
 *    tie keeps the lower `segmentSeq`. Overlap is measured against the longer window on purpose: a
 *    false merge drops a real turn (US-22-AC3), a missed one only shows a line twice.
 *
 * A consultation with no grouped segment is returned in its input order, untouched — the rebuild of
 * every ungrouped consultation stays byte-identical.
 */
export function mergeMicTimeline<T extends MicTimelineEntry>(entries: readonly T[], policy: CrossMicDedupPolicy): MicTimelineMerge<T> {
  const duplicateOf = new Map<string, string>();
  if (!entries.some((entry) => entry.captureGroupId)) return { ordered: [...entries], duplicateOf };

  const ordered = orderChronologically(entries);
  if (!policy.enabled) return { ordered, duplicateOf };

  for (const bucket of groupBuckets(ordered)) {
    suppressDuplicates(bucket, policy, duplicateOf);
  }
  return { ordered: ordered.filter((entry) => !duplicateOf.has(entry.id)), duplicateOf };
}

function orderChronologically<T extends MicTimelineEntry>(entries: readonly T[]): T[] {
  const encounterOf = (entry: T) => entry.encounterSeq ?? 0;
  const wallEncounters = new Set<number>();
  const missingWall = new Set<number>();
  for (const entry of entries) (entry.wallStartMs === undefined ? missingWall : wallEncounters).add(encounterOf(entry));
  for (const encounter of missingWall) wallEncounters.delete(encounter);

  const keyOf = (entry: T) => (wallEncounters.has(encounterOf(entry)) ? entry.wallStartMs! : (entry.t0Ms ?? 0));
  return [...entries].sort((a, b) => encounterOf(a) - encounterOf(b) || keyOf(a) - keyOf(b) || (a.segmentSeq ?? 0) - (b.segmentSeq ?? 0));
}

/** Grouped segments, bucketed by (encounter, group), each bucket in start order. */
function groupBuckets<T extends MicTimelineEntry>(ordered: readonly T[]): T[][] {
  const buckets = new Map<string, T[]>();
  for (const entry of ordered) {
    if (!entry.captureGroupId || !entry.micId) continue;
    const key = `${entry.encounterSeq ?? 0}\u0000${entry.captureGroupId}`;
    const bucket = buckets.get(key);
    if (bucket) bucket.push(entry);
    else buckets.set(key, [entry]);
  }
  for (const bucket of buckets.values()) bucket.sort((a, b) => windowOf(a).start - windowOf(b).start);
  return [...buckets.values()];
}

/** The window a pair is compared on: wall time when the segment has it, else the recording timeline. */
function windowOf(entry: MicTimelineEntry): { start: number; end: number } {
  const start = entry.wallStartMs ?? entry.t0Ms ?? 0;
  const end = entry.wallStartMs !== undefined ? (entry.wallEndMs ?? start) : (entry.t1Ms ?? start);
  // A zero-length window still occupies one millisecond, so an instantaneous segment can be compared.
  return { start, end: Math.max(end, start + 1) };
}

function suppressDuplicates<T extends MicTimelineEntry>(bucket: readonly T[], policy: CrossMicDedupPolicy, duplicateOf: Map<string, string>): void {
  // Candidate pairs: a forward sweep over the start-ordered bucket only meets windows that overlap.
  const matches = new Map<T, T[]>();
  const link = (x: T, y: T) => {
    const list = matches.get(x);
    if (list) list.push(y);
    else matches.set(x, [y]);
  };
  for (let i = 0; i < bucket.length; i++) {
    const a = bucket[i];
    const wa = windowOf(a);
    for (let j = i + 1; j < bucket.length; j++) {
      const b = bucket[j];
      const wb = windowOf(b);
      if (wb.start >= wa.end) break;
      if (a.micId === b.micId) continue;
      const overlap = Math.min(wa.end, wb.end) - Math.max(wa.start, wb.start);
      const longer = Math.max(wa.end - wa.start, wb.end - wb.start);
      if (overlap / longer < policy.overlapRatio) continue;
      if (textSimilarity(a.text, b.text) < policy.similarity) continue;
      link(a, b);
      link(b, a);
    }
  }
  if (matches.size === 0) return;

  // Greedy, loudest first: a kept segment suppresses its matches; a suppressed one suppresses nothing.
  const level = (entry: T) => entry.levelDbfs ?? Number.NEGATIVE_INFINITY;
  const candidates = [...matches.keys()].sort((a, b) => level(b) - level(a) || (a.segmentSeq ?? 0) - (b.segmentSeq ?? 0));
  const kept = new Set<T>();
  for (const candidate of candidates) {
    if (duplicateOf.has(candidate.id)) continue;
    kept.add(candidate);
    for (const other of matches.get(candidate)!) {
      if (!kept.has(other) && !duplicateOf.has(other.id)) duplicateOf.set(other.id, candidate.id);
    }
  }
}

/** Lower-case, punctuation-free, single-spaced: what two ASR passes over the same words share. */
function normaliseText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Character-level similarity of two utterances in [0, 1]: `1 − levenshtein / longer length`, over
 * the normalised text. 1 for two empty texts.
 */
export function textSimilarity(a: string, b: string): number {
  const x = normaliseText(a);
  const y = normaliseText(b);
  const longer = Math.max(x.length, y.length);
  if (longer === 0) return 1;
  let previous = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i++) {
    const current = [i];
    for (let j = 1; j <= y.length; j++) {
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1));
    }
    previous = current;
  }
  return 1 - previous[y.length] / longer;
}

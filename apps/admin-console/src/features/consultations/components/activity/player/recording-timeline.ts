import type { ActivityEntry, ActivityItemEntry, ConsultationRecordingPart, ConsultationTranscriptSegment, EncounterBlock } from '@arcaai/types';

/**
 * TASK-1143 — positions on the consultation-wide recording timeline. A part plays
 * `[startMs, startMs + durationMs)`; an offset no part contains has no audio.
 */

/** How long before `expiresAt` a link counts as gone, so a read started now does not race it. */
const LINK_EXPIRY_MARGIN_MS = 5_000;

/** A seek back lands this far before a part's end: at the end itself it would finish, and carry on forward. */
const BACK_LANDING_MS = 1_000;

/** The widest marker on the track (`size-8` on touch), so nothing merged here overlaps on any pointer. */
const MARKER_WIDTH_PX = 32;

/** Bars drawn behind the slider. */
export const SPEECH_BAR_COUNT = 240;

export interface SeekTarget {
  index: number;
  localMs: number;
  /** The offset fell inside a part with no audio, so the seek moved past it. */
  skippedMissing: boolean;
}

export interface SpeechSpan {
  offsetMs: number;
  durationMs: number;
}

export function sortParts(parts: readonly ConsultationRecordingPart[]): ConsultationRecordingPart[] {
  return [...parts].sort((a, b) => a.startMs - b.startMs);
}

export function partIndexAt(parts: readonly ConsultationRecordingPart[], offsetMs: number): number {
  return parts.findIndex((part) => offsetMs >= part.startMs && offsetMs < part.startMs + part.durationMs);
}

/** The ids of parts that cannot play: no link from the gateway, or failed in this browser. */
export function unavailableParts(parts: readonly ConsultationRecordingPart[], failed: ReadonlySet<string>): ReadonlySet<string> {
  return new Set([...parts.filter((part) => part.url === null).map((part) => part.audioRecordingId), ...failed]);
}

export function nextPlayableIndex(parts: readonly ConsultationRecordingPart[], afterIndex: number, unavailable: ReadonlySet<string>): number {
  for (let index = afterIndex + 1; index < parts.length; index += 1) {
    const part = parts[index];
    if (part && !unavailable.has(part.audioRecordingId)) return index;
  }
  return -1;
}

/**
 * Where a seek to this offset lands, when it has no audio of its own: forward, the next part's start;
 * back, the end of the part before, so moving back never moves the position forward. Null when
 * nothing can play in that direction or after it.
 */
export function resolveSeek(parts: readonly ConsultationRecordingPart[], offsetMs: number, unavailable: ReadonlySet<string>, direction: 'forward' | 'back' = 'forward'): SeekTarget | null {
  const clamped = Math.max(0, offsetMs);
  const containing = partIndexAt(parts, clamped);
  const hit = containing === -1 ? undefined : parts[containing];
  if (hit && !unavailable.has(hit.audioRecordingId)) return { index: containing, localMs: clamped - hit.startMs, skippedMissing: false };

  if (direction === 'back') {
    const before = parts.findLastIndex((part) => part.startMs + part.durationMs <= clamped && !unavailable.has(part.audioRecordingId));
    const previous = parts[before];
    if (previous) return { index: before, localMs: Math.max(0, previous.durationMs - BACK_LANDING_MS), skippedMissing: hit !== undefined };
  }

  const nextAfter = parts.findIndex((part) => part.startMs > clamped && !unavailable.has(part.audioRecordingId));
  if (nextAfter === -1) return null;
  return { index: nextAfter, localMs: 0, skippedMissing: hit !== undefined };
}

/** Whether "Play from" here would play something this offset owns. The end of the last part still counts. */
export function offsetHasAudio(parts: readonly ConsultationRecordingPart[], offsetMs: number, unavailable: ReadonlySet<string>): boolean {
  const last = parts.at(-1);
  const index = partIndexAt(parts, offsetMs);
  const part = index === -1 ? (last && offsetMs === last.startMs + last.durationMs ? last : undefined) : parts[index];
  return part !== undefined && !unavailable.has(part.audioRecordingId);
}

export function isLinkExpired(part: Pick<ConsultationRecordingPart, 'expiresAt'>, now: number): boolean {
  if (!part.expiresAt) return false;
  return Date.parse(part.expiresAt) - LINK_EXPIRY_MARGIN_MS <= now;
}

export function encounterStarts(parts: readonly ConsultationRecordingPart[]): { seq: number; startMs: number }[] {
  const starts = new Map<number, number>();
  for (const part of parts) {
    const known = starts.get(part.encounterSeq);
    if (known === undefined || part.startMs < known) starts.set(part.encounterSeq, part.startMs);
  }
  return [...starts.entries()].map(([seq, startMs]) => ({ seq, startMs })).sort((a, b) => a.startMs - b.startMs);
}

/**
 * The wall-clock moment a position was spoken: the encounter's start plus the time into the encounter.
 * Close rather than exact, because the audio clock stops during a pause and the wall clock does not.
 */
export function spokenAt(parts: readonly ConsultationRecordingPart[], encounters: readonly EncounterBlock[], offsetMs: number): Date | null {
  const part = parts[partIndexAt(parts, offsetMs)];
  if (!part) return null;
  const encounter = encounters.find((block) => block.seq === part.encounterSeq);
  const start = encounterStarts(parts).find((candidate) => candidate.seq === part.encounterSeq);
  if (!encounter || !start) return null;
  const at = Date.parse(encounter.startedAt);
  return Number.isNaN(at) ? null : new Date(at + (offsetMs - start.startMs));
}

/** OD-5 — how much of each bin holds speech, 0 to 1. Timing only: audio is never downloaded for this. */
export function speechBars(spans: readonly SpeechSpan[], totalMs: number, binCount: number = SPEECH_BAR_COUNT): number[] {
  const bars = Array.from({ length: binCount }, () => 0);
  if (totalMs <= 0) return bars;
  const binMs = totalMs / binCount;
  for (const span of spans) {
    const end = Math.min(span.offsetMs + span.durationMs, totalMs);
    for (let bin = Math.floor(span.offsetMs / binMs); bin < binCount && bin * binMs < end; bin += 1) {
      const overlap = Math.min(end, (bin + 1) * binMs) - Math.max(span.offsetMs, bin * binMs);
      if (overlap > 0) bars[bin] = Math.min(1, (bars[bin] ?? 0) + overlap / binMs);
    }
  }
  return bars;
}

/** Timing the Timeline feed already carries, usable before any transcript page is read. */
export function speechSpansFromFeed(entries: readonly ActivityEntry[]): SpeechSpan[] {
  const spans: SpeechSpan[] = [];
  for (const entry of entries) {
    if (entry.recordingOffsetMs === undefined) continue;
    if (entry.entryType === 'segment_run') spans.push({ offsetMs: entry.recordingOffsetMs, durationMs: entry.t1Ms - entry.t0Ms });
    else if (entry.entryType === 'item' && entry.segment) spans.push({ offsetMs: entry.recordingOffsetMs, durationMs: entry.segment.t1Ms - entry.segment.t0Ms });
  }
  return spans;
}

/**
 * Bars read from transcript pages where those are loaded, and the feed's coarser runs past them.
 * A cross-microphone duplicate repeats speech another microphone heard, so it adds no activity.
 */
export function speechSpans(segments: readonly ConsultationTranscriptSegment[], feed: readonly SpeechSpan[]): SpeechSpan[] {
  const fromSegments = segments.filter((segment) => !segment.crossMicDuplicate).map(({ offsetMs, durationMs }) => ({ offsetMs, durationMs }));
  const loadedUntil = fromSegments.reduce((end, span) => Math.max(end, span.offsetMs + span.durationMs), 0);
  return [...fromSegments, ...feed.filter((span) => span.offsetMs >= loadedUntil)];
}

/** A moment of the Timeline that plays: the Recording tab lists them, and the notable ones mark the track. */
export interface PlayerMoment {
  id: string;
  offsetMs: number;
  label: string;
  warn: boolean;
  /** Shown on the track. Recording starts and stops already read from the part edges. */
  marker: boolean;
}

/** One mark on the track. */
export type PlayerMarker = Pick<PlayerMoment, 'id' | 'offsetMs' | 'label' | 'warn'>;

/** The moments to mark, in playing order, with those too close to tell apart at this width as one. It seeks to the first. */
export function trackMarkers(moments: readonly PlayerMoment[], totalMs: number, trackWidthPx: number): PlayerMarker[] {
  const minGapMs = trackWidthPx > 0 ? (MARKER_WIDTH_PX / trackWidthPx) * totalMs : 0;
  const groups: PlayerMoment[][] = [];
  for (const moment of moments) {
    const group = groups.at(-1);
    const first = group?.[0];
    if (group && first && moment.offsetMs - first.offsetMs < minGapMs) group.push(moment);
    else groups.push([moment]);
  }
  return groups.flatMap((group) => {
    const first = group[0];
    if (!first) return [];
    const label = group.length === 1 ? first.label : `${group.length} moments: ${[...new Set(group.map((moment) => moment.label))].join(', ')}`;
    return [{ id: first.id, offsetMs: first.offsetMs, label, warn: group.some((moment) => moment.warn) }];
  });
}

const LIFECYCLE_MOMENTS: Partial<Record<string, string>> = { started: 'Recording started', paused: 'Recording paused', stopped: 'Recording stopped' };

function isGuardrailFlagged(entry: ActivityItemEntry): boolean {
  return (entry.guardrailStatus !== undefined && entry.guardrailStatus !== 'CLEAN') || (entry.guardrailNotices?.length ?? 0) > 0;
}

export function playerMoments(entries: readonly ActivityEntry[]): PlayerMoment[] {
  const moments: PlayerMoment[] = [];
  entries.forEach((entry, index) => {
    const offsetMs = entry.recordingOffsetMs;
    if (offsetMs === undefined) return;
    if (entry.entryType === 'attachment_failure') {
      moments.push({ id: `failure:${entry.attachmentId}`, offsetMs, label: 'Attachment failed', warn: true, marker: true });
    } else if (entry.entryType === 'lifecycle') {
      const label = LIFECYCLE_MOMENTS[entry.type];
      if (label) moments.push({ id: `lifecycle:${index}`, offsetMs, label, warn: false, marker: false });
    } else if (entry.entryType === 'item') {
      if (isGuardrailFlagged(entry)) moments.push({ id: entry.id, offsetMs, label: 'Guardrail flagged', warn: true, marker: true });
      else if (entry.kind === 'ATTACHMENT') moments.push({ id: entry.id, offsetMs, label: 'Attachment', warn: false, marker: true });
    }
  });
  return moments.sort((a, b) => a.offsetMs - b.offsetMs);
}

/**
 * Placing a moment on the consultation's recording timeline, the clock of the manifest's parts.
 *
 * A stored segment's `t0Ms` is its session's bound offset plus its session-relative start. For one
 * session per part the bound offset IS the part's `startMs`, so `t0Ms` is the position. The two
 * diverge when sessions overlap: a capture group binds every mic to one cursor while the manifest
 * lays their parts end to end. So a position is always `part.startMs + (time within the session)`.
 *
 * A wall-clock moment (a lifecycle move, a note) has no session clock of its own. It is placed
 * through the finals around it: each final says "at this wall time, the audio was at this offset".
 * The audio clock stops during a pause while the wall clock runs on, so a moment never runs past the
 * next final. Finals land a little after their speech ends, so this is close rather than exact.
 */

export interface TimelineManifestPart {
  sttSessionId?: string | null;
  startMs: number;
  durationMs: number;
}

/** A finalized segment: where its speech ended, and when that was. */
export interface TimelineAnchor {
  sttSessionId: string | null;
  t1Ms: number | null;
  at: Date;
}

export interface TimelineSegment {
  sttSessionId?: string | null;
  t0Ms?: number | null;
}

export interface RecordingTimelineInput {
  parts: readonly TimelineManifestPart[];
  /** `TranscriptionJob.metaData.recordingOffsetMs` per session. */
  bindings: ReadonlyMap<string, number>;
  anchors?: readonly TimelineAnchor[];
}

export interface RecordingTimeline {
  /** Where a stored segment reads on the timeline: inside its part, or its own `t0Ms` when it has none. */
  segmentOffset(segment: TimelineSegment): number;
  /** Where a stored segment plays; undefined when it falls in no stored part. */
  partOffset(segment: TimelineSegment): number | undefined;
  /** Where a session-relative time plays; null when that session has no stored part. */
  sessionOffset(sttSessionId: string | null | undefined, sessionMs: number | null | undefined): number | null;
  /** Where a wall-clock moment plays; undefined outside every recorded part. */
  wallOffset(at: Date): number | undefined;
}

/** A start or stop click sits just outside the audio it bounds, so it snaps to the part's edge within this. */
const PART_EDGE_TOLERANCE_MS = 5_000;

interface PlacedAnchor {
  wall: number;
  offset: number;
}

interface PartWindow {
  startMs: number;
  endMs: number;
  wallStart: number;
  wallEnd: number;
  anchors: PlacedAnchor[];
}

export function buildRecordingTimeline(input: RecordingTimelineInput): RecordingTimeline {
  const partBySession = new Map<string, TimelineManifestPart>();
  for (const part of input.parts) {
    if (part.sttSessionId && !partBySession.has(part.sttSessionId)) partBySession.set(part.sttSessionId, part);
  }

  const withinSession = (part: TimelineManifestPart, sessionId: string, t0Ms: number): number =>
    part.startMs + Math.max(0, t0Ms - (input.bindings.get(sessionId) ?? part.startMs));

  const segmentOffset = (segment: TimelineSegment): number => {
    const t0Ms = segment.t0Ms ?? 0;
    const part = segment.sttSessionId ? partBySession.get(segment.sttSessionId) : undefined;
    return part ? withinSession(part, segment.sttSessionId as string, t0Ms) : t0Ms;
  };

  const windows = partWindows(input, partBySession, withinSession);

  return {
    segmentOffset,
    partOffset(segment) {
      const part = segment.sttSessionId ? partBySession.get(segment.sttSessionId) : undefined;
      if (!part || segment.t0Ms === null || segment.t0Ms === undefined) return undefined;
      const offset = withinSession(part, segment.sttSessionId as string, segment.t0Ms);
      return offset < part.startMs + part.durationMs ? offset : undefined;
    },
    sessionOffset(sttSessionId, sessionMs) {
      const part = sttSessionId ? partBySession.get(sttSessionId) : undefined;
      return part && sessionMs !== null && sessionMs !== undefined ? part.startMs + sessionMs : null;
    },
    wallOffset(at) {
      const wall = at.getTime();
      const window = windows.find(
        (candidate) => wall >= candidate.wallStart - PART_EDGE_TOLERANCE_MS && wall <= candidate.wallEnd + PART_EDGE_TOLERANCE_MS,
      );
      return window ? placeInWindow(window, wall) : undefined;
    },
  };
}

function partWindows(
  input: RecordingTimelineInput,
  partBySession: ReadonlyMap<string, TimelineManifestPart>,
  withinSession: (part: TimelineManifestPart, sessionId: string, t0Ms: number) => number,
): PartWindow[] {
  const placed = new Map<TimelineManifestPart, PlacedAnchor[]>();
  for (const anchor of input.anchors ?? []) {
    const part = anchor.sttSessionId ? partBySession.get(anchor.sttSessionId) : undefined;
    if (!part || anchor.t1Ms === null) continue;
    const offset = withinSession(part, anchor.sttSessionId as string, anchor.t1Ms);
    placed.set(part, [...(placed.get(part) ?? []), { wall: anchor.at.getTime(), offset }]);
  }
  const windows: PartWindow[] = [];
  for (const [part, anchors] of placed) {
    anchors.sort((a, b) => a.wall - b.wall);
    const first = anchors[0];
    const last = anchors[anchors.length - 1];
    const endMs = part.startMs + part.durationMs;
    windows.push({
      startMs: part.startMs,
      endMs,
      wallStart: first.wall - (first.offset - part.startMs),
      wallEnd: last.wall + Math.max(0, endMs - last.offset),
      anchors,
    });
  }
  return windows.sort((a, b) => a.startMs - b.startMs);
}

function placeInWindow(window: PartWindow, wall: number): number {
  const first = window.anchors[0];
  if (wall < first.wall) return clamp(first.offset - (first.wall - wall), window);
  let index = 0;
  while (index + 1 < window.anchors.length && window.anchors[index + 1].wall <= wall) index += 1;
  const anchor = window.anchors[index];
  const next = window.anchors[index + 1];
  const running = anchor.offset + (wall - anchor.wall);
  return clamp(next ? Math.min(running, next.offset) : running, window);
}

function clamp(offset: number, window: PartWindow): number {
  return Math.max(window.startMs, Math.min(offset, window.endMs));
}

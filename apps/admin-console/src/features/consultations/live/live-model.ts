/**
 * TASK-1143 — the live monitor's state, as a pure reducer over list reads and stream frames.
 *
 * Joining: the list reads `seq` before its rows, so a frame numbered at or below the list's `seq` is
 * already in the rows. A frame that arrives while a read is in flight, or during a pause, waits in
 * `queue` and is applied in order once it may be; `seq` always tracks what was RECEIVED, so a reconnect
 * never asks for those frames again.
 */
import {
  CONSULTATION_LIVE_STATUSES,
  isGuardrailHoldReason,
  type ConsultationLiveFrame,
  type ConsultationLiveList,
  type ConsultationLiveSession,
  type ConsultationLiveStatus,
  type ConsultationLiveStreamFrame,
  type LifecycleEventType,
} from '@arcaai/types';
import { changeText } from './live-format';

/** How many changes the feed keeps. */
const FEED_LIMIT = 20;

/** Moves the Timeline does not list, so they are not "new events" there. */
const NOT_ON_TIMELINE: ReadonlySet<LifecycleEventType> = new Set(['transcript_final', 'capture_taken_over', 'capture_released']);

export interface LiveRow extends ConsultationLiveSession {
  /** The newest thing known to have happened to this session, for its last signal. */
  lastChangeAt: string;
}

export interface LiveFeedEntry {
  seq: number;
  at: string;
  consultationId: string;
  patientId: string | null;
  text: string;
}

export interface LiveState {
  /** Set to follow one consultation: other frames only advance `seq`. */
  focusId: string | null;
  joined: boolean;
  rows: LiveRow[];
  total: number;
  truncated: boolean;
  silentAfterMs: number;
  seq: number;
  feed: LiveFeedEntry[];
  /** Change frames applied since joining. */
  changes: number;
  /** Received, not applied yet. */
  queue: ConsultationLiveFrame[];
  /** Frames about a consultation with no row: their feed lines wait for the read that names it. */
  unresolved: ConsultationLiveFrame[];
  paused: boolean;
  pausedAt: number | null;
  /** Changes received during this pause. Activity frames do not count: nothing a person would call an update. */
  waiting: number;
  reading: boolean;
  readWanted: boolean;
  /** A read that landed during a pause. */
  heldList: ConsultationLiveList | null;
}

export type LiveAction =
  | { type: 'list'; list: ConsultationLiveList }
  | { type: 'frame'; frame: ConsultationLiveStreamFrame }
  | { type: 'read-started' }
  | { type: 'read-failed' }
  | { type: 'pause'; at: number }
  | { type: 'resume' }
  | { type: 'reset' };

export function initialLiveState(focusId: string | null = null): LiveState {
  return {
    focusId,
    joined: false,
    rows: [],
    total: 0,
    truncated: false,
    silentAfterMs: 0,
    seq: 0,
    feed: [],
    changes: 0,
    queue: [],
    unresolved: [],
    paused: false,
    pausedAt: null,
    waiting: 0,
    reading: false,
    readWanted: false,
    heldList: null,
  };
}

const isLiveStatus = (status: string): status is ConsultationLiveStatus => (CONSULTATION_LIVE_STATUSES as readonly string[]).includes(status);

const later = (a: string, b: string) => (Date.parse(b) > Date.parse(a) ? b : a);

function withFeed(state: LiveState, frame: ConsultationLiveFrame, patientId: string | null, text: string): LiveState {
  const entry: LiveFeedEntry = { seq: frame.seq, at: frame.at, consultationId: frame.consultationId, patientId, text };
  return {
    ...state,
    feed: [entry, ...state.feed].slice(0, FEED_LIMIT),
    changes: NOT_ON_TIMELINE.has(frame.type as LifecycleEventType) ? state.changes : state.changes + 1,
  };
}

function applyFrame(state: LiveState, frame: ConsultationLiveFrame): LiveState {
  const row = state.rows.find((candidate) => candidate.id === frame.consultationId);
  if (!row) {
    if (!isLiveStatus(frame.status) || state.truncated) return state;
    return {
      ...state,
      readWanted: true,
      unresolved: frame.type === 'activity' ? state.unresolved : [...state.unresolved, frame],
    };
  }
  if (frame.type === 'activity') {
    const lastSegmentAt = row.lastSegmentAt ? later(row.lastSegmentAt, frame.at) : frame.at;
    return { ...state, rows: state.rows.map((candidate) => (candidate === row ? { ...row, lastSegmentAt } : candidate)) };
  }
  const text = changeText(frame, row.status);
  if (frame.version < row.version) return withFeed(state, frame, row.patientId, text);
  if (!isLiveStatus(frame.status)) {
    return withFeed({ ...state, rows: state.rows.filter((candidate) => candidate !== row) }, frame, row.patientId, text);
  }
  const updated: LiveRow = {
    ...row,
    status: frame.status,
    processing: frame.processing,
    processingReason: frame.processingReason,
    currentEncounterSeq: frame.encounterSeq,
    encounterCount: Math.max(row.encounterCount, frame.encounterSeq),
    version: frame.version,
    stateSince: frame.status === row.status ? row.stateSince : frame.at,
    lastChangeAt: later(row.lastChangeAt, frame.at),
  };
  return withFeed({ ...state, rows: state.rows.map((candidate) => (candidate === row ? updated : candidate)) }, frame, row.patientId, text);
}

function flushQueue(state: LiveState, afterSeq = -1): LiveState {
  const queued = state.queue.filter((frame) => frame.seq > afterSeq);
  return queued.reduce(applyFrame, { ...state, queue: [] });
}

function applyList(state: LiveState, list: ConsultationLiveList): LiveState {
  const previous = new Map(state.rows.map((row) => [row.id, row]));
  const rows = list.sessions.map((session): LiveRow => {
    const known = previous.get(session.id);
    return { ...session, lastChangeAt: known ? later(session.stateSince, known.lastChangeAt) : session.stateSince };
  });
  const read: LiveState = {
    ...state,
    joined: true,
    rows,
    total: list.total,
    truncated: list.truncated,
    silentAfterMs: list.silentAfterMs,
    seq: Math.max(state.seq, list.seq),
    reading: false,
    readWanted: false,
    heldList: null,
    unresolved: [],
  };
  const named = state.unresolved.reduce((next, frame) => {
    const row = rows.find((candidate) => candidate.id === frame.consultationId);
    return row ? withFeed(next, frame, row.patientId, changeText(frame, undefined)) : next;
  }, read);
  return flushQueue(named, list.seq);
}

function receiveFrame(state: LiveState, frame: ConsultationLiveStreamFrame): LiveState {
  if (frame.type === 'resync') {
    return { ...state, seq: frame.seq, queue: [], unresolved: [], heldList: null, readWanted: true };
  }
  if (frame.seq <= state.seq) return state;
  const received: LiveState = {
    ...state,
    seq: frame.seq,
    readWanted: state.readWanted || frame.seq > state.seq + 1,
  };
  if (state.focusId && frame.consultationId !== state.focusId) return received;
  if (state.paused || state.reading) {
    return {
      ...received,
      queue: [...state.queue, frame],
      waiting: state.paused && frame.type !== 'activity' ? state.waiting + 1 : state.waiting,
    };
  }
  return applyFrame(received, frame);
}

export function liveReducer(state: LiveState, action: LiveAction): LiveState {
  switch (action.type) {
    case 'list':
      return state.paused ? { ...state, reading: false, heldList: action.list } : applyList(state, action.list);
    case 'frame':
      return receiveFrame(state, action.frame);
    case 'read-started':
      return { ...state, reading: true, readWanted: false };
    case 'read-failed': {
      const failed = { ...state, reading: false, readWanted: true };
      return state.paused ? failed : flushQueue(failed);
    }
    case 'pause':
      return { ...state, paused: true, pausedAt: action.at, waiting: 0 };
    case 'resume': {
      const resumed = { ...state, paused: false, pausedAt: null, waiting: 0 };
      if (state.heldList) return applyList(resumed, state.heldList);
      return state.reading ? resumed : flushQueue(resumed);
    }
    case 'reset':
      return initialLiveState(state.focusId);
    default:
      return state;
  }
}

export type LiveAttention = { kind: 'failed' } | { kind: 'hold' } | { kind: 'silent'; silentForMs: number };

/**
 * Why a session needs a person. A resumed recording counts from when it resumed, not from its last
 * segment, or every resume after a long pause would read as silent until the next segment landed.
 */
export function attentionOf(session: ConsultationLiveSession, now: number, silentAfterMs: number): LiveAttention | null {
  if (session.processing === 'FAILED') return { kind: 'failed' };
  if (isGuardrailHoldReason(session.processingReason)) return { kind: 'hold' };
  if (session.status !== 'RECORDING') return null;
  const lastSignal = Math.max(session.lastSegmentAt ? Date.parse(session.lastSegmentAt) : 0, Date.parse(session.stateSince));
  const silentForMs = now - lastSignal;
  return silentForMs > silentAfterMs ? { kind: 'silent', silentForMs } : null;
}

export const LIVE_GROUPS = ['attention', 'session', 'after'] as const;
export type LiveGroupKey = (typeof LIVE_GROUPS)[number];

export interface LiveRowView {
  row: LiveRow;
  attention: LiveAttention | null;
}

export function groupSessions(rows: readonly LiveRow[], now: number, silentAfterMs: number): Record<LiveGroupKey, LiveRowView[]> {
  const groups: Record<LiveGroupKey, LiveRowView[]> = { attention: [], session: [], after: [] };
  const ordered = [...rows].sort((a, b) => Date.parse(a.stateSince) - Date.parse(b.stateSince) || a.id.localeCompare(b.id));
  for (const row of ordered) {
    const attention = attentionOf(row, now, silentAfterMs);
    groups[attention ? 'attention' : row.status === 'STOPPED' ? 'after' : 'session'].push({ row, attention });
  }
  return groups;
}

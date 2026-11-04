/**
 * TASK-1143 — the live monitor's state, as a pure reducer over list reads and stream frames.
 *
 * Joining: the list reads `seq` before its rows, so a frame numbered at or below the list's `seq` is
 * already in the rows. A frame that arrives while a read is in flight, or during a pause, waits in
 * `queue` and is applied in order once it may be; `seq` always tracks what was RECEIVED, so a reconnect
 * never asks for those frames again. Past the stream's own replay size a queue is not worth holding:
 * it is dropped, and the list is read instead.
 */
import {
  CONSULTATION_LIVE_STATUSES,
  isGuardrailHoldReason,
  type ConsultationLiveFrame,
  type ConsultationLiveGoverningRunFrame,
  type ConsultationLiveList,
  type ConsultationLiveSession,
  type ConsultationLiveStatus,
  type ConsultationLiveStreamFrame,
} from '@arcaai/types';
import { governingRunChip } from '../lib/governing-run-chip';
import { changeText } from './live-format';

/** How many changes the feed keeps. */
const FEED_LIMIT = 20;

/** Moves the Timeline does not list, so they are not "new events" there. */
const NOT_ON_TIMELINE: ReadonlySet<string> = new Set(['transcript_final', 'capture_taken_over', 'capture_released', 'governing_run']);

/** The gateway's tenant replay buffer (`CONSULTATION_LIVE_REPLAY_SIZE`): frames past it could not be replayed either. */
const HELD_FRAMES_LIMIT = 1000;

type HeldFrame = ConsultationLiveFrame | ConsultationLiveGoverningRunFrame;

/** Frames waiting, newest first, each sharing the ones before it: holding one more copies nothing. */
export interface HeldFrames {
  frame: HeldFrame;
  earlier: HeldFrames | null;
}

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
  queue: HeldFrames | null;
  queued: number;
  /** More arrived than are worth holding: nothing is held until the list has been read. */
  overflowed: boolean;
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
    queue: null,
    queued: 0,
    overflowed: false,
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

function withFeed(state: LiveState, frame: HeldFrame, patientId: string | null, text: string): LiveState {
  const entry: LiveFeedEntry = { seq: frame.seq, at: frame.at, consultationId: frame.consultationId, patientId, text };
  return {
    ...state,
    feed: [entry, ...state.feed].slice(0, FEED_LIMIT),
    changes: NOT_ON_TIMELINE.has(frame.type) ? state.changes : state.changes + 1,
  };
}

/** A run with no row needs no read: runs finish long after their session left the active set. */
function applyGoverningRun(state: LiveState, frame: ConsultationLiveGoverningRunFrame): LiveState {
  const row = state.rows.find((candidate) => candidate.id === frame.consultationId);
  if (!row) return state;
  const chip = governingRunChip(frame.governingRunStatus);
  const updated: LiveRow = {
    ...row,
    governingRunStatus: frame.governingRunStatus,
    lastChangeAt: chip ? later(row.lastChangeAt, frame.at) : row.lastChangeAt,
  };
  const next = { ...state, rows: state.rows.map((candidate) => (candidate === row ? updated : candidate)) };
  return chip ? withFeed(next, frame, row.patientId, chip.label) : next;
}

function applyFrame(state: LiveState, frame: HeldFrame): LiveState {
  if (frame.type === 'governing_run') return applyGoverningRun(state, frame);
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

function heldInOrder(queue: HeldFrames | null): HeldFrame[] {
  const frames: HeldFrame[] = [];
  for (let node = queue; node; node = node.earlier) frames.push(node.frame);
  return frames.reverse();
}

function flushQueue(state: LiveState, afterSeq = -1): LiveState {
  const held = heldInOrder(state.queue).filter((frame) => frame.seq > afterSeq);
  return held.reduce(applyFrame, { ...state, queue: null, queued: 0, overflowed: false });
}

function applyList(state: LiveState, list: ConsultationLiveList): LiveState {
  const previous = new Map(state.rows.map((row) => [row.id, row]));
  const rows = list.sessions.map((session): LiveRow => {
    const known = previous.get(session.id);
    // `autoCloseAt` comes only from a read, so a frame's update leaves it as read. `??`: a gateway older than the field.
    return { ...session, autoCloseAt: session.autoCloseAt ?? null, lastChangeAt: known ? later(session.stateSince, known.lastChangeAt) : session.stateSince };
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
    // Only a frame newer than this list can still need a read: it may have reported a gap the list misses.
    readWanted: state.readWanted && state.seq > list.seq,
    heldList: null,
    unresolved: [],
  };
  const named = state.unresolved.reduce((next, frame) => {
    const row = rows.find((candidate) => candidate.id === frame.consultationId);
    return row ? withFeed(next, frame, row.patientId, changeText(frame, undefined)) : next;
  }, read);
  return flushQueue(named, list.seq);
}

/** The stream's numbers no longer mean what they did: nothing held can be placed, so the list is read. */
function restartFrom(state: LiveState, seq: number): LiveState {
  return { ...state, seq, queue: null, queued: 0, overflowed: false, unresolved: [], heldList: null, readWanted: true };
}

/** What a pause counts: nothing a person would call an update stays out of the number. */
function isNews(frame: HeldFrame): boolean {
  if (frame.type === 'governing_run') return governingRunChip(frame.governingRunStatus) !== null;
  return frame.type !== 'activity';
}

function hold(state: LiveState, frame: HeldFrame): LiveState {
  const waiting = state.paused && isNews(frame) ? state.waiting + 1 : state.waiting;
  if (state.overflowed || state.queued >= HELD_FRAMES_LIMIT) {
    return { ...state, queue: null, queued: 0, overflowed: true, readWanted: true, waiting };
  }
  return { ...state, queue: { frame, earlier: state.queue }, queued: state.queued + 1, waiting };
}

function receiveFrame(state: LiveState, frame: ConsultationLiveStreamFrame): LiveState {
  if (frame.type === 'resync') return restartFrom(state, frame.seq);
  if (frame.type === 'heartbeat') {
    if (frame.seq < state.seq) return restartFrom(state, frame.seq);
    return frame.seq > state.seq ? { ...state, readWanted: true } : state;
  }
  if (frame.seq <= state.seq) return state;
  const received: LiveState = {
    ...state,
    seq: frame.seq,
    readWanted: state.readWanted || frame.seq > state.seq + 1,
  };
  if (state.focusId && frame.consultationId !== state.focusId) return received;
  return state.paused || state.reading ? hold(received, frame) : applyFrame(received, frame);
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

export type LiveAttention = { kind: 'failed' } | { kind: 'hold' } | { kind: 'silent'; silentForMs: number } | { kind: 'workflow' };

/**
 * Why a session needs a person. A resumed recording counts from when it resumed, not from its last
 * segment, or every resume after a long pause would read as silent until the next segment landed.
 * A failed workflow comes after silence: the row names it either way (`sessionStage`), and a silent
 * session has to stay recognisable as one.
 */
export function attentionOf(session: ConsultationLiveSession, now: number, silentAfterMs: number): LiveAttention | null {
  if (session.processing === 'FAILED') return { kind: 'failed' };
  if (isGuardrailHoldReason(session.processingReason)) return { kind: 'hold' };
  if (session.status === 'RECORDING') {
    const lastSignal = Math.max(session.lastSegmentAt ? Date.parse(session.lastSegmentAt) : 0, Date.parse(session.stateSince));
    const silentForMs = now - lastSignal;
    if (silentForMs > silentAfterMs) return { kind: 'silent', silentForMs };
  }
  return governingRunChip(session.governingRunStatus) ? { kind: 'workflow' } : null;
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

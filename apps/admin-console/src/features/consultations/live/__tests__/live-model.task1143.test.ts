/**
 * TASK-1143 AC-1, AC-2, AC-5, AC-6, AC-7 — the live monitor's state: what a frame does to a row, when
 * the list has to be read again, what a pause holds back, and how a session lands in a group.
 */
import { describe, expect, it } from 'vitest';
import type { ConsultationLiveFrame, ConsultationLiveGoverningRunFrame, ConsultationLiveHeartbeatFrame, ConsultationLiveList, ConsultationLiveResyncFrame, ConsultationLiveSession } from '@arcaai/types';
import { attentionOf, groupSessions, initialLiveState, liveReducer, type LiveState } from '../live-model';

const T0 = '2026-11-04T10:00:00.000Z';
const at = (seconds: number) => new Date(Date.parse(T0) + seconds * 1000).toISOString();

function session(overrides: Partial<ConsultationLiveSession> = {}): ConsultationLiveSession {
  return {
    id: 'c-1',
    patientId: 'pt_44s1x9abc',
    doctorId: 'd-1',
    doctor: { id: 'd-1', username: 'dr.a', firstName: 'Anjali', lastName: 'Varma' },
    departmentId: 'dep-1',
    department: { id: 'dep-1', name: 'Cardiology' },
    status: 'RECORDING',
    processing: 'IDLE',
    processingReason: null,
    encounterCount: 1,
    currentEncounterSeq: 1,
    version: 5,
    stateSince: T0,
    lastSegmentAt: T0,
    governingRunStatus: null,
    autoCloseAt: null,
    ...overrides,
  };
}

function list(sessions: ConsultationLiveSession[], overrides: Partial<ConsultationLiveList> = {}): ConsultationLiveList {
  return { sessions, total: sessions.length, truncated: false, seq: 10, silentAfterMs: 180_000, ...overrides };
}

function frame(overrides: Partial<ConsultationLiveFrame> = {}): ConsultationLiveFrame {
  return {
    type: 'paused',
    consultationId: 'c-1',
    status: 'PAUSED',
    processing: 'IDLE',
    processingReason: null,
    closedReason: null,
    encounterSeq: 1,
    version: 6,
    at: at(60),
    seq: 11,
    ...overrides,
  };
}

const resync = (seq: number): ConsultationLiveResyncFrame => ({ type: 'resync', seq, at: at(70) });
const heartbeat = (seq: number): ConsultationLiveHeartbeatFrame => ({ type: 'heartbeat', seq, at: at(70) });
const governingRun = (overrides: Partial<ConsultationLiveGoverningRunFrame> = {}): ConsultationLiveGoverningRunFrame => ({
  type: 'governing_run',
  consultationId: 'c-1',
  governingRunStatus: 'FAILED',
  at: at(60),
  seq: 11,
  ...overrides,
});

function joined(sessions: ConsultationLiveSession[] = [session()], overrides: Partial<ConsultationLiveList> = {}): LiveState {
  return liveReducer(initialLiveState(), { type: 'list', list: list(sessions, overrides) });
}

const row = (state: LiveState, id = 'c-1') => state.rows.find((candidate) => candidate.id === id);

describe('joining from the list', () => {
  it('takes rows, seq, cap and threshold from the read', () => {
    const state = joined([session()], { total: 900, truncated: true, seq: 42, silentAfterMs: 60_000 });
    expect(state).toMatchObject({ joined: true, seq: 42, total: 900, truncated: true, silentAfterMs: 60_000, readWanted: false });
    expect(state.rows.map((candidate) => candidate.id)).toEqual(['c-1']);
  });
});

describe('a lifecycle frame', () => {
  it('updates the row and the feed, and restarts the time in state only when the state changed', () => {
    const paused = liveReducer(joined(), { type: 'frame', frame: frame() });
    expect(row(paused)).toMatchObject({ status: 'PAUSED', version: 6, stateSince: at(60) });
    expect(paused.feed[0]).toMatchObject({ consultationId: 'c-1', patientId: 'pt_44s1x9abc', text: 'Recording paused', at: at(60) });

    const processing = liveReducer(paused, {
      type: 'frame',
      frame: frame({ type: 'processing_changed', processing: 'SUMMARIZING', version: 7, at: at(90), seq: 12 }),
    });
    expect(row(processing)).toMatchObject({ processing: 'SUMMARIZING', stateSince: at(60), lastChangeAt: at(90) });
    expect(processing.feed[0]?.text).toBe('Summarizing started');
  });

  it('says a recording resumed rather than started when the session was paused', () => {
    const state = joined([session({ status: 'PAUSED' })]);
    const next = liveReducer(state, { type: 'frame', frame: frame({ type: 'started', status: 'RECORDING' }) });
    expect(next.feed[0]?.text).toBe('Recording resumed');
  });

  it('removes a row that left the active set, and keeps it in the feed', () => {
    const next = liveReducer(joined(), { type: 'frame', frame: frame({ type: 'approved', status: 'APPROVED' }) });
    expect(row(next)).toBeUndefined();
    expect(next.feed[0]).toMatchObject({ text: 'Approved', patientId: 'pt_44s1x9abc' });
  });

  it('never moves a row back to an older version, and a replay of the same seq does nothing', () => {
    const older = liveReducer(joined(), { type: 'frame', frame: frame({ version: 4 }) });
    expect(row(older)?.status).toBe('RECORDING');

    const once = liveReducer(joined(), { type: 'frame', frame: frame() });
    expect(liveReducer(once, { type: 'frame', frame: frame() })).toBe(once);
  });

  it('counts its changes for the session view, leaving out moves the timeline does not show', () => {
    let state = liveReducer(joined(), { type: 'frame', frame: frame() });
    expect(state.changes).toBe(1);
    state = liveReducer(state, { type: 'frame', frame: frame({ type: 'transcript_final', version: 7, seq: 12 }) });
    state = liveReducer(state, { type: 'frame', frame: frame({ type: 'activity', version: 7, seq: 13 }) });
    expect(state.changes).toBe(1);
  });
});

describe('the auto-close deadline (TASK-1149)', () => {
  const DEADLINE = at(3600);

  it('stays on the row when a frame, which does not carry it, updates the row', () => {
    const joined = liveReducer(initialLiveState(), { type: 'list', list: list([session({ autoCloseAt: DEADLINE })]) });
    const moved = liveReducer(joined, { type: 'frame', frame: frame() });
    expect(moved.rows[0].status).toBe('PAUSED');
    expect(moved.rows[0].autoCloseAt).toBe(DEADLINE);
    const active = liveReducer(moved, { type: 'frame', frame: frame({ type: 'activity', status: 'RECORDING', seq: 12 }) });
    expect(active.rows[0].autoCloseAt).toBe(DEADLINE);
  });

  it('takes the next read`s value', () => {
    const joined = liveReducer(initialLiveState(), { type: 'list', list: list([session({ autoCloseAt: DEADLINE })]) });
    const reread = liveReducer(joined, { type: 'list', list: list([session({ autoCloseAt: at(7200) })], { seq: 12 }) });
    expect(reread.rows[0].autoCloseAt).toBe(at(7200));
  });

  it('reads as null from a gateway that does not send it yet', () => {
    const { autoCloseAt: _omitted, ...older } = session();
    const joined = liveReducer(initialLiveState(), { type: 'list', list: list([older as ConsultationLiveSession]) });
    expect(joined.rows[0].autoCloseAt).toBeNull();
  });
});

describe('an activity frame', () => {
  it('sets lastSegmentAt from `at` and takes nothing else, because its state may be stale', () => {
    const next = liveReducer(joined(), {
      type: 'frame',
      frame: frame({ type: 'activity', status: 'STOPPED', processing: 'FAILED', processingReason: 'X', version: 99, at: at(120) }),
    });
    expect(row(next)).toMatchObject({ status: 'RECORDING', processing: 'IDLE', processingReason: null, version: 5, lastSegmentAt: at(120), stateSince: T0 });
    expect(next.feed).toHaveLength(0);
  });

  it('never moves lastSegmentAt backwards', () => {
    const later = liveReducer(joined(), { type: 'frame', frame: frame({ type: 'activity', at: at(120) }) });
    const earlier = liveReducer(later, { type: 'frame', frame: frame({ type: 'activity', at: at(100), seq: 12 }) });
    expect(row(earlier)?.lastSegmentAt).toBe(at(120));
  });
});

describe('when the list has to be read again', () => {
  it('a gap in seq asks for a read, and the frame is still applied', () => {
    const next = liveReducer(joined(), { type: 'frame', frame: frame({ seq: 15 }) });
    expect(next.readWanted).toBe(true);
    expect(next.seq).toBe(15);
    expect(row(next)?.status).toBe('PAUSED');
  });

  it('a resync asks for a read and moves to the head it names, including a lower one', () => {
    const next = liveReducer(joined(), { type: 'frame', frame: resync(3) });
    expect(next).toMatchObject({ readWanted: true, seq: 3 });
  });

  it('a live consultation it has no row for asks for a read, and its feed line waits for the name', () => {
    const next = liveReducer(joined(), { type: 'frame', frame: frame({ type: 'opened', consultationId: 'c-new', status: 'OPEN' }) });
    expect(next.readWanted).toBe(true);
    expect(next.feed).toHaveLength(0);

    const read = liveReducer(liveReducer(next, { type: 'read-started' }), {
      type: 'list',
      list: list([session(), session({ id: 'c-new', patientId: 'pt_new00000', status: 'OPEN' })], { seq: 11 }),
    });
    expect(read.readWanted).toBe(false);
    expect(read.feed[0]).toMatchObject({ consultationId: 'c-new', patientId: 'pt_new00000', text: 'Consultation opened' });
  });

  it('an activity frame for an unknown consultation asks for a read too', () => {
    const next = liveReducer(joined(), { type: 'frame', frame: frame({ type: 'activity', consultationId: 'c-new', status: 'RECORDING' }) });
    expect(next.readWanted).toBe(true);
  });

  it('an ended consultation it has no row for needs no read', () => {
    const next = liveReducer(joined(), { type: 'frame', frame: frame({ type: 'approved', consultationId: 'c-new', status: 'APPROVED' }) });
    expect(next.readWanted).toBe(false);
  });

  it('a capped list cannot answer an unknown id, so it does not keep asking', () => {
    const next = liveReducer(joined([session()], { truncated: true, total: 900 }), {
      type: 'frame',
      frame: frame({ type: 'opened', consultationId: 'c-new', status: 'OPEN' }),
    });
    expect(next.readWanted).toBe(false);
  });

  it('holds frames while a read is in flight, drops what the read covers and applies the rest in order', () => {
    let state = liveReducer(joined(), { type: 'read-started' });
    state = liveReducer(state, { type: 'frame', frame: frame({ type: 'paused', seq: 11, version: 6 }) });
    state = liveReducer(state, { type: 'frame', frame: frame({ type: 'started', status: 'RECORDING', seq: 12, version: 7, at: at(61) }) });
    state = liveReducer(state, { type: 'frame', frame: frame({ type: 'stopped', status: 'STOPPED', seq: 13, version: 8, at: at(62) }) });
    expect(row(state)?.status).toBe('RECORDING');

    state = liveReducer(state, { type: 'list', list: list([session({ status: 'RECORDING', version: 7 })], { seq: 12 }) });
    expect(row(state)).toMatchObject({ status: 'STOPPED', version: 8 });
    expect(state.seq).toBe(13);
    expect(state.queued).toBe(0);
    expect(state.feed.map((entry) => entry.text)).toEqual(['Recording stopped']);
  });

  it('a failed read lets the held frames through and keeps wanting the read', () => {
    let state = liveReducer(joined(), { type: 'read-started' });
    state = liveReducer(state, { type: 'frame', frame: frame() });
    state = liveReducer(state, { type: 'read-failed' });
    expect(row(state)?.status).toBe('PAUSED');
    expect(state).toMatchObject({ reading: false, readWanted: true });
  });
});

describe('pause', () => {
  it('freezes rows and the feed, counts the changes waiting, and resume applies them in order', () => {
    let state = liveReducer(joined(), { type: 'pause', at: 1000 });
    state = liveReducer(state, { type: 'frame', frame: frame({ type: 'paused', seq: 11, version: 6 }) });
    state = liveReducer(state, { type: 'frame', frame: frame({ type: 'activity', seq: 12, at: at(65) }) });
    state = liveReducer(state, { type: 'frame', frame: frame({ type: 'started', status: 'RECORDING', seq: 13, version: 7, at: at(66) }) });
    expect(row(state)).toMatchObject({ status: 'RECORDING', version: 5, lastSegmentAt: T0 });
    expect(state.feed).toHaveLength(0);
    expect(state.waiting).toBe(2);
    expect(state.pausedAt).toBe(1000);

    state = liveReducer(state, { type: 'resume' });
    expect(row(state)).toMatchObject({ status: 'RECORDING', version: 7, lastSegmentAt: at(65) });
    expect(state.feed.map((entry) => entry.text)).toEqual(['Recording resumed', 'Recording paused']);
    expect(state).toMatchObject({ paused: false, pausedAt: null, waiting: 0, queued: 0 });
  });

  it('keeps tracking seq, so a reconnect during a pause does not ask for the same frames again', () => {
    const state = liveReducer(liveReducer(joined(), { type: 'pause', at: 1 }), { type: 'frame', frame: frame() });
    expect(state.seq).toBe(11);
  });

  it('holds a list read that lands during a pause until resume', () => {
    let state = liveReducer(joined(), { type: 'read-started' });
    state = liveReducer(state, { type: 'pause', at: 1 });
    state = liveReducer(state, { type: 'list', list: list([session({ status: 'STOPPED', version: 9 })], { seq: 20 }) });
    expect(row(state)?.status).toBe('RECORDING');
    expect(state.reading).toBe(false);

    state = liveReducer(state, { type: 'resume' });
    expect(row(state)).toMatchObject({ status: 'STOPPED', version: 9 });
    expect(state.seq).toBe(20);
  });

  it('a resync during a pause drops what it held and keeps the read for after resume', () => {
    let state = liveReducer(joined(), { type: 'pause', at: 1 });
    state = liveReducer(state, { type: 'frame', frame: frame() });
    state = liveReducer(state, { type: 'frame', frame: resync(50) });
    expect(state).toMatchObject({ readWanted: true, seq: 50, queued: 0 });
    expect(state.waiting).toBe(1);
    state = liveReducer(state, { type: 'resume' });
    expect(row(state)?.status).toBe('RECORDING');
    expect(state.readWanted).toBe(true);
  });
});

describe('a read that lands behind what the stream has said', () => {
  it('keeps the read a gap asked for when the list is older than the frame', () => {
    let state = liveReducer(joined(), { type: 'read-started' });
    state = liveReducer(state, { type: 'frame', frame: frame({ seq: 15 }) });
    expect(state.readWanted).toBe(true);
    state = liveReducer(state, { type: 'list', list: list([session()], { seq: 12 }) });
    expect(state.readWanted).toBe(true);
    expect(state.seq).toBe(15);
  });

  it('lets it go when the list covers the frame', () => {
    let state = liveReducer(joined(), { type: 'read-started' });
    state = liveReducer(state, { type: 'frame', frame: frame({ seq: 15 }) });
    state = liveReducer(state, { type: 'list', list: list([session()], { seq: 15 }) });
    expect(state.readWanted).toBe(false);
  });
});

describe('a heartbeat', () => {
  it('at the head says nothing was missed', () => {
    const state = joined();
    expect(liveReducer(state, { type: 'frame', frame: heartbeat(10) })).toBe(state);
  });

  it('above the head means frames were missed: read the list, and leave the rows alone', () => {
    const next = liveReducer(joined(), { type: 'frame', frame: heartbeat(14) });
    expect(next.readWanted).toBe(true);
    expect(row(next)?.status).toBe('RECORDING');
    expect(next.feed).toHaveLength(0);
  });

  it('below the head means the sequence restarted: read the list and follow the new numbers', () => {
    let state = liveReducer(joined([session()], { seq: 900 }), { type: 'read-started' });
    state = liveReducer(state, { type: 'list', list: list([session()], { seq: 900 }) });
    state = liveReducer(state, { type: 'frame', frame: heartbeat(3) });
    expect(state).toMatchObject({ readWanted: true, seq: 3 });

    state = liveReducer(state, { type: 'frame', frame: frame({ seq: 4 }) });
    expect(state.seq).toBe(4);
    expect(row(state)?.status).toBe('PAUSED');
  });

  it('below the head drops what a pause held, because those numbers mean nothing now', () => {
    let state = liveReducer(joined([session()], { seq: 900 }), { type: 'pause', at: 1 });
    state = liveReducer(state, { type: 'frame', frame: frame({ seq: 901 }) });
    state = liveReducer(state, { type: 'frame', frame: heartbeat(3) });
    expect(state).toMatchObject({ queued: 0, seq: 3, readWanted: true });
    state = liveReducer(state, { type: 'resume' });
    expect(row(state)?.status).toBe('RECORDING');
  });
});

describe('a long pause', () => {
  const LIMIT = 1000;

  function pausedWith(count: number): LiveState {
    let state = liveReducer(joined(), { type: 'pause', at: 1 });
    for (let index = 1; index <= count; index += 1) {
      state = liveReducer(state, { type: 'frame', frame: frame({ type: 'activity', seq: 10 + index }) });
    }
    return state;
  }

  it('holds up to the replay size', () => {
    const state = pausedWith(LIMIT);
    expect(state.queued).toBe(LIMIT);
    expect(state.readWanted).toBe(false);
  });

  it('past it, lets go of what it held and asks for a read, and resume applies nothing stale', () => {
    let state = pausedWith(LIMIT);
    state = liveReducer(state, { type: 'frame', frame: frame({ type: 'stopped', status: 'STOPPED', version: 9, seq: 10 + LIMIT + 1 }) });
    expect(state).toMatchObject({ queued: 0, readWanted: true, waiting: 1 });

    state = liveReducer(state, { type: 'frame', frame: frame({ type: 'paused', version: 10, seq: 10 + LIMIT + 2 }) });
    expect(state).toMatchObject({ queued: 0, waiting: 2 });

    state = liveReducer(state, { type: 'resume' });
    expect(row(state)).toMatchObject({ status: 'RECORDING', version: 5 });
    expect(state).toMatchObject({ paused: false, readWanted: true, waiting: 0 });
  });

  it('holding one more frame copies nothing that is already held', () => {
    const before = pausedWith(50);
    const after = liveReducer(before, { type: 'frame', frame: frame({ type: 'activity', seq: 61 }) });
    expect(after.queue?.earlier).toBe(before.queue);
  });
});

describe('the governing workflow run', () => {
  const now = Date.parse(T0) + 1000;

  it('needs a person once it failed or timed out, whatever the session is doing', () => {
    expect(attentionOf(session({ governingRunStatus: 'FAILED' }), now, 180_000)).toEqual({ kind: 'workflow' });
    expect(attentionOf(session({ status: 'OPEN', governingRunStatus: 'TIMED_OUT' }), now, 180_000)).toEqual({ kind: 'workflow' });
    expect(attentionOf(session({ governingRunStatus: 'RUNNING' }), now, 180_000)).toBeNull();
    expect(attentionOf(session({ governingRunStatus: 'COMPLETED' }), now, 180_000)).toBeNull();
    expect(attentionOf(session({ governingRunStatus: null }), now, 180_000)).toBeNull();
  });

  it('a failed consultation and a hold are named first, and silence is not hidden by it', () => {
    expect(attentionOf(session({ processing: 'FAILED', governingRunStatus: 'FAILED' }), now, 180_000)?.kind).toBe('failed');
    expect(attentionOf(session({ processingReason: 'GUARDRAIL_HOLD', governingRunStatus: 'FAILED' }), now, 180_000)?.kind).toBe('hold');
    expect(attentionOf(session({ lastSegmentAt: null, stateSince: T0, governingRunStatus: 'FAILED' }), now + 600_000, 180_000)?.kind).toBe('silent');
  });

  it('moves the session to needs attention', () => {
    const state = joined([session({ id: 'run-failed', status: 'PAUSED', governingRunStatus: 'FAILED' })]);
    expect(groupSessions(state.rows, now, 180_000).attention.map((item) => item.row.id)).toEqual(['run-failed']);
  });

  it('a frame updates the row and says so in the feed, without counting as a Timeline event', () => {
    const next = liveReducer(joined(), { type: 'frame', frame: governingRun() });
    expect(row(next)).toMatchObject({ governingRunStatus: 'FAILED', status: 'RECORDING', version: 5, lastChangeAt: at(60) });
    expect(next.feed[0]).toMatchObject({ consultationId: 'c-1', text: 'Workflow failed', at: at(60) });
    expect(next.changes).toBe(0);
    expect(next.seq).toBe(11);

    const timedOut = liveReducer(joined(), { type: 'frame', frame: governingRun({ governingRunStatus: 'TIMED_OUT' }) });
    expect(timedOut.feed[0]?.text).toBe('Workflow timed out');
  });

  it('a run that recovers clears the attention and adds no line to the feed', () => {
    const next = liveReducer(joined([session({ governingRunStatus: 'FAILED' })]), { type: 'frame', frame: governingRun({ governingRunStatus: 'RUNNING' }) });
    expect(row(next)?.governingRunStatus).toBe('RUNNING');
    expect(next.feed).toHaveLength(0);
  });

  it('a frame for a consultation with no row asks for no read: it may have ended long ago', () => {
    const next = liveReducer(joined(), { type: 'frame', frame: governingRun({ consultationId: 'c-old' }) });
    expect(next.readWanted).toBe(false);
    expect(next.feed).toHaveLength(0);
    expect(next.seq).toBe(11);
  });

  it('waits out a pause and counts as an update only when it is news', () => {
    let state = liveReducer(joined(), { type: 'pause', at: 1 });
    state = liveReducer(state, { type: 'frame', frame: governingRun({ governingRunStatus: 'RUNNING' }) });
    expect(state.waiting).toBe(0);
    state = liveReducer(state, { type: 'frame', frame: governingRun({ seq: 12 }) });
    expect(state.waiting).toBe(1);
    expect(row(state)?.governingRunStatus).toBeNull();
    state = liveReducer(state, { type: 'resume' });
    expect(row(state)?.governingRunStatus).toBe('FAILED');
  });
});

describe('following one consultation', () => {
  it('counts seq for every frame but applies only its own, and an unknown other id asks for no read', () => {
    const state = liveReducer(initialLiveState('c-1'), { type: 'list', list: list([session()]) });
    const other = liveReducer(state, { type: 'frame', frame: frame({ consultationId: 'c-other' }) });
    expect(other).toMatchObject({ seq: 11, readWanted: false, feed: [] });

    const own = liveReducer(other, { type: 'frame', frame: frame({ seq: 12 }) });
    expect(row(own)?.status).toBe('PAUSED');
  });
});

describe('needs attention', () => {
  const now = Date.parse(T0) + 600_000;
  const threshold = 180_000;

  it('names a failed run, and a guardrail hold of either kind', () => {
    expect(attentionOf(session({ status: 'STOPPED', processing: 'FAILED' }), now, threshold)?.kind).toBe('failed');
    expect(attentionOf(session({ status: 'STOPPED', processingReason: 'GUARDRAIL_HOLD' }), now, threshold)?.kind).toBe('hold');
    expect(attentionOf(session({ status: 'STOPPED', processingReason: 'EGRESS_REDACTION_UNAVAILABLE' }), now, threshold)?.kind).toBe('hold');
    expect(attentionOf(session({ status: 'STOPPED', processingReason: 'NOTE_READY' }), now, threshold)).toBeNull();
  });

  it('a RECORDING session goes silent only above the threshold', () => {
    const lastSegmentAt = new Date(now - threshold).toISOString();
    const stateSince = new Date(now - 2 * threshold).toISOString();
    expect(attentionOf(session({ stateSince, lastSegmentAt: new Date(now - threshold + 1).toISOString() }), now, threshold)).toBeNull();
    expect(attentionOf(session({ stateSince, lastSegmentAt }), now, threshold)).toBeNull();
    expect(attentionOf(session({ stateSince, lastSegmentAt: new Date(now - threshold - 1).toISOString() }), now, threshold)).toMatchObject({
      kind: 'silent',
      silentForMs: threshold + 1,
    });
  });

  it('counts from the state start when no segment was stored yet', () => {
    expect(attentionOf(session({ lastSegmentAt: null }), now, threshold)?.kind).toBe('silent');
    expect(attentionOf(session({ lastSegmentAt: null, stateSince: new Date(now - 1000).toISOString() }), now, threshold)).toBeNull();
  });

  it('a recording that just resumed is not silent for the time it spent paused', () => {
    const resumed = session({ stateSince: new Date(now - 5000).toISOString(), lastSegmentAt: new Date(now - 900_000).toISOString() });
    expect(attentionOf(resumed, now, threshold)).toBeNull();
  });

  it('only RECORDING can be silent', () => {
    expect(attentionOf(session({ status: 'PAUSED', lastSegmentAt: null }), now, threshold)).toBeNull();
    expect(attentionOf(session({ status: 'OPEN', lastSegmentAt: null }), now, threshold)).toBeNull();
  });
});

describe('groups', () => {
  it('sorts sessions into needs attention, in session and after the session, longest in state first', () => {
    const now = Date.parse(T0) + 3_600_000;
    const state = joined(
      [
        session({ id: 'open', status: 'OPEN', stateSince: at(300), lastSegmentAt: null }),
        session({ id: 'recording', stateSince: at(100), lastSegmentAt: new Date(now - 1000).toISOString() }),
        session({ id: 'paused', status: 'PAUSED', stateSince: at(200) }),
        session({ id: 'stopped', status: 'STOPPED', processingReason: 'NOTE_READY' }),
        session({ id: 'failed', status: 'STOPPED', processing: 'FAILED' }),
        session({ id: 'silent', lastSegmentAt: null }),
      ],
      {},
    );
    const groups = groupSessions(state.rows, now, 180_000);
    expect(groups.attention.map((item) => item.row.id)).toEqual(['failed', 'silent']);
    expect(groups.session.map((item) => item.row.id)).toEqual(['recording', 'paused', 'open']);
    expect(groups.after.map((item) => item.row.id)).toEqual(['stopped']);
  });
});

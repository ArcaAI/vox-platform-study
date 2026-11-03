/**
 * TASK-1143 AC-1, AC-2, AC-5, AC-6, AC-7 — the live monitor's state: what a frame does to a row, when
 * the list has to be read again, what a pause holds back, and how a session lands in a group.
 */
import { describe, expect, it } from 'vitest';
import type { ConsultationLiveFrame, ConsultationLiveList, ConsultationLiveResyncFrame, ConsultationLiveSession } from '@arcaai/types';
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
    expect(state.queue).toHaveLength(0);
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
    expect(state).toMatchObject({ paused: false, pausedAt: null, waiting: 0, queue: [] });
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
    expect(state).toMatchObject({ readWanted: true, seq: 50, queue: [] });
    expect(state.waiting).toBe(1);
    state = liveReducer(state, { type: 'resume' });
    expect(row(state)?.status).toBe('RECORDING');
    expect(state.readWanted).toBe(true);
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

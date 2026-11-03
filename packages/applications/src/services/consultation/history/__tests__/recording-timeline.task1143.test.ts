/**
 * TASK-1143 (AC-10, AC-14, AC-18) — placing a moment on the recording timeline.
 *
 * Normal case: a session's bound offset IS its part's `startMs`, so `t0Ms` is already the position.
 * The manifest diverges from the binding in a capture group, where sibling mics bind to one cursor
 * but their parts are laid end to end, so the mapping goes through the part, not `t0Ms` alone.
 */
import { describe, expect, it } from 'vitest';
import { buildRecordingTimeline, type TimelineManifestPart } from '../recording-timeline';

const part = (sttSessionId: string | null, startMs: number, durationMs: number): TimelineManifestPart => ({ sttSessionId, startMs, durationMs });
const at = (sec: number) => new Date(Date.UTC(2026, 10, 4, 9, 0, sec));

describe('segment position', () => {
  it('a session bound at its part start keeps t0Ms as the position', () => {
    const timeline = buildRecordingTimeline({ parts: [part('s1', 60_000, 30_000)], bindings: new Map([['s1', 60_000]]) });
    expect(timeline.segmentOffset({ sttSessionId: 's1', t0Ms: 62_000 })).toBe(62_000);
    expect(timeline.partOffset({ sttSessionId: 's1', t0Ms: 62_000 })).toBe(62_000);
  });

  it('a second mic of a capture group plays inside its own part, not at the shared binding', () => {
    const timeline = buildRecordingTimeline({
      parts: [part('mic-a', 4_500, 10_000), part('mic-b', 14_500, 10_000)],
      bindings: new Map([
        ['mic-a', 4_500],
        ['mic-b', 4_500],
      ]),
    });
    expect(timeline.segmentOffset({ sttSessionId: 'mic-a', t0Ms: 6_500 })).toBe(6_500);
    expect(timeline.segmentOffset({ sttSessionId: 'mic-b', t0Ms: 6_500 })).toBe(16_500);
  });

  it('a session with no stored part keeps t0Ms for reading but is not inside a part', () => {
    const timeline = buildRecordingTimeline({ parts: [part('s1', 0, 5_000)], bindings: new Map([['s1', 0], ['s2', 5_000]]) });
    expect(timeline.segmentOffset({ sttSessionId: 's2', t0Ms: 5_500 })).toBe(5_500);
    expect(timeline.partOffset({ sttSessionId: 's2', t0Ms: 5_500 })).toBeUndefined();
  });

  it('a part with no recorded binding falls back to t0Ms', () => {
    const timeline = buildRecordingTimeline({ parts: [part('s1', 3_000, 5_000)], bindings: new Map() });
    expect(timeline.segmentOffset({ sttSessionId: 's1', t0Ms: 3_500 })).toBe(3_500);
  });

  it('a segment past the end of its part is not inside it', () => {
    const timeline = buildRecordingTimeline({ parts: [part('s1', 0, 5_000)], bindings: new Map([['s1', 0]]) });
    expect(timeline.partOffset({ sttSessionId: 's1', t0Ms: 5_000 })).toBeUndefined();
    expect(timeline.partOffset({ sttSessionId: 's1', t0Ms: 4_999 })).toBe(4_999);
  });

  it('a session-relative time (the aggregate transcript rows) lands inside its part', () => {
    const timeline = buildRecordingTimeline({ parts: [part('s1', 60_000, 30_000)], bindings: new Map([['s1', 60_000]]) });
    expect(timeline.sessionOffset('s1', 2_000)).toBe(62_000);
    expect(timeline.sessionOffset('s2', 2_000)).toBeNull();
    expect(timeline.sessionOffset(null, 2_000)).toBeNull();
    expect(timeline.sessionOffset('s1', null)).toBeNull();
  });
});

describe('wall-clock position', () => {
  // Speech is captured from 09:00:00; each final lands as its utterance ends.
  const timeline = buildRecordingTimeline({
    parts: [part('s1', 60_000, 30_000), part('s2', 90_000, 10_000)],
    bindings: new Map([
      ['s1', 60_000],
      ['s2', 90_000],
    ]),
    anchors: [
      { sttSessionId: 's1', t1Ms: 70_000, at: at(10) }, // starts 09:00:00
      { sttSessionId: 's1', t1Ms: 85_000, at: at(25) },
      { sttSessionId: 's2', t1Ms: 95_000, at: at(55) }, // starts 09:00:50, after a stop
    ],
  });

  it('a moment inside a part is placed by the nearest final before it', () => {
    expect(timeline.wallOffset(at(15))).toBe(75_000);
    expect(timeline.wallOffset(at(25))).toBe(85_000);
  });

  it('before the first final, it is measured back from that final', () => {
    expect(timeline.wallOffset(at(4))).toBe(64_000);
  });

  it('a moment between two parts is outside the recording', () => {
    expect(timeline.wallOffset(at(40))).toBeUndefined();
  });

  it('a moment just outside a part (a start or stop click) snaps to its edge', () => {
    expect(timeline.wallOffset(at(0))).toBe(60_000);
    const justBefore = new Date(at(0).getTime() - 2_000);
    expect(timeline.wallOffset(justBefore)).toBe(60_000);
    const justAfter = new Date(at(30).getTime() + 2_000);
    expect(timeline.wallOffset(justAfter)).toBe(90_000);
  });

  it('wall time during a pause does not run past the next final', () => {
    const paused = buildRecordingTimeline({
      parts: [part('s1', 0, 30_000)],
      bindings: new Map([['s1', 0]]),
      anchors: [
        { sttSessionId: 's1', t1Ms: 10_000, at: at(10) },
        { sttSessionId: 's1', t1Ms: 12_000, at: at(50) }, // 38s of pause between them
      ],
    });
    expect(paused.wallOffset(at(11))).toBe(11_000);
    expect(paused.wallOffset(at(30))).toBe(12_000);
  });

  it('a part with no finals cannot place a wall-clock moment', () => {
    const silent = buildRecordingTimeline({ parts: [part('s1', 0, 30_000)], bindings: new Map([['s1', 0]]), anchors: [] });
    expect(silent.wallOffset(at(5))).toBeUndefined();
  });

  it('no parts, no offsets', () => {
    const none = buildRecordingTimeline({ parts: [], bindings: new Map(), anchors: [] });
    expect(none.wallOffset(at(5))).toBeUndefined();
    expect(none.partOffset({ sttSessionId: 's1', t0Ms: 10 })).toBeUndefined();
  });
});

/**
 * The two stores keep different clocks, and both must land on the same spot. `TranscriptSegment.t0Ms`
 * is what the STT worker sent, seconds from its session's start (`apps/stt` `build_transcript_segments`,
 * `SttInternalService.persistTranscriptSegments` adds nothing). The per-utterance `ContextItem.t0Ms` is
 * the session's bound offset plus that (`TranscriptRecordService.ingestSegments`).
 */
describe('one utterance, as both stores keep it', () => {
  it.each([
    ['the bound offset is the part`s start', 60_000],
    ['the bound offset differs, as in a capture group', 5_000],
  ])('plays at the same position when %s', (_name, boundOffset) => {
    const timeline = buildRecordingTimeline({
      parts: [{ sttSessionId: 's1', startMs: 60_000, durationMs: 30_000 }],
      bindings: new Map([['s1', boundOffset]]),
    });
    const sessionRelative = 2_000;
    const contextItemT0 = boundOffset + sessionRelative;

    expect(timeline.sessionOffset('s1', sessionRelative)).toBe(62_000);
    expect(timeline.segmentOffset({ sttSessionId: 's1', t0Ms: contextItemT0 })).toBe(62_000);
  });
});

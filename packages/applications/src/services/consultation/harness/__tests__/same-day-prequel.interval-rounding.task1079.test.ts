/**
 * TASK-1079 lane N3 item 6 (e2e r8) — the live note said "6 minutes" and the final note "7 minutes" for the
 * same two encounters (6 min 42 s start to start): the live line floored, the final line
 * (`elapsedBetween` in the note composer) rounds. Both now take their whole minutes from one function.
 */
import { describe, expect, it } from 'vitest';

import { elapsedMinutes } from '../../note-composition/elapsed-minutes';
import { resolveEarlierEncounters } from '../same-day-prequel';

const RECAP = JSON.stringify({
  schema: 'hope.encounter_recap.v2',
  sections: [{ key: 'reason', label: 'Reason', lines: [{ text: 'Chest tightness for two days.', citations: [] }] }],
});
const reader = { findEncounterArtifact: async () => ({ content: RECAP, createdAt: new Date('2026-10-18T14:41:21Z') }) };
const STARTS: Record<number, Date> = { 1: new Date('2026-10-18T14:36:58Z'), 2: new Date('2026-10-18T14:43:40Z') };
const intervalLine = async () =>
  (
    await resolveEarlierEncounters(
      reader,
      { id: 'c-1', currentEncounterSeq: 2 },
      {
        timeZone: 'UTC',
        now: new Date('2026-10-18T14:43:40Z'),
        encounterStartedAt: async (seq) => STARTS[seq] ?? null,
      },
    )
  )
    .split('\n')
    .find((line) => line.startsWith('Interval since last visit'));

describe('the live interval rounds exactly as the final note does', () => {
  it('6 min 42 s start to start is 7 minutes, not 6', async () => {
    expect(await intervalLine()).toBe(
      'Interval since last visit: 7 minutes (Encounter 1 began 7 minutes before this visit began) — write the interval as "7 minutes since the previous visit on 2026-10-18", never as a clock time.',
    );
  });

  it('the shared minute count rounds to the nearest minute', () => {
    expect(elapsedMinutes(402_000)).toBe(7);
    expect(elapsedMinutes(389_000)).toBe(6);
    expect(elapsedMinutes(0)).toBe(0);
  });
});

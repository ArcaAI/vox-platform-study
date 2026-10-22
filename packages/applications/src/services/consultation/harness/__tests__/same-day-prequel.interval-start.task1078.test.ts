/**
 * TASK-1078 lane N1 (e2e r7 L2 enc 2) — the live note's "Interval Since Last Visit" read "1 minute"
 * while the final note read the real interval. The live line measured from Encounter 1's RECAP (written
 * when its note was ready, 14:41:21) to the start of Encounter 2 (14:42:19); the final note measures
 * from the start of Encounter 1 (14:36:58) to the start of Encounter 2. With the encounters' start
 * times the live line now measures the same interval.
 */
import { describe, expect, it } from 'vitest';

import { resolveEarlierEncounters } from '../same-day-prequel';

const RECAP = JSON.stringify({
  schema: 'hope.encounter_recap.v2',
  sections: [{ key: 'reason', label: 'Reason', lines: [{ text: 'Chest tightness for two days.', citations: [] }] }],
});
const reader = { findEncounterArtifact: async () => ({ content: RECAP, createdAt: new Date('2026-10-18T14:41:21Z') }) };
const STARTS: Record<number, Date> = { 1: new Date('2026-10-18T14:36:58Z'), 2: new Date('2026-10-18T14:42:19Z') };
const intervalLine = async (options: Parameters<typeof resolveEarlierEncounters>[2]) =>
  (await resolveEarlierEncounters(reader, { id: 'c-1', currentEncounterSeq: 2 }, options))
    .split('\n')
    .find((line) => line.startsWith('Interval since last visit'));

describe('the live interval is measured start to start, like the final note', () => {
  it('with the encounters’ start times: 5 minutes, not 1', async () => {
    expect(
      await intervalLine({ timeZone: 'UTC', now: new Date('2026-10-18T14:42:19Z'), encounterStartedAt: async (seq) => STARTS[seq] ?? null }),
    ).toBe(
      'Interval since last visit: 5 minutes (Encounter 1 began 5 minutes before this visit began) — write the interval as "5 minutes since the previous visit on 2026-10-18", never as a clock time.',
    );
  });

  it('an unknown start falls back to the recap time', async () => {
    expect(await intervalLine({ timeZone: 'UTC', now: new Date('2026-10-18T14:42:19Z'), encounterStartedAt: async () => null })).toContain(
      'Interval since last visit: 1 minute (Encounter 1 ended',
    );
  });

  it('a start-time reader that throws falls back to the recap time', async () => {
    expect(
      await intervalLine({
        timeZone: 'UTC',
        now: new Date('2026-10-18T14:43:30Z'),
        encounterStartedAt: async () => {
          throw new Error('db down');
        },
      }),
    ).toContain('Interval since last visit: 2 minutes (Encounter 1 ended');
  });
});

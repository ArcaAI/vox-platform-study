/**
 * TASK-1075 item 5 (e2e r4 L2 enc 2) — the live note's "Interval Since Last Visit" read "Interval since
 * last visit runs from 2026-10-18 08:25 UTC": the prompt line said "runs from this encounter,
 * 2026-10-18 08:25 UTC" and the model copied the clock time. The final note said "11 minutes". The
 * line now states the interval itself, measured to when the current encounter's prompt context was
 * resolved (its start).
 */
import { describe, expect, it } from 'vitest';

import { resolveEarlierEncounters } from '../same-day-prequel';

const RECAP = JSON.stringify({
  schema: 'hope.encounter_recap.v2',
  sections: [{ key: 'reason', label: 'Reason', lines: [{ text: 'Chest tightness for two days.', citations: [] }] }],
});
const reader = { findEncounterArtifact: async () => ({ content: RECAP, createdAt: new Date('2026-10-18T08:25:40Z') }) };
const intervalLine = async (now: Date) =>
  (await resolveEarlierEncounters(reader, { id: 'c-1', currentEncounterSeq: 2 }, { timeZone: 'UTC', now }))
    .split('\n')
    .find((line) => line.startsWith('Interval since last visit'));

describe('the interval since the last visit is stated as a duration', () => {
  it('minutes', async () => {
    expect(await intervalLine(new Date('2026-10-18T08:36:50Z'))).toBe(
      'Interval since last visit: 11 minutes (Encounter 1 ended 11 minutes before this visit began) — write the interval as "11 minutes since the previous visit on 2026-10-18", never as a clock time.',
    );
  });

  it('hours and minutes, and one of each in the singular', async () => {
    expect(await intervalLine(new Date('2026-10-18T09:26:40Z'))).toContain('Interval since last visit: 61 minutes (');
  });

  it('under a minute', async () => {
    expect(await intervalLine(new Date('2026-10-18T08:25:50Z'))).toContain('Interval since last visit: less than a minute (');
  });

  it('days', async () => {
    expect(await intervalLine(new Date('2026-10-20T09:00:00Z'))).toContain('Interval since last visit: 2 days (');
  });
});

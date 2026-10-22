/**
 * TASK-1073 D-1 (e2e r2 L2, consultation 01a14d1d…): encounter 2's live note still read "Interval
 * since last visit … is not stated" and reviewed encounter 2's own changes as the previous plan,
 * although the live prompt carried encounter 1's recap under "### Encounter 1 of this consultation
 * (…) — the patient's most recent previous visit". The block named the visit but left the small model
 * to infer both sections from it. The most recent previous encounter now states them: the interval
 * runs from its time, and its plan (what it sent the patient for and left open) is the plan to review.
 */
import { describe, expect, it } from 'vitest';

import { resolveEarlierEncounters } from '../same-day-prequel';

/** Encounter 1's recap as the live run stored it (citations trimmed). */
const RECAP = JSON.stringify({
  schema: 'hope.encounter_recap.v2',
  sections: [
    { key: 'reason', label: 'Reason', lines: [{ text: 'Had chest tightness for two days, mostly when climbing the stairs.', citations: [] }] },
    { key: 'medicines', label: 'Medicines', lines: [{ text: 'Allergic to penicillin, gives a rash.', citations: [] }] },
    {
      key: 'sent_for',
      label: 'Sent for',
      lines: [
        { text: 'Sending for an ECG.', citations: [] },
        { text: 'Sending for a troponin blood test.', citations: [] },
      ],
    },
    { key: 'since_then', label: 'Since then', lines: [] },
    { key: 'still_open', label: 'Still open', lines: [{ text: 'Come back with the results.', citations: [] }] },
  ],
});

const NOW = new Date('2026-10-18T04:00:00Z');
const reader = (content: string) => ({ findEncounterArtifact: async () => ({ content, createdAt: new Date('2026-10-18T03:48:29Z') }) });

describe('the most recent previous encounter states the interval and the plan to review', () => {
  it('names where the interval runs from and lists its plan', async () => {
    const text = await resolveEarlierEncounters(reader(RECAP), { id: 'c-1', currentEncounterSeq: 2 }, { timeZone: 'UTC', now: NOW });

    expect(text.split('\n').slice(-6)).toEqual([
      '- Come back with the results.',
      'Interval since last visit: 12 minutes (Encounter 1 ended 12 minutes before this visit began) — write the interval as "12 minutes since the previous visit on 2026-10-18", never as a clock time.',
      'Previous plan to review at this visit (from this encounter):',
      '- Sending for an ECG.',
      '- Sending for a troponin blood test.',
      '- Come back with the results.',
    ]);
  });

  it('an encounter that ordered nothing states the interval only', async () => {
    const recap = JSON.stringify({
      schema: 'hope.encounter_recap.v2',
      sections: [{ key: 'reason', label: 'Reason', lines: [{ text: 'Cough for a week.', citations: [] }] }],
    });
    const text = await resolveEarlierEncounters(reader(recap), { id: 'c-1', currentEncounterSeq: 2 }, { timeZone: 'UTC', now: NOW });

    expect(text).toContain(
      'Interval since last visit: 12 minutes (Encounter 1 ended 12 minutes before this visit began) — write the interval as "12 minutes since the previous visit on 2026-10-18", never as a clock time.',
    );
    expect(text).not.toContain('Previous plan to review');
  });
});

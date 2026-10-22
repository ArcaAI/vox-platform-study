/**
 * TASK-1068 D-1 (e2e 2026-10-14, consultation 01a1398f…): the encounter-2 live note's "Interval
 * since last visit" read "previous visit was on 2025-06-18" — the client's prior record — because
 * encounter 1 of the SAME consultation, an hour earlier, reached the live prompt nowhere. The live
 * lane now carries each earlier encounter's recap, dated, the last one named as the most recent
 * previous visit, beside the same-day prequel.
 */
import { ContextItemType } from '@arcaai/domains';
import { describe, expect, it } from 'vitest';

import { sameDayPrequelRecords } from '../../note-composition/prompt-hygiene';
import { resolveEarlierEncounters } from '../same-day-prequel';

const RECAP_1 = JSON.stringify({
  schema: 'hope.encounter_recap.v2',
  sections: [
    {
      key: 'reason',
      label: 'Reason',
      lines: [{ text: 'Chest tightness for two days.', citations: [{ itemId: 'a', versionNumber: 1, label: 'S2', kind: 'segment', t0Ms: 1 }] }],
    },
    { key: 'sent_for', label: 'Sent for', lines: [] },
    { key: 'still_open', label: 'Still open', lines: [{ text: 'ECG and troponin today.', citations: [] }] },
  ],
});

function reader(recaps: Record<number, { content: string; createdAt: Date } | null>) {
  const calls: Array<[string, ContextItemType, number]> = [];
  return {
    calls,
    findEncounterArtifact: async (consultationId: string, type: ContextItemType, seq: number) => {
      calls.push([consultationId, type, seq]);
      return recaps[seq] ?? null;
    },
  };
}

describe('resolveEarlierEncounters', () => {
  it("renders each earlier encounter's recap, dated, the last named the most recent previous visit", async () => {
    const r = reader({
      1: { content: RECAP_1, createdAt: new Date('2026-10-14T08:40:17Z') },
      2: { content: RECAP_1, createdAt: new Date('2026-10-14T09:10:00Z') },
    });

    const text = await resolveEarlierEncounters(r, { id: 'c-1', currentEncounterSeq: 3 }, { timeZone: 'UTC', now: new Date('2026-10-14T09:40:00Z') });

    expect(r.calls).toEqual([
      ['c-1', ContextItemType.ENCOUNTER_RECAP, 1],
      ['c-1', ContextItemType.ENCOUNTER_RECAP, 2],
    ]);
    expect(text).toBe(
      [
        '### Encounter 1 of this consultation (2026-10-14 08:40 UTC)',
        'Reason:',
        '- Chest tightness for two days.',
        'Still open:',
        '- ECG and troponin today.',
        '',
        "### Encounter 2 of this consultation (2026-10-14 09:10 UTC) — the patient's most recent previous visit",
        'Reason:',
        '- Chest tightness for two days.',
        'Still open:',
        '- ECG and troponin today.',
        // TASK-1073 D-1 — the most recent previous encounter states the interval and the plan to review.
        // TASK-1075 item 5 — as a duration, never a clock time.
        'Interval since last visit: 30 minutes (Encounter 2 ended 30 minutes before this visit began) — write the interval as "30 minutes since the previous visit on 2026-10-14", never as a clock time.',
        'Previous plan to review at this visit (from this encounter):',
        '- ECG and troponin today.',
      ].join('\n'),
    );
  });

  it('carries no citation label of the earlier encounter (its S-numbers mean other lines now)', async () => {
    const text = await resolveEarlierEncounters(
      reader({ 1: { content: RECAP_1, createdAt: new Date('2026-10-14T08:40:17Z') } }),
      { id: 'c-1', currentEncounterSeq: 2 },
      { timeZone: 'UTC' },
    );

    expect(text).not.toMatch(/\[S\d/);
    expect(text).toContain("— the patient's most recent previous visit");
  });

  it('is empty for a first encounter, an unreadable recap, or a reader that throws', async () => {
    expect(await resolveEarlierEncounters(reader({}), { id: 'c-1', currentEncounterSeq: 1 })).toBe('');
    expect(await resolveEarlierEncounters(reader({ 1: { content: 'not json', createdAt: new Date() } }), { id: 'c-1', currentEncounterSeq: 2 })).toBe(
      '',
    );
    const throwing = {
      findEncounterArtifact: async () => {
        throw new Error('db down');
      },
    };
    expect(await resolveEarlierEncounters(throwing, { id: 'c-1', currentEncounterSeq: 2 })).toBe('');
    expect(await resolveEarlierEncounters(null, { id: 'c-1', currentEncounterSeq: 2 })).toBe('');
  });

  it('each encounter is its own history record, so the budget trim drops the oldest whole', async () => {
    const text = await resolveEarlierEncounters(
      reader({
        1: { content: RECAP_1, createdAt: new Date('2026-10-14T08:40:17Z') },
        2: { content: RECAP_1, createdAt: new Date('2026-10-14T09:10:00Z') },
      }),
      { id: 'c-1', currentEncounterSeq: 3 },
      { timeZone: 'UTC' },
    );
    const prequel = '### Earlier visit today (07:00 UTC, status APPROVED)\nMorning note.';

    expect(sameDayPrequelRecords(`${prequel}\n\n${text}`).map((record) => record.split('\n')[0])).toEqual([
      '### Earlier visit today (07:00 UTC, status APPROVED)',
      '### Encounter 1 of this consultation (2026-10-14 08:40 UTC)',
      "### Encounter 2 of this consultation (2026-10-14 09:10 UTC) — the patient's most recent previous visit",
    ]);
  });
});

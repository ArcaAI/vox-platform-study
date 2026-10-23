/**
 * TASK-1094 round 2 (lane R2-B), from the round-1 local e2e (ALaaS → local HOPE, BREN):
 *   D4 — the note's "Prepared by" named the HOPE user of record ("Sophia Lee"); ALaaS shows the
 *        consultant it sent for the encounter (Dr. Aneesh Sugunan). Owner decision: the preparer is the
 *        consultant name the client sent for the encounter, NEVER the HOPE user's display name. With no
 *        client-sent name, no preparer is stated (the post-pass then drops any the model invents).
 *   Interval — the revisit is a NEW consultation chained to this morning's (same-day prequel), so it
 *        holds ONE spoken encounter and the interval line was never written: the model filled "Interval
 *        Since Last Visit" with the doctor's "Review in 4 weeks". The same-day previous visit now gives
 *        the interval, dated, with the follow-up warning.
 */
import { describe, expect, it } from 'vitest';

import { composeFromSnapshot, type NoteCompositionSettings, type NoteSourceSnapshot } from '../note-input-composer.service';
import { estimateCounts, type TokenCountResult } from '../text-token-count.client';

const SETTINGS: NoteCompositionSettings = {
  singlePassRatio: 0.6,
  safetyTokens: 512,
  outputTokensPerSection: 384,
  outputOverheadTokens: 256,
  maxCallOutputTokens: 6144,
  maxSectionGroups: 10,
  repairPasses: 1,
};
const exact = async (texts: readonly string[]): Promise<TokenCountResult> => ({ ...estimateCounts(texts), mode: 'exact', id: 'lm-studio:gemma' });

const HEADINGS = [
  { key: 'patient_identifiers', title: 'Patient Identifiers' },
  { key: 'interval', title: 'Interval Since Last Visit' },
  { key: 'plan', title: 'Plan of Care – Current' },
  { key: 'follow_up', title: 'Follow-Up & Monitoring Strategy' },
  { key: 'prepared_by', title: 'Prepared By & Signatories' },
];

function snapshot(overrides: Partial<NoteSourceSnapshot> = {}): NoteSourceSnapshot {
  return {
    consultationId: 'c2',
    tenantId: 't1',
    model: { slug: 'gemma', wireModelId: 'gemma', provider: 'lm-studio', contextWindow: 32768 },
    headings: HEADINGS,
    encounters: [
      {
        seq: 1,
        visitType: 'revisit',
        startedAt: '2026-10-22T16:17:00.000Z',
        segments: [
          { id: 'seg-1', versionNumber: 1, segmentSeq: 1, speaker: 'doctor', t0Ms: 1000, text: 'Your ECG is normal. Review in four weeks.' },
        ],
        ledger: null,
      },
    ],
    legacyTranscripts: [],
    preSummary: null,
    background: [],
    results: [],
    attachmentTranscripts: [],
    draft: null,
    consultationDay: '2026-10-22',
    ...overrides,
  };
}

const today = async (snap: NoteSourceSnapshot) =>
  (await composeFromSnapshot(snap, { mode: 'final', system: 'SYSTEM', settings: SETTINGS, counter: exact, planId: 'plan-1' })).blocks.find(
    (block) => block.key === 'today',
  )?.content ?? '';

describe('D4 — the preparer is the consultant the client sent, never the HOPE user', () => {
  it('states the client-sent consultant as the preparer', async () => {
    const block = await today(snapshot({ identity: { consultantName: 'Dr. Aneesh Sugunan', clinicianName: 'Sophia Lee' } }));
    expect(block).toContain('Prepared by: Dr. Aneesh Sugunan');
    expect(block).toContain('Under Prepared By & Signatories write');
    expect(block).not.toContain('Sophia Lee');
  });

  it('never states the HOPE user display name as the preparer', async () => {
    const block = await today(snapshot({ identity: { clinicianName: 'Sophia Lee' } }));
    expect(block).not.toContain('Prepared by:');
    expect(block).not.toContain('Sophia Lee');
  });
});

describe('Interval — a same-day previous visit in another consultation', () => {
  const prequel = {
    key: 'same_day_prequel',
    label: 'Earlier visit(s) today',
    text: 'Visit at 16:01 IST: chest pain on exertion; ECG and troponin ordered.',
  };

  it('states the interval from the same-day previous visit, dated, and keeps the follow-up out of it', async () => {
    const block = await today(snapshot({ background: [prequel] }));
    expect(block).toContain('Interval since last visit: same day');
    expect(block).toContain('Under Interval Since Last Visit write "Same day (previous visit earlier on 2026-10-22)"');
    expect(block).toContain('never as this interval');
  });

  it('says the earlier visit today is not an earlier clinic record', async () => {
    const block = await today(snapshot({ background: [prequel] }));
    expect(block).toMatch(/earlier visit today .*not an earlier (?:clinic )?record/i);
  });

  it('no prequel and one encounter: no interval line', async () => {
    expect(await today(snapshot())).not.toContain('Interval since last visit');
  });
});

/**
 * BUG-413 — revisit B (01a19025…, `consultation_note_revisit`) cited visit A's facts with B's own
 * segment labels: A's "fever and weight loss" came out `[S4 E1]`, which in B is "Is that serious?".
 * Both consultations number their only encounter `E1`, and A's signed note reached B's input with its
 * labels intact. Owner decision OD-1 (2026-10-31): carried-over facts are uncited, so the earlier-visit
 * history the composer hands the model carries no citation label, and every label left in the input
 * names a line of THIS consultation's transcript.
 */
import { describe, expect, it } from 'vitest';
import { CITATION_LABEL_PATTERN, citationLabelsOf } from '@arcaai/types';

import { composeFromSnapshot, type NoteCompositionSettings, type NoteSourceSnapshot } from '../note-input-composer.service';
import { HISTORY_LABEL_PREFIX } from '../prompt-hygiene';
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

const REVISIT_HEADINGS = [
  { key: 'last_visit_complaints', title: 'Last Visit Complaints' },
  { key: 'new_complaints', title: 'New Complaints' },
  { key: 'investigations', title: 'Investigations (Previous vs Current)' },
  { key: 'plan', title: 'Plan' },
];

/** Visit A's signed note: its labels name A's own segments. */
const VISIT_A_NOTE = [
  'Presenting Complaint:',
  '- Feeling very tired for three weeks, with bleeding gums [S2 E1].',
  '- Mild fever at night and weight loss of about three kilos [S4 E1].',
  '- Night sweats on most nights [S4, S6].',
  '- Iron tablets stopped last month [E1-F3 medication].',
  'Plan:',
  '- CBC and peripheral smear ordered at this visit [S5 E1 Doctor 02:10].',
].join('\n');

/** Visit B's own transcript — the only thing a `[S# E1]` label in B's input may name. */
const VISIT_B_SEGMENTS = [
  {
    id: 'b-2',
    versionNumber: 1,
    segmentSeq: 2,
    speaker: 'Patient',
    t0Ms: 8000,
    text: 'Yes doctor, here they are. The lab said my platelets are low.',
  },
  { id: 'b-4', versionNumber: 1, segmentSeq: 4, speaker: 'Patient', t0Ms: 15000, text: 'Is that serious?' },
  { id: 'b-5', versionNumber: 1, segmentSeq: 5, speaker: 'Doctor', t0Ms: 19000, text: 'We need a bone marrow biopsy to find out why.' },
];

function revisitSnapshot(background: NoteSourceSnapshot['background']): NoteSourceSnapshot {
  return {
    consultationId: 'visit-b',
    tenantId: 't1',
    model: { slug: 'gemma', wireModelId: 'gemma', provider: 'lm-studio', contextWindow: 32768 },
    headings: REVISIT_HEADINGS,
    encounters: [{ seq: 1, visitType: 'revisit', segments: VISIT_B_SEGMENTS, ledger: null }],
    legacyTranscripts: [],
    preSummary: null,
    background,
    results: [],
    attachmentTranscripts: [],
    draft: null,
  };
}

const compose = (snap: NoteSourceSnapshot) =>
  composeFromSnapshot(snap, { mode: 'final', system: 'SYSTEM', settings: SETTINGS, counter: exact, planId: 'plan-413' });

describe('BUG-413 — earlier-visit history is uncited in the composed input', () => {
  it.each([
    ['prior_visit_summary', 'Prior visit summary (reference only)'],
    ['same_day_prequel', 'Earlier visit(s) today'],
  ])('the %s block is headed as an earlier visit and carries no citation label', async (key, label) => {
    const plan = await compose(revisitSnapshot([{ key, label, text: VISIT_A_NOTE }]));
    const block = plan.blocks.find((entry) => entry.key === key);

    expect(block).toBeDefined();
    expect(block!.label).toBe(`${HISTORY_LABEL_PREFIX}${label}`);
    expect(block!.content).toContain('Mild fever at night and weight loss of about three kilos.');
    expect(citationLabelsOf(block!.content)).toEqual([]);
    expect(block!.content).toContain('- Night sweats on most nights.');
    expect(block!.content).toContain('- Iron tablets stopped last month.');
  });

  it('two-visit regression: every segment label in B’s input names a line of B’s own transcript', async () => {
    const plan = await compose(revisitSnapshot([{ key: 'prior_visit_summary', label: 'Prior visit summary (reference only)', text: VISIT_A_NOTE }]));
    const byLabel = new Map(VISIT_B_SEGMENTS.map((segment) => [`S${segment.segmentSeq} E1`, segment.text]));
    const labelled = new RegExp(`^${CITATION_LABEL_PATTERN}`);

    const segmentLines = plan.blocks
      .flatMap((block) => block.content.split('\n'))
      .filter((line) => citationLabelsOf(line).some((inner) => /^S\d+ E1\b/.test(inner)));

    expect(segmentLines.length).toBeGreaterThan(0);
    for (const line of segmentLines) {
      // A label that names a segment is the line's own label, and the line is B's utterance.
      expect(line).toMatch(labelled);
      const inner = citationLabelsOf(line)[0]!;
      const key = /^S\d+ E1/.exec(inner)![0];
      expect(byLabel.has(key)).toBe(true);
      expect(line).toContain(byLabel.get(key)!);
    }
    // A's facts never sit on a labelled line.
    for (const fact of ['weight loss', 'bleeding gums', 'peripheral smear', 'Night sweats', 'Iron tablets']) {
      expect(
        plan.blocks.flatMap((block) => block.content.split('\n')).filter((line) => line.includes(fact) && citationLabelsOf(line).length),
      ).toEqual([]);
    }
  });
});

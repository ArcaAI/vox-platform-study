/**
 * The finalizer payload carries each fact ONCE, says which facts are history and which are today's,
 * and puts today's authoritative facts last — next to the directive, where a small model attends.
 *
 * Live failure (cluster, ArcaAI, consultation 01a133e1…, encounter 1; fixture de-identified): the
 * user message carried the clinic's 2025-06-20 vitals twice (`[R1]` and the pre-summary's "Recent
 * vital signs"), the 2025 allopurinol allergy three times, the 2025 medication list four times and a
 * whole pulmonology record twice — 12 KB of undated-looking history ahead of the transcript — while
 * today's spoken BP 152/94, pulse 88 and penicillin allergy appeared once each, inside transcript
 * lines, and the encounter's fact ledger was never shown at all. The note (Gemma ~2B) wrote the
 * 2025 vitals and the allopurinol allergy.
 */
import { describe, expect, it } from 'vitest';

import type { FactLedgerV1, LedgerFact } from '../../fact-ledger/fact-ledger.schema';
import { REPEATED_HISTORY_MARKER } from '../prompt-hygiene';
import { noteSections } from '../draft-split';
import { composeFromSnapshot, renderNotePlanUserPrefix, type NoteCompositionSettings, type NoteSourceSnapshot } from '../note-input-composer.service';
import { notePlanV1Schema, type NotePlanV1 } from '../note-plan.types';
import { estimateCounts, type TokenCountResult } from '../text-token-count.client';
import FIXTURE from './fixtures/arcaai-encounter1-payload.task1066.json';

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

/**
 * Sum of the block tokens the same fixture cost before this change (estimate tokenizer:
 * UTF-8 bytes / 2, each block wrapped as sent). The restructure must not grow the payload.
 */
const BASELINE_BLOCK_TOKENS = 8657;

const SEG = (seq: number) => `seg-${seq}`;

function fact(n: number, kind: LedgerFact['kind'], statement: string, segs: number[], extra: Partial<LedgerFact> = {}): LedgerFact {
  return {
    factId: `E1-F${n}`,
    key: `${kind}:${n}`,
    kind,
    statement,
    critical: kind !== 'vital' && kind !== 'complaint',
    numbers: [],
    aliases: [],
    citations: segs.map(SEG),
    ...extra,
  };
}

const FACTS: LedgerFact[] = [
  fact(1, 'complaint', 'Chest tightness for about two weeks on exertion.', [2]),
  fact(2, 'allergy', 'Allergic to penicillin: bad rash and swelling of the lips.', [7]),
  fact(3, 'medication', 'Metformin 500 mg twice daily.', [9], { numbers: [{ value: '500', unit: 'mg' }] }),
  fact(4, 'medication', 'Amlodipine 5 mg once daily.', [10], { numbers: [{ value: '5', unit: 'mg' }], supersededBy: 'E1-F7' }),
  fact(5, 'vital', 'BP 152/94, pulse 88.', [17], { numbers: [{ value: '152/94' }, { value: '88' }] }),
  fact(6, 'order', 'ECG, troponin, lipid profile and HbA1c ordered.', [18, 19]),
  fact(7, 'dose_change', 'Amlodipine increased to 10 mg once daily.', [20], { numbers: [{ value: '10', unit: 'mg' }], supersedes: ['E1-F4'] }),
  fact(8, 'medication', 'Aspirin 75 mg once daily started.', [21], { numbers: [{ value: '75', unit: 'mg' }] }),
  fact(9, 'follow_up', 'Return with the results; emergency department if the pain lasts more than 15 minutes.', [24]),
];

function ledger(facts: LedgerFact[]): FactLedgerV1 {
  return {
    schema: 'hope.fact_ledger.v1',
    consultationId: 'c1',
    encounterSeq: 1,
    inputDigest: 'sha256:x',
    sources: [],
    attachmentSources: [],
    agent: { slug: 'fact-ledger-extraction', version: 1 },
    model: null,
    createdAt: '2026-10-13T06:13:50.000Z',
    facts,
    stats: { segmentCount: 30, attachmentCount: 0, factCount: facts.length, criticalCount: 0, droppedUncited: 0, droppedInvalid: 0, callCount: 1 },
  };
}

function snapshot(withLedger = true): NoteSourceSnapshot {
  return {
    consultationId: 'c1',
    tenantId: 't1',
    model: { slug: 'gemma', wireModelId: 'gemma', provider: 'lm-studio', contextWindow: 32768 },
    headings: FIXTURE.headings.map((title, index) => ({ key: `h${index + 1}`, title })),
    encounters: [
      {
        seq: 1,
        visitType: 'new-visit',
        segments: FIXTURE.segments.map((s) => ({
          id: SEG(s.seq),
          versionNumber: 1,
          segmentSeq: s.seq,
          speaker: s.speaker,
          t0Ms: s.t0Ms,
          text: s.text,
        })),
        ledger: withLedger ? { itemId: 'ledger-1', versionNumber: 1, ledger: ledger(FACTS) } : null,
      },
    ],
    legacyTranscripts: [],
    preSummary: { itemId: 'pre-1', versionNumber: 1, text: FIXTURE.preSummary },
    background: [{ key: 'previous_visits', label: 'Previous visits stated by the clinic', text: FIXTURE.previousVisits }],
    results: [{ itemId: 'vitals-item', versionNumber: 1, text: FIXTURE.clinicVitals, clinicVitals: true }],
    attachmentTranscripts: [],
    draft: null,
  };
}

const compose = (snap: NoteSourceSnapshot): Promise<NotePlanV1> =>
  composeFromSnapshot(snap, { mode: 'final', system: 'SYSTEM', settings: SETTINGS, counter: exact, planId: 'plan-1' });

const norm = (line: string) =>
  line
    .toLowerCase()
    .replace(/^\s*[-*•]\s*/, '')
    .replace(/\s+/g, ' ')
    .trim();
const occurrences = (text: string, needle: string) => text.split(needle).length - 1;

describe('finalizer payload — one occurrence per fact, history labelled, today last', () => {
  it('no content line of 60+ characters appears twice anywhere in the user prefix', async () => {
    const prefix = renderNotePlanUserPrefix(await compose(snapshot()));
    const seen = new Map<string, number>();
    for (const line of prefix.split('\n')) {
      const key = norm(line);
      if (key.length >= 60 && line !== REPEATED_HISTORY_MARKER) seen.set(key, (seen.get(key) ?? 0) + 1);
    }
    expect([...seen].filter(([, count]) => count > 1).map(([line]) => line)).toEqual([]);
  });

  it('the clinic vitals set appears once — as the dated [R1] — not again in the pre-summary', async () => {
    const prefix = renderNotePlanUserPrefix(await compose(snapshot()));
    expect(occurrences(prefix, '110/60')).toBe(1);
    expect(prefix).toMatch(/\[R1\] Measured vitals: BP 110\/60 mmHg[^\n]*recorded 2025-06-20/);
  });

  it('the old allergy and the old medication list each appear once in the history', async () => {
    const prefix = renderNotePlanUserPrefix(await compose(snapshot()));
    expect(occurrences(prefix, 'ALLERGIC TO ALLOPURINOL?')).toBe(1);
    expect(occurrences(prefix, 'NO H/O DRUG/ FOOD ALLERGY')).toBe(1);
    expect(occurrences(prefix.toLowerCase(), 't. clopilet a 75mg 0-1-0\n')).toBeLessThanOrEqual(2);
    expect(occurrences(prefix, 'T. OLSERTAIN H 20 0-0-1 (OLMERSATAN + HYDROCHLOROTHIAZIDE)')).toBeLessThanOrEqual(2);
  });

  it('a short repeat that means something else under its own heading is kept (a lab value, a drug under "To Continue")', async () => {
    const prefix = renderNotePlanUserPrefix(await compose(snapshot()));
    // HCV repeats HBsAg's value + reference lines word for word, but it is HCV's own result.
    expect(prefix).toContain('Hepatitis C Virus (HCV) Antibody,Serum CLIA\nNon-Reactive\nNon-Reactive :- 0.00-0.89');
    // Which drugs continue is the record's own statement, not a repeat of the list.
    expect(prefix).toContain(
      'To Continue\n\nT. NEBICARD 5MG 1-0-1\n\nT. PRAZOPRESS XL 5MG 1-0-1\n\nT. OLSERTAIN H 20 0-0-1 (OLMERSATAN + HYDROCHLOROTHIAZIDE)\n\nT. ROSUVASTATIN 20MG 0-0-1\n\nT. MOXILONG 0.3MG 0-0-1',
    );
  });

  it('every history block is labelled as history; today’s block is the LAST block, after the transcript', async () => {
    const plan = await compose(snapshot());
    expect(plan.blocks.map((block) => block.key)).toEqual(['pre_summary', 'previous_visits', 'results', 'encounter_1', 'today']);
    for (const key of ['pre_summary', 'previous_visits']) {
      expect(plan.blocks.find((block) => block.key === key)!.label).toMatch(/^History \(not this consultation\) — /);
    }
    const today = plan.blocks.at(-1)!;
    expect(today.label).toMatch(/^Today — /);
    // Still a valid plan on the wire.
    expect(notePlanV1Schema.safeParse(plan).success).toBe(true);
  });

  it('today’s block carries the ledger’s allergy and current medications, and the spoken vitals, each cited', async () => {
    const plan = await compose(snapshot());
    const today = plan.blocks.find((block) => block.key === 'today')!;
    const lines = today.content.split('\n');

    expect(lines).toContain('E1-F2 allergy: Allergic to penicillin: bad rash and swelling of the lips. [S7]');
    expect(lines).toContain('E1-F3 medication: Metformin 500 mg twice daily. [S9]');
    expect(lines).toContain('E1-F7 dose_change: Amlodipine increased to 10 mg once daily. [S20]');
    expect(lines).toContain('E1-F8 medication: Aspirin 75 mg once daily started. [S21]');
    expect(today.content).toContain('BP 152/94 mmHg [S17 E1]');
    expect(today.content).toContain('HR 88 bpm [S17 E1]');
    // A superseded fact is not today's. BUG-068: behind a pre-summary, today's complaint is stated too.
    expect(today.content).not.toContain('Amlodipine 5 mg');
    expect(lines).toContain('E1-F1 complaint: Chest tightness for about two weeks on exertion. [S2]');
    expect(today.content).not.toContain('ECG, troponin');
    // The ledger's own vital fact restates the spoken readings: not repeated.
    expect(today.content).not.toContain('E1-F5');
    expect(today.items).toEqual([{ itemId: 'ledger-1', itemVersion: 1 }]);
  });

  it('the spoken readings are stated once in the payload outside the transcript: in today’s block, not in [R1]', async () => {
    const plan = await compose(snapshot());
    const prefix = renderNotePlanUserPrefix(plan);
    const results = plan.blocks.find((block) => block.key === 'results')!.content;
    expect(results).not.toContain('152/94');
    expect(results).toMatch(/supersede/i);
    // The transcript line itself, and today's block.
    expect(occurrences(prefix, '152/94')).toBe(2);
  });

  it('without a ledger, today’s block still carries the spoken vitals', async () => {
    const plan = await compose(snapshot(false));
    const today = plan.blocks.find((block) => block.key === 'today')!;
    expect(today.content).toContain('BP 152/94 mmHg [S17 E1]');
    expect(today.content).not.toMatch(/E1-F\d/);
  });

  it('a word-for-word repeated run of transcript lines is carried once', async () => {
    const plan = await compose(snapshot());
    const transcript = plan.blocks.find((block) => block.key === 'encounter_1')!.content;
    for (const seq of [25, 26, 27, 28, 29]) expect(transcript).not.toContain(`[S${seq} E1 `);
    expect(transcript).toContain('[S1 E1 ');
    expect(transcript).toContain('(S25–S29 E1 repeat S1–S5 word for word — omitted)');
    // The cut-off line that only starts like S6 is not a repeat.
    expect(transcript).toContain('[S30 E1 ');
  });

  it('spends no more tokens than before', async () => {
    const plan = await compose(snapshot());
    const total = plan.blocks.reduce((sum, block) => sum + block.tokens, 0);
    expect(total).toBeLessThan(BASELINE_BLOCK_TOKENS);
  });
});

describe('a stored note\'s "Today\'s Recorded Facts" section is never fed back into the prompt', () => {
  const RECORDED = "## Today's Recorded Facts\n- Allergy: penicillin [S7]\n- BP 152/94 mmHg [S17]";
  const SOAP = [
    { key: 'subjective', title: 'Subjective' },
    { key: 'plan', title: 'Plan' },
  ];

  it('the draft blocks carry the note’s own sections only', async () => {
    const base = snapshot();
    const plan = await compose({
      ...base,
      headings: SOAP,
      draft: {
        itemId: 'draft-1',
        versionNumber: 3,
        latestText: `## Subjective\nChest tightness [S2].\n## Plan\nAspirin 75 mg [S21].\n${RECORDED}`,
        aiText: `## Subjective\nChest tightness [S2].\n## Plan\nAspirin 75 mg daily [S21].\n${RECORDED}`,
      },
    });
    const drafts = plan.blocks.filter((block) => block.key.startsWith('draft_'));
    expect(drafts.map((block) => block.key)).toEqual(['draft_clinician', 'draft_ai']);
    for (const block of drafts) expect(block.content).not.toMatch(/Recorded Facts|152\/94/);
    expect(plan.sources.draft!.clinicianSections).toEqual(['plan']);
    expect(plan.sources.draft!.aiSections).toEqual(['subjective']);
    // The Today block is still the one place those facts are restated.
    expect(plan.blocks.at(-1)!.key).toBe('today');
  });

  it('a note with no template headings never makes the section a heading to write', () => {
    const sections = noteSections(`## Subjective\nChest tightness.\n**Today's Recorded Facts**\n- Allergy: penicillin`, []);
    expect([...sections.keys()]).toEqual(['subjective']);
  });

  it('an earlier visit’s note in the history drops it too', async () => {
    const base = snapshot();
    const plan = await compose({
      ...base,
      background: [
        ...base.background,
        { key: 'prior_visit_summary', label: 'Prior visit summary (reference only)', text: `## Plan\nReview in 4 weeks.\n\n${RECORDED}` },
      ],
    });
    const prior = plan.blocks.find((block) => block.key === 'prior_visit_summary')!;
    expect(prior.label).toBe('History (not this consultation) — Prior visit summary (reference only)');
    expect(prior.content).toBe('## Plan\nReview in 4 weeks.');
  });
});

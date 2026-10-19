import { describe, expect, it } from 'vitest';

import { NOTE_CONTENT_RULE, composeFromSnapshot, type NoteCompositionSettings, type NoteSourceSnapshot } from '../note-input-composer.service';
import { estimateCounts, type TokenCountResult } from '../text-token-count.client';

/**
 * TASK-1079 N2-B — every plan call's directive (the last, un-fenced text of the user message, and
 * code-owned) ends with the note-content rule. e2e r8 regenerated notes put "Good Morning" under
 * Patient Education, kept LaTeX, wrote "Not discussed" under Treatment History and Diagnosis the
 * transcript covered, and dropped a spoken ECG result and the "come back with the ECG/troponin
 * results" instruction. The directive is where the small model reads last; the rule rides there for
 * every call shape — single pass, section groups, latency groups and a section regenerate.
 */

const SETTINGS: NoteCompositionSettings = {
  singlePassRatio: 0.6,
  safetyTokens: 512,
  outputTokensPerSection: 384,
  outputOverheadTokens: 256,
  maxCallOutputTokens: 6144,
  maxSectionGroups: 10,
  repairPasses: 1,
};

const HEADINGS = [
  { key: 'complaints', title: 'Presenting Complaints' },
  { key: 'treatment_history', title: 'Treatment History' },
  { key: 'investigations', title: 'Investigations' },
  { key: 'diagnosis', title: 'Diagnosis' },
  { key: 'plan', title: 'Plan of Care' },
  { key: 'education', title: 'Patient Education' },
];

const exact = async (texts: readonly string[]): Promise<TokenCountResult> => ({ ...estimateCounts(texts), mode: 'exact', id: 'x' });

function snapshot(overrides: Partial<NoteSourceSnapshot> = {}): NoteSourceSnapshot {
  return {
    consultationId: 'c1',
    tenantId: 't1',
    model: { slug: 'lms-gemma', wireModelId: 'gemma-4-e2b-it-qat', provider: 'lm-studio', contextWindow: 32768 },
    headings: HEADINGS,
    encounters: [
      {
        seq: 1,
        visitType: 'new-visit',
        segments: [
          { id: 'seg-1', versionNumber: 1, segmentSeq: 1, speaker: 'patient', t0Ms: 1000, text: 'Chest tightness for two days.' },
          {
            id: 'seg-2',
            versionNumber: 1,
            segmentSeq: 2,
            speaker: 'doctor',
            t0Ms: 9000,
            text: 'Your ECG is normal. Come back with the troponin result.',
          },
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
    ...overrides,
  };
}

const NOTE = HEADINGS.map((h) => `## ${h.title}\nText of ${h.title}.`).join('\n');

describe('NOTE_CONTENT_RULE', () => {
  it('names each e2e r8 failure: greetings, markup, meta remarks, dropped results and return instructions, a wrong "Not discussed"', () => {
    expect(NOTE_CONTENT_RULE).toMatch(/greeting/);
    expect(NOTE_CONTENT_RULE).toMatch(/LaTeX/);
    expect(NOTE_CONTENT_RULE).toMatch(/remark about the sources/);
    expect(NOTE_CONTENT_RULE).toMatch(/investigation result/);
    expect(NOTE_CONTENT_RULE).toMatch(/come back with the results/);
    // TASK-1079 decision 4 — tightened: a tangential mention no longer licenses filling the heading.
    expect(NOTE_CONTENT_RULE).toContain('write "Not discussed" only when no source states a fact for this heading');
    expect(NOTE_CONTENT_RULE).not.toMatch(/speaks to/);
  });

  it('ends the directive of a single-pass note', async () => {
    const plan = await composeFromSnapshot(snapshot(), { mode: 'final', system: 'S', settings: SETTINGS, counter: exact, planId: 'p1' });
    expect(plan.calls).toHaveLength(1);
    expect(plan.calls[0].directive.startsWith('Write all sections: ')).toBe(true);
    expect(plan.calls[0].directive.endsWith(` ${NOTE_CONTENT_RULE}`)).toBe(true);
  });

  it('ends the directive of every latency group', async () => {
    const twelve = [...HEADINGS, ...HEADINGS.map((h) => ({ key: `${h.key}_2`, title: `${h.title} (cont.)` }))];
    const plan = await composeFromSnapshot(snapshot({ headings: twelve }), {
      mode: 'final',
      system: 'S',
      settings: { ...SETTINGS, parallel: { enabled: true, maxGroups: 3, kvBudgetTokens: 32768 } },
      counter: exact,
      planId: 'p2',
    });
    expect(plan.calls.length).toBeGreaterThan(1);
    for (const call of plan.calls) expect(call.directive.endsWith(` ${NOTE_CONTENT_RULE}`)).toBe(true);
  });

  it('ends the directive of a section regenerate', async () => {
    const draft = { itemId: 'd1', versionNumber: 2, latestText: NOTE, aiText: NOTE };
    const plan = await composeFromSnapshot(snapshot({ draft }), {
      mode: 'section_regen',
      sectionKeys: ['plan'],
      system: 'S',
      settings: SETTINGS,
      counter: exact,
      planId: 'p3',
    });
    expect(plan.calls[0].directive).toBe(`Rewrite only this section: Plan of Care. ${NOTE_CONTENT_RULE}`);
  });
});

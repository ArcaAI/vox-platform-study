/**
 * TASK-1094 round 3 (lane R3-B), from the round-2 local e2e: the clinician edited Presenting
 * Complaints ("CLINICIAN EDIT: denies pain radiating …"), saved the draft (RAW_SUMMARY v2), then
 * pressed Regenerate. v3 dropped the edit: the plan carried the `draft_clinician` block with
 * `clinicianSections: ['presenting_complaints']` but `preserve: null`, so the model rewrote the
 * section. Owner intent: a regenerate BUILDS ON the clinician's edits — a section the clinician
 * edited is kept word for word (citations included) unless the request explicitly targets it
 * (a section regenerate naming it).
 */
import { describe, expect, it } from 'vitest';

import { composeFromSnapshot, preservedSectionsOf, type NoteCompositionSettings, type NoteSourceSnapshot } from '../note-input-composer.service';
import { notePlanV1Schema, type NotePlanV1 } from '../note-plan.types';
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
  { key: 'presenting_complaints', title: 'Presenting Complaints' },
  { key: 'examination', title: 'Examination' },
  { key: 'plan', title: 'Plan' },
];

const EDITED = 'Chest pain on exertion with sweating [S3 E1]. CLINICIAN EDIT: denies pain radiating to the arm.';
const DRAFT = {
  itemId: 'draft-1',
  versionNumber: 2,
  latestText: `## Presenting Complaints\n${EDITED}\n## Examination\nBP 150/90 [S5 E1].\n## Plan\nECG today [S7 E1].`,
  aiText: '## Presenting Complaints\nChest pain on exertion with sweating [S3 E1].\n## Examination\nBP 150/90 [S5 E1].\n## Plan\nECG today [S7 E1].',
};

function snapshot(overrides: Partial<NoteSourceSnapshot> = {}): NoteSourceSnapshot {
  return {
    consultationId: 'c1',
    tenantId: 't1',
    model: { slug: 'gemma', wireModelId: 'gemma', provider: 'lm-studio', contextWindow: 32768 },
    headings: HEADINGS,
    encounters: [
      {
        seq: 1,
        visitType: 'new',
        startedAt: '2026-10-22T09:00:00.000Z',
        segments: [
          { id: 'seg-3', versionNumber: 1, segmentSeq: 3, speaker: 'patient', t0Ms: 1000, text: 'I get chest pain when I walk, and I sweat.' },
          { id: 'seg-5', versionNumber: 1, segmentSeq: 5, speaker: 'doctor', t0Ms: 2000, text: 'Your blood pressure is 150 over 90.' },
          { id: 'seg-7', versionNumber: 1, segmentSeq: 7, speaker: 'doctor', t0Ms: 3000, text: 'We will do an ECG today.' },
        ],
        ledger: null,
      },
    ],
    legacyTranscripts: [],
    preSummary: null,
    background: [],
    results: [],
    attachmentTranscripts: [],
    draft: DRAFT,
    consultationDay: '2026-10-22',
    ...overrides,
  };
}

const compose = (snap: NoteSourceSnapshot, extra: Partial<Parameters<typeof composeFromSnapshot>[1]> = {}): Promise<NotePlanV1> =>
  composeFromSnapshot(snap, { mode: 'final', system: 'SYSTEM', settings: SETTINGS, counter: exact, planId: 'plan-1', ...extra });

const written = (plan: NotePlanV1) => plan.calls.flatMap((call) => call.sectionKeys);

describe('Regenerate builds on the clinician’s edits (TASK-1094 R3-B)', () => {
  it('a full regenerate preserves every clinician-edited section and writes only the rest', async () => {
    const plan = await compose(snapshot());

    expect(plan.sources.draft!.clinicianSections).toEqual(['presenting_complaints']);
    expect(plan.preserve).toEqual({ contextItemId: 'draft-1', versionNumber: 2, sectionKeys: ['presenting_complaints'] });
    expect(written(plan)).toEqual(['examination', 'plan']);
    expect(notePlanV1Schema.safeParse(plan).success).toBe(true);
  });

  it('carries the edited section word for word, citations included', async () => {
    const snap = snapshot();
    const plan = await compose(snap);
    expect(preservedSectionsOf(snap, plan)).toEqual([{ key: 'presenting_complaints', content: EDITED }]);
  });

  it('a section regenerate that names the edited section rewrites it (an explicit target wins)', async () => {
    const plan = await compose(snapshot(), { mode: 'section_regen', sectionKeys: ['presenting_complaints'] });
    expect(written(plan)).toEqual(['presenting_complaints']);
    expect(plan.preserve!.sectionKeys).toEqual(['examination', 'plan']);
  });

  it('a section regenerate of another section still preserves the edited one', async () => {
    const plan = await compose(snapshot(), { mode: 'section_regen', sectionKeys: ['plan'] });
    expect(plan.preserve!.sectionKeys).toEqual(['presenting_complaints', 'examination']);
  });

  it('a section the clinician deleted is written again, not preserved empty', async () => {
    const draft = { ...DRAFT, latestText: '## Examination\nBP 150/90 [S5 E1].\n## Plan\nECG today [S7 E1].' };
    const plan = await compose(snapshot({ draft }));
    expect(plan.preserve).toBeNull();
    expect(written(plan)).toEqual(['presenting_complaints', 'examination', 'plan']);
  });

  it('with no AI draft untouched, nothing is left to write: the whole note is regenerated as before', async () => {
    const plan = await compose(snapshot({ draft: { ...DRAFT, aiText: null } }));
    expect(plan.sources.draft!.clinicianSections).toEqual(['presenting_complaints', 'examination', 'plan']);
    expect(plan.preserve).toBeNull();
    expect(written(plan)).toEqual(['presenting_complaints', 'examination', 'plan']);
  });

  it('a first note (no draft) preserves nothing', async () => {
    const plan = await compose(snapshot({ draft: null }));
    expect(plan.preserve).toBeNull();
    expect(written(plan)).toEqual(['presenting_complaints', 'examination', 'plan']);
  });
});

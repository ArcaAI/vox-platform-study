/**
 * TASK-1079 round 9 lane K — note inputs across the encounters of one consultation.
 *
 * e2e r9 (consultation 01a1526e…, encounter 1 new visit, encounter 2 revisit one minute later):
 *
 * D5 — the revisit `open` sent vitals 142/90 (a STRUCTURED `vitals` item, encounter 2). The plan
 *   marked that clinic line "clinic record, not this visit's reading" because encounter 1's spoken
 *   BP 150/95 superseded it — an OLDER reading superseding a newer one — and the Today block named
 *   only encounter 1's reading. The note wrote "Not discussed" under Clinical Examination Updates.
 *   Vitals stored at a later encounter's open are that encounter's measured readings: only a reading
 *   spoken in that encounter (or later) supersedes them, and the Today block names them.
 *
 * D4 — the plan DID carry both history blocks (pre-summary + the clinic's previous visits) on the
 *   revisit; the BREN follow-up template has no past-history heading, and the directive said only
 *   "write it as history" — so the note carried no earlier record at all. A template without a
 *   past-history heading is told which heading holds the earlier records.
 */
import { describe, expect, it, vi } from 'vitest';

import { ContextItemType } from '@arcaai/domains';
import { NoteInputComposerService, composeFromSnapshot, type NoteCompositionSettings, type NoteSourceSnapshot } from '../note-input-composer.service';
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

/** The BREN follow-up template of the live run. */
const FOLLOW_UP = [
  { key: 'patient_identifiers', title: 'Patient Identifiers' },
  { key: 'interval', title: 'Interval Since Last Visit' },
  { key: 'review_previous_plan', title: 'Review of Previous Plan & Adherence' },
  { key: 'complaints', title: 'Presenting Complaints & Updates' },
  { key: 'exam', title: 'Clinical Examination Updates' },
  { key: 'investigations', title: 'Investigations Compared' },
  { key: 'treatment_history', title: 'Treatment History & Response' },
  { key: 'plan', title: 'Plan of Care – Current' },
];
/** The BREN new-visit template's history headings. */
const NEW_VISIT = [
  { key: 'complaints', title: 'Presenting Complaints' },
  { key: 'history_of_illness', title: 'History of Illness' },
  { key: 'past_history', title: 'Past Medical & Surgical History' },
  { key: 'exam', title: 'Physical Examination' },
];

const ENCOUNTER_1 = [
  { seq: 2, text: 'I have had chest tightness for two days, mostly when climbing stairs.' },
  { seq: 8, text: 'Your blood pressure today is 150/95, which is high.' },
  { seq: 10, text: 'Sending for an ECG and a troponin blood test now.' },
];
const ENCOUNTER_2 = [
  { seq: 13, text: 'Your ECG was normal and troponin was 12, which is normal.' },
  { seq: 16, text: 'Increasing Metformin to one thousand milligrams twice daily.' },
  { seq: 20, text: 'Review in four weeks.' },
];

const VISIT_VITALS = 'Measured vitals: BP 142/90 mmHg · HR 78 bpm';

const PREVIOUS_VISITS =
  '2025-11-14 · CARDIOLOGY · Dr. SARAH CONNOR · PATIENT CASE SHEET\nKnown hypertension, currently on amlodipine 5 mg once daily. BP 138/88.';

function snapshot(options: {
  encounter2?: Array<{ seq: number; text: string }>;
  vitalsEncounterSeq?: number | null;
  headings?: NoteSourceSnapshot['headings'];
  background?: NoteSourceSnapshot['background'];
  single?: boolean;
}): NoteSourceSnapshot {
  const segs = (list: Array<{ seq: number; text: string }>) =>
    list.map((s) => ({ id: `seg-${s.seq}`, versionNumber: 1, segmentSeq: s.seq, speaker: 'Unknown', t0Ms: s.seq * 1000, text: s.text }));
  const encounters: NoteSourceSnapshot['encounters'] = [
    { seq: 1, visitType: 'new-visit', segments: segs(ENCOUNTER_1), ledger: null, startedAt: '2026-10-19T04:32:00.000Z' },
  ];
  if (!options.single)
    encounters.push({
      seq: 2,
      visitType: 'revisit',
      segments: segs(options.encounter2 ?? ENCOUNTER_2),
      ledger: null,
      startedAt: '2026-10-19T04:34:00.000Z',
    });
  return {
    consultationId: 'c1',
    tenantId: 't1',
    model: { slug: 'gemma', wireModelId: 'gemma', provider: 'lm-studio', contextWindow: 32768 },
    headings: options.headings ?? FOLLOW_UP,
    encounters,
    legacyTranscripts: [],
    preSummary: null,
    background: options.background ?? [],
    results: [
      {
        itemId: 'vitals-item',
        versionNumber: 1,
        text: VISIT_VITALS,
        clinicVitals: true,
        ...(options.vitalsEncounterSeq !== undefined ? { encounterSeq: options.vitalsEncounterSeq } : {}),
      },
    ],
    attachmentTranscripts: [],
    draft: null,
    consultationDay: '2026-10-19',
  };
}

async function compose(snap: NoteSourceSnapshot) {
  const plan = await composeFromSnapshot(snap, { mode: 'final', system: 'SYSTEM', settings: SETTINGS, counter: exact, planId: 'plan-1' });
  return {
    plan,
    line: (plan.blocks.find((block) => block.role === 'results')?.content ?? '').split('\n').find((l) => l.startsWith('[R1]')) ?? '',
    today: plan.blocks.find((block) => block.key === 'today')?.content ?? '',
  };
}

describe('D5 — vitals sent at a later encounter’s open are that encounter’s measured readings', () => {
  it('encounter 1’s older spoken BP never supersedes the encounter-2 vitals; Today names them as the current visit’s', async () => {
    const { line, today } = await compose(snapshot({ vitalsEncounterSeq: 2 }));

    expect(line).toBe(`[R1] ${VISIT_VITALS}`);
    expect(today).toContain(
      'Vitals measured for the current visit (Encounter 2, 2026-10-19 04:34 UTC), sent by the clinic at its start: BP 142/90 mmHg · HR 78 bpm [R1]',
    );
    // TASK-1079 r10 (#3) — named by the template's own examination heading.
    expect(today).toMatch(/BP 142\/90 mmHg · HR 78 bpm \[R1\][^\n]*under Clinical Examination Updates as today's/);
    // Encounter 1's reading stays that encounter's.
    expect(today).toContain(
      "Vitals stated in Encounter 1 (2026-10-19 04:32 UTC), earlier in this consultation — not the current visit's: BP 150/95 mmHg [S8 E1]",
    );
  });

  it('a reading spoken in the same encounter still supersedes the vital it states', async () => {
    const { line, today } = await compose(
      snapshot({ vitalsEncounterSeq: 2, encounter2: [...ENCOUNTER_2, { seq: 21, text: 'Your BP now is 138/84.' }] }),
    );

    expect(line).toMatch(
      /measured at this visit's start: the BP stated in this consultation \(Today block\) supersede it\. Its HR stay this visit's measured readings\./,
    );
    // TASK-1079 r14 — the row keeps the vital the encounter does not contradict (the pulse).
    expect(today).toContain(
      'Vitals measured for the current visit (Encounter 2, 2026-10-19 04:34 UTC), sent by the clinic at its start: HR 78 bpm [R1]',
    );
    expect(today).not.toContain('sent by the clinic at its start: BP 142/90');
    expect(today).toContain('BP 138/84 mmHg [S21 E2]');
  });

  it('vitals of encounter 1 (unchanged at the revisit open) keep the earlier behaviour', async () => {
    const { line, today } = await compose(snapshot({ vitalsEncounterSeq: 1 }));

    expect(line).toMatch(/supersede it/);
    expect(today).not.toContain('Vitals measured for the current visit');
  });

  it('an unknown encounter keeps the earlier behaviour', async () => {
    const { line, today } = await compose(snapshot({}));

    expect(line).toMatch(/supersede it/);
    expect(today).not.toContain('Vitals measured for the current visit');
  });

  // TASK-1119 AC-1 — this pinned the first-encounter rule TASK-1118 F-17(c) found wrong: an undated set a
  // single encounter's open sent is this visit's, not the clinic's earlier record.
  it('a single encounter’s open set is this visit’s too', async () => {
    const { line, today } = await compose(snapshot({ vitalsEncounterSeq: 1, single: true }));

    expect(line).toMatch(/this visit's measured readings/);
    expect(today).toContain('Vitals measured for the current visit');
  });

  it('a dated set older than the consultation day is never this visit’s, whatever encounter stored it', async () => {
    const snap = snapshot({ vitalsEncounterSeq: 2 });
    snap.results[0] = { ...snap.results[0]!, text: `${VISIT_VITALS} · recorded 2025-06-20` };
    const { today } = await compose(snap);

    expect(today).not.toContain('Vitals measured for the current visit');
  });
});

describe('D5 — the composer reads the encounter the vitals item was stored on', () => {
  const at = (minute: number) => new Date(Date.UTC(2026, 9, 19, 4, minute));
  const segment = (id: string, encounterSeq: number, segmentSeq: number, content: string) => ({
    id,
    type: ContextItemType.TRANSCRIPT_SEGMENT,
    content,
    currentVersionNumber: 1,
    encounterSeq,
    segmentSeq,
    speaker: 'doctor',
    t0Ms: segmentSeq * 1000,
    createdAt: at(segmentSeq),
  });
  const segments = [segment('s8', 1, 8, 'Your blood pressure today is 150/95.'), segment('s13', 2, 13, 'Your ECG was normal and troponin was 12.')];

  function service(vitalsItem: { id: string; encounterSeq?: number | null } | null) {
    const contextItemRepository = {
      findSegments: vi.fn(async () => segments),
      findTranscripts: vi.fn(async () => []),
      findEncounterArtifact: vi.fn(async () => null),
      findAttachments: vi.fn(async () => []),
      findPreSummaries: vi.fn(async () => []),
      findByType: vi.fn(async () => []),
      findByConsultation: vi.fn(async () => segments),
      findLatestByKindKey: vi.fn(async (_cid: string, kindKey: string) => (kindKey === 'vitals' ? vitalsItem : null)),
      decryptContentFromEntity: vi.fn(),
    };
    const aiModelRepository = {
      findBySlug: vi.fn(async (_t: string, slug: string) => ({
        slug,
        wireModelId: 'gemma',
        provider: 'lm-studio',
        metaData: { contextLength: 32768 },
      })),
      findPlatformDefaultsFor: vi.fn(async () => []),
      findByTaskTypeSharedRead: vi.fn(async () => []),
    };
    const documentTemplates = {
      resolveForGeneration: vi.fn(async () => ({ compiled: { checklist: FOLLOW_UP.map((s) => ({ ...s, form: 'PROSE', required: false })) } })),
    };
    const encounterRepository = {
      findByConsultation: vi.fn(async () => [
        { seq: 1, visitType: 'new-visit', startedAt: at(32) },
        { seq: 2, visitType: 'revisit', startedAt: at(34) },
      ]),
    };
    return new NoteInputComposerService(
      contextItemRepository as never,
      aiModelRepository as never,
      { count: vi.fn(async (texts: readonly string[]) => exact(texts)) } as never,
      undefined,
      undefined,
      encounterRepository as never,
      undefined,
      documentTemplates as never,
      { getVersionsByChangeReason: vi.fn(async () => []) } as never,
    );
  }

  const composeVia = (svc: NoteInputComposerService) =>
    svc.compose({
      tenantId: 't1',
      consultationId: 'c1',
      mode: 'final',
      model: 'gemma',
      system: 'SYSTEM',
      waitForLedgers: false,
      cache: false,
      extras: { background: [], results: [{ itemId: 'vitals-item', versionNumber: 1, text: VISIT_VITALS }] },
    });

  it('a vitals item stored on encounter 2 is the current visit’s measured set', async () => {
    const { plan } = await composeVia(service({ id: 'vitals-item', encounterSeq: 2 }));
    const today = plan.blocks.find((block) => block.key === 'today')!.content;

    expect(plan.blocks.find((block) => block.role === 'results')!.content).toBe(`[R1] ${VISIT_VITALS}`);
    expect(today).toContain('Vitals measured for the current visit (Encounter 2, 2026-10-19 04:34 UTC)');
  });

  it('a vitals item stored on encounter 1 is not', async () => {
    const { plan } = await composeVia(service({ id: 'vitals-item', encounterSeq: 1 }));

    expect(plan.blocks.find((block) => block.role === 'results')!.content).toMatch(/supersede it/);
    expect(plan.blocks.find((block) => block.key === 'today')!.content).not.toContain('Vitals measured for the current visit');
  });
});

describe('D4 — a template with no past-history heading is told where the earlier records go', () => {
  const HISTORY = [{ key: 'previous_visits', label: 'Previous visits stated by the clinic', text: PREVIOUS_VISITS }];

  it('the follow-up template: the earlier records are written under Treatment History & Response, never left out', async () => {
    const { plan } = await compose(snapshot({ vitalsEncounterSeq: 2, background: HISTORY }));

    expect(plan.blocks.map((block) => block.key)).toContain('previous_visits');
    expect(plan.calls).toHaveLength(1);
    expect(plan.calls[0]!.directive).toContain(
      // TASK-1079 r10 (#2) — what the RECORDS record, each by its own date.
      'The History blocks are this patient\'s earlier records: write what they record that bears on this visit (known conditions, the medications and allergies they record, their investigations and plans) under Treatment History & Response, each as "Earlier record (<that record\'s date>): …"; never leave them out.',
    );
  });

  it('a template with a past-history heading is unchanged', async () => {
    const { plan } = await compose(snapshot({ vitalsEncounterSeq: 2, background: HISTORY, headings: NEW_VISIT }));

    expect(plan.calls[0]!.directive).not.toContain('The History blocks are this patient');
  });

  it('no history in the input: no sentence', async () => {
    const { plan } = await compose(snapshot({ vitalsEncounterSeq: 2 }));

    expect(plan.calls[0]!.directive).not.toContain('The History blocks are this patient');
  });

  it('a section regenerate names it only when it rewrites that heading', async () => {
    const draft = { itemId: 'd1', versionNumber: 1, latestText: FOLLOW_UP.map((h) => `## ${h.title}\nx`).join('\n'), aiText: null };
    const regen = (keys: string[]) =>
      composeFromSnapshot(
        { ...snapshot({ vitalsEncounterSeq: 2, background: HISTORY }), draft },
        { mode: 'section_regen', sectionKeys: keys, system: 'SYSTEM', settings: SETTINGS, counter: exact, planId: 'plan-1' },
      );

    expect((await regen(['treatment_history'])).calls[0]!.directive).toContain('under Treatment History & Response');
    expect((await regen(['plan'])).calls[0]!.directive).not.toContain('The History blocks are this patient');
  });
});

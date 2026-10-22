/**
 * "Today's Recorded Facts" on the live V1i ledgers (consultation 01a135c5…, encounter 2 note).
 *
 * - The block listed "Vitals: HR 88 bpm [S16 E1]" and no blood pressure, though the ledger records
 *   E1-F8 "Blood pressure is 150/94." on that line and the prompt's Today block showed it: the ASR
 *   wrote the line "…today is 150. 52/94 and your pulse is 88", which the transcript parser cannot
 *   read as a blood pressure. A ledger vital whose cited line states no reading of it is read from
 *   the ledger's own statement.
 * - "Patient sometimes forgets the evening Metformin dose." is typed `dose_change` by the extractor
 *   and was listed as a medication of its own beside the metformin dose. A statement with no dose is
 *   a note on its drug's line whatever its kind — unless it stops the drug.
 *
 * Fixture: the transcript lines exactly as the live finalize prompt rendered them; the facts' ids,
 * keys, kinds, statements, citations and supersessions exactly as the stored ledgers hold them.
 */
import { describe, expect, it } from 'vitest';

import type { FactLedgerV1, LedgerFact } from '../../fact-ledger/fact-ledger.schema';
import { renderRecordedFacts, type RecordedFactsEncounter } from '../recorded-facts';

const LINES: Record<number, [number, string]> = {
  7: [1, 'Yes, I am allergic to penicillin. It gave me a bad rash and swelling of the lips'],
  9: [1, 'I take Metformin 500 milligrams twice daily for diabetes'],
  10: [1, 'and amlodipine 5 milligrams once daily for blood pressure'],
  16: [1, 'My father had a heart attack at 60. I started to show today is 150. 52/94 and your pulse is 88'],
  19: [1, 'I will increase amlodipine to 10mg once daily. and continue metformin 500mg twice daily'],
  20: [1, 'I am also starting Aspirin 75mg once daily. and at a vastatin 40mg at night'],
  30: [2, 'Your ECG is normal and the troponin is negative'],
  33: [2, 'Your HbA1c is 8.2, so I am increasing Metformin to 1000mg/d/ -twice daily'],
  34: [2, 'Continue Amlodipine 10mg. review in 4 weeks'],
  35: [2, 'Welcome back. Your ECG is normal and the troponin is negative'],
  37: [2, 'Your HbA1c is 8.2. So I am increasing Metformin to 1000mg. -twice daily'],
  38: [2, 'Continue Amlodipine 10mg. review in 4 weeks'],
  40: [2, 'Your ECG is normal and the troponin is negative'],
  42: [2, 'Your HbA1c is 8.2, so I am increasing Metformin to 1000mg. -twice daily'],
  43: [2, 'Continue amlodipine 10mg'],
};
const id = (seq: number) => `seg-${seq}`;

function fact(
  factId: string,
  key: string,
  kind: LedgerFact['kind'],
  statement: string,
  lines: number[],
  supersedes: string[] | null = null,
): LedgerFact {
  return {
    factId,
    key,
    kind,
    statement,
    numbers: [],
    citations: lines.map(id),
    critical: true,
    aliases: [],
    supersedes,
    supersededBy: null,
  } as unknown as LedgerFact;
}

const E1_FACTS = [
  fact('E1-F4', 'allergy:penicillin', 'allergy', 'Allergic to penicillin, which caused a bad rash and swelling of the lips.', [7]),
  fact('E1-F5', 'medication:metformin', 'medication', 'Patient takes Metformin 500 milligrams twice daily for diabetes.', [9]),
  fact('E1-F6', 'medication:sometimes_forgets', 'dose_change', 'Patient sometimes forgets the evening Metformin dose.', [9]),
  fact('E1-F7', 'medication:amlodipine', 'medication', 'Patient takes amlodipine 5 milligrams once daily for blood pressure.', [10]),
  fact('E1-F8', 'vital:blood_pressure', 'vital', 'Blood pressure is 150/94.', [16]),
  fact('E1-F9', 'vital:pulse', 'vital', 'Pulse is 88.', [16]),
  fact('E1-F11', 'medication:amlodipine_increased', 'dose_change', 'Amlodipine increased to 10mg once daily.', [19]),
  fact('E1-F12', 'medication:metformin_continued', 'dose_change', 'Metformin continued at 500mg twice daily.', [19]),
  fact('E1-F13', 'medication:aspirin', 'dose_change', 'Patient started Aspirin 75mg once daily.', [20]),
  fact('E1-F14', 'medication:statin', 'dose_change', 'Patient started a statin at 40mg at night.', [20]),
];
const E2_FACTS = [
  fact('E2-F2', 'vital:ecg', 'vital', 'Your ECG is normal', [30, 35, 40]),
  fact('E2-F6', 'medication:metformin', 'dose_change', 'Metformin increased to 1000mg/d twice daily', [33, 37, 42], ['E1-F5']),
  fact('E2-F7', 'medication:amlodipine', 'dose_change', 'Continue Amlodipine 10mg', [34, 38, 43], ['E1-F7']),
];

function encounter(seq: number, facts: LedgerFact[]): RecordedFactsEncounter {
  const segments = Object.entries(LINES)
    .filter(([, [encounterSeq]]) => encounterSeq === seq)
    .map(([segmentSeq, [, text]]) => ({ id: id(Number(segmentSeq)), segmentSeq: Number(segmentSeq), text }));
  const ledger = {
    schema: 'hope.fact_ledger.v1',
    consultationId: '01a135c5-587a-7302-ab55-8a3b1a3d74d4',
    encounterSeq: seq,
    inputDigest: 'sha256:x',
    sources: segments.map((segment) => ({ segmentId: segment.id, versionNumber: 1, label: `S${segment.segmentSeq}` })),
    attachmentSources: [],
    agent: { slug: 'fact-ledger-extraction', version: 2 },
    model: 'gemma-4-e2b-it-qat',
    createdAt: '2026-10-13T15:12:00.000Z',
    facts,
    stats: {
      segmentCount: segments.length,
      attachmentCount: 0,
      factCount: facts.length,
      criticalCount: 0,
      droppedUncited: 0,
      droppedInvalid: 0,
      callCount: 1,
    },
  } as FactLedgerV1;
  return { ledger, current: new Map(segments.map((segment) => [segment.id, { versionNumber: 1, text: segment.text }])) };
}

describe('Today’s Recorded Facts — V1i encounter 2', () => {
  const block = renderRecordedFacts([encounter(1, E1_FACTS), encounter(2, E2_FACTS)])!;

  it('lists the blood pressure the ledger records when the ASR garbled its transcript line', () => {
    expect(block).toContain('\nVitals: BP 150/94 mmHg [S16 E1] · HR 88 bpm [S16 E1]\n');
  });

  // TASK-1092 X8 — the stored ledger cites S9 ("I take Metformin 500 milligrams twice daily…") for the
  // remark, a line that does not say it. A remark is listed only with the line that carries its words,
  // so this one is left out (the folding of a `dose_change`-typed remark onto its drug's line is pinned
  // by `groupMedicationLines` and the task1066 medication-notes suite, with citations that support it).
  it('leaves out the dose_change adherence remark whose cited line does not say it, and lists metformin once', () => {
    expect(block).toContain(
      '\n- Metformin increased to 1000mg/d twice daily [S33 E2, S37 E2, S42 E2] — previously: Metformin continued at 500mg twice daily. [S19 E1]\n',
    );
    expect(block).not.toContain('forgets the evening Metformin dose');
    expect(block.split('\n').filter((line) => /metformin/i.test(line))).toHaveLength(1);
  });

  it('a transcript reading still wins over the ledger statement of the same vital', () => {
    const misread = fact('E1-F8', 'vital:blood_pressure', 'vital', 'Blood pressure is 150/90.', [16]);
    const lines = { ...LINES };
    LINES[16] = [1, 'Your blood pressure today is 152/94 and your pulse is 88'];
    try {
      const out = renderRecordedFacts([encounter(1, [misread, E1_FACTS[5]!])])!;
      expect(out).toContain('Vitals: BP 152/94 mmHg [S16 E1] · HR 88 bpm [S16 E1]');
      expect(out).not.toContain('150/90');
    } finally {
      LINES[16] = lines[16]!;
    }
  });

  it('a ledger vital with no reading in its statement either (an ECG) is still not a vital', () => {
    expect(block).not.toMatch(/ECG/);
  });

  it('a dose_change that stops the drug is never folded away as a note', () => {
    const stop = fact('E2-F9', 'medication:metformin_stopped', 'dose_change', 'Stop Metformin.', [43]);
    const out = renderRecordedFacts([encounter(1, E1_FACTS), encounter(2, [...E2_FACTS, stop])])!;

    expect(out).not.toContain('note: Stop Metformin.');
    expect(out).toMatch(/\n- Stop Metformin\. \[S43 E2\]/);
  });
});

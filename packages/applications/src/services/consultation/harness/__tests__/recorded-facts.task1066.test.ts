/**
 * The deterministic "Today's Recorded Facts" block appended to every final note: the vitals,
 * allergies and medications the encounter fact ledgers record for this visit, each cited to the
 * transcript line it came from. Built by code from the ledgers, never by the model.
 *
 * Fixture shape follows a real two-encounter ledger pair; all identifiers and text are synthetic.
 */
import { describe, expect, it } from 'vitest';

import type { FactLedgerV1, LedgerFact } from '../../fact-ledger/fact-ledger.schema';
import { splitHeadedNote } from '../../summary/final-note-sections';
import { RECORDED_FACTS_HEADING, renderRecordedFacts, withRecordedFacts, type RecordedFactsEncounter } from '../recorded-facts';

type Line = { id: string; label: string; text: string; versionNumber?: number };

function fact(
  factId: string,
  kind: LedgerFact['kind'],
  key: string,
  statement: string,
  citations: string[],
  extra: Partial<LedgerFact> = {},
): LedgerFact {
  return { factId, kind, key, statement, critical: false, numbers: [], aliases: [], citations, ...extra };
}

function encounter(seq: number, lines: Line[], facts: LedgerFact[]): RecordedFactsEncounter {
  const ledger: FactLedgerV1 = {
    schema: 'hope.fact_ledger.v1',
    consultationId: 'c-1',
    encounterSeq: seq,
    inputDigest: 'sha256:x',
    sources: lines.map((line) => ({ segmentId: line.id, versionNumber: 1, label: line.label })),
    attachmentSources: [],
    agent: { slug: 'fact-ledger-extraction', version: 2 },
    model: 'm',
    createdAt: '2026-10-13T06:14:13.271Z',
    facts,
    stats: {
      segmentCount: lines.length,
      attachmentCount: 0,
      factCount: facts.length,
      criticalCount: 0,
      droppedUncited: 0,
      droppedInvalid: 0,
      callCount: 1,
    },
  };
  return { ledger, current: new Map(lines.map((line) => [line.id, { versionNumber: line.versionNumber ?? 1, text: line.text }])) };
}

const E1_LINES: Line[] = [
  { id: 'seg-7', label: 'S7', text: 'Yes, I am allergic to penicillin. It gave me a bad rash and swelling of the lips' },
  { id: 'seg-9', label: 'S9', text: 'I take Metformin 500 milligrams twice daily for diabetes' },
  { id: 'seg-10', label: 'S10', text: 'and amlodipine 5 milligrams once daily for blood pressure' },
  { id: 'seg-17', label: 'S17', text: 'Your blood pressure today is 152/94 and your pulse is 88' },
  { id: 'seg-21', label: 'S21', text: 'I am also starting aspirin 75mg once daily. and at a vastatin 40mg at night' },
];

const E1_FACTS: LedgerFact[] = [
  fact('E1-F1', 'allergy', 'allergy:penicillin', 'Patient is allergic to penicillin, which caused a bad rash and swelling of the lips.', ['seg-7']),
  fact('E1-F2', 'medication', 'medication:metformin', 'Patient takes Metformin 500 milligrams twice daily for diabetes.', ['seg-9']),
  fact('E1-F3', 'medication', 'medication:amlodipine', 'Patient takes amlodipine 5 milligrams once daily for blood pressure.', ['seg-10']),
  // The extractor kept only "152" in `numbers`; the block reads the reading off the cited line.
  fact('E1-F6', 'vital', 'vital:blood_pressure', 'Blood pressure is 152/94.', ['seg-17'], { numbers: [{ value: '152' }] }),
  fact('E1-F7', 'vital', 'vital:pulse', 'Pulse is 88.', ['seg-17']),
  fact('E1-F13', 'medication', 'medication:aspirin', 'Patient is starting Aspirin 75mg once daily.', ['seg-21']),
  fact('E1-F20', 'complaint', 'complaint:chest_tightness', 'Chest tightness for two weeks.', ['seg-21']),
];

const E2_LINES: Line[] = [
  { id: 'seg-32', label: 'S32', text: 'Your ECG is normal' },
  { id: 'seg-35', label: 'S35', text: 'Your HbA1c is 8.2, so I am increasing Metformin to 1000mg twice daily' },
  { id: 'seg-36', label: 'S36', text: 'Continue Amlodipine 10mg. Review in 4 weeks' },
];

const E2_FACTS: LedgerFact[] = [
  fact('E2-F1', 'dose_change', 'medication:metformin', 'Increasing Metformin to 1000mg twice daily.', ['seg-35'], { supersedes: ['E1-F2'] }),
  fact('E2-F2', 'dose_change', 'medication:amlodipine', 'Continue Amlodipine 10mg.', ['seg-36'], { supersedes: ['E1-F3'] }),
  // The extractor files an ECG under `vital`; it states no reading, so it is not a vital here.
  fact('E2-F4', 'vital', 'vital:ecg', 'Your ECG is normal', ['seg-32']),
];

describe('renderRecordedFacts', () => {
  it('renders vitals, allergies and active medications, each cited to its transcript line', () => {
    const block = renderRecordedFacts([encounter(1, E1_LINES, E1_FACTS), encounter(2, E2_LINES, E2_FACTS)]);
    expect(block).toBe(
      [
        `## ${RECORDED_FACTS_HEADING}`,
        "Listed by code from a model's extraction of this visit's transcript — verify before signing.",
        // TASK-1077 item 3 — the current encounter's facts, then encounter 1's apart.
        'Medications:',
        '- Increasing Metformin to 1000mg twice daily. [S35 E2]',
        '- Continue Amlodipine 10mg. [S36 E2]',
        'Earlier today (Encounter 1):',
        'Vitals: BP 152/94 mmHg [S17 E1] · HR 88 bpm [S17 E1]',
        'Allergies:',
        '- Patient is allergic to penicillin, which caused a bad rash and swelling of the lips. [S7 E1]',
        'Medications:',
        '- Patient is starting Aspirin 75mg once daily. [S21 E1]',
      ].join('\n'),
    );
  });

  it('takes each vital from the latest encounter that states it', () => {
    const e2 = encounter(
      2,
      [{ id: 'seg-40', label: 'S40', text: 'Blood pressure now 130/80' }],
      [fact('E2-F1', 'vital', 'vital:blood_pressure', 'BP 130/80.', ['seg-40'])],
    );
    const block = renderRecordedFacts([encounter(1, E1_LINES, E1_FACTS), e2]);
    // TASK-1077 item 3 — the HR encounter 1 stated is listed as encounter 1's.
    expect(block).toContain('Vitals: BP 130/80 mmHg [S40 E2]');
    expect(block).toContain('Earlier today (Encounter 1):\nVitals: HR 88 bpm [S17 E1]');
    expect(block).not.toContain('152/94');
  });

  it('prints temperature with its unit, and weight, SpO2 and respiratory rate when stated, in a fixed vital order', () => {
    const lines: Line[] = [
      { id: 'a', label: 'S1', text: 'Temperature is 38.2 and saturation 97' },
      { id: 'b', label: 'S2', text: 'Respiratory rate 18, weight 72 kg' },
    ];
    const block = renderRecordedFacts([
      encounter(1, lines, [
        fact('E1-F1', 'vital', 'vital:temperature', 'Temperature 38.2.', ['a']),
        fact('E1-F2', 'vital', 'vital:spo2', 'SpO2 97.', ['a']),
        fact('E1-F3', 'vital', 'vital:rr', 'RR 18.', ['b']),
        fact('E1-F4', 'vital', 'vital:weight', 'Weight 72 kg.', ['b']),
      ]),
    ]);
    expect(block).toContain('Vitals: RR 18 /min [S2 E1] · Temp 38.2 °C [S1 E1] · SpO2 97 % [S1 E1] · Weight 72 kg [S2 E1]');
  });

  it('never prints a reading the cited line does not state', () => {
    const block = renderRecordedFacts([
      encounter(
        1,
        [{ id: 'x', label: 'S3', text: 'Your blood pressure is fine' }],
        [
          fact('E1-F1', 'vital', 'vital:blood_pressure', 'Blood pressure is 120/80.', ['x']),
          fact('E1-F2', 'allergy', 'allergy:none', 'No known drug allergies.', ['x']),
        ],
      ),
    ]);
    expect(block).not.toContain('120/80');
    expect(block).not.toContain('Vitals:');
    expect(block).toContain('- No known drug allergies. [S3 E1]');
  });

  it('drops a fact whose cited line was edited or removed since the ledger was built', () => {
    const edited = E1_LINES.map((line) => (line.id === 'seg-7' ? { ...line, versionNumber: 2 } : line)).filter((line) => line.id !== 'seg-21');
    const block = renderRecordedFacts([encounter(1, edited, E1_FACTS)]) ?? '';
    expect(block).not.toContain('penicillin');
    expect(block).not.toContain('Aspirin');
    expect(block).toContain('Metformin 500');
  });

  it('is null when the ledgers record none of the three', () => {
    expect(renderRecordedFacts([])).toBeNull();
    expect(renderRecordedFacts([encounter(1, E2_LINES.slice(0, 1), [E2_FACTS[2]!])])).toBeNull();
  });
});

describe('withRecordedFacts', () => {
  const NOTE = '## Assessment\nStable angina suspected [S2 E1].\n\n## Plan\nECG and troponin [S18 E1].';
  const BLOCK = renderRecordedFacts([encounter(1, E1_LINES, E1_FACTS)])!;

  it('appends the block as the last section of the note', () => {
    const out = withRecordedFacts(NOTE, BLOCK);
    expect(out).toBe(`${NOTE}\n\n${BLOCK}`);
    const sections = splitHeadedNote(out).map((span) => span.title);
    expect(sections).toEqual(['Assessment', 'Plan', RECORDED_FACTS_HEADING]);
  });

  it('is idempotent: a note that already carries a block gets exactly one, the current one', () => {
    const once = withRecordedFacts(NOTE, BLOCK);
    expect(withRecordedFacts(once, BLOCK)).toBe(once);
    const stale = withRecordedFacts(NOTE, '## Today’s Recorded Facts\nVitals: BP 1/1 mmHg [S1 E1]');
    expect(withRecordedFacts(stale, BLOCK)).toBe(once);
  });

  it('replaces a copy the model wrote mid-note and keeps the sections after it', () => {
    const modelCopy = `## Assessment\nA.\n\n## Today's recorded facts\nBP 999/1\n\n## Plan\nP.`;
    expect(withRecordedFacts(modelCopy, BLOCK)).toBe(`## Assessment\nA.\n\n## Plan\nP.\n\n${BLOCK}`);
  });

  it('with no block, removes any copy and otherwise leaves the note as it is', () => {
    expect(withRecordedFacts(NOTE, null)).toBe(NOTE);
    expect(withRecordedFacts(`\n${NOTE}\n\n`, null)).toBe(`\n${NOTE}\n\n`);
    expect(withRecordedFacts(`${NOTE}\n\n${BLOCK}`, null)).toBe(NOTE);
  });

  it('never turns an empty note into a block-only note', () => {
    expect(withRecordedFacts('', BLOCK)).toBe('');
    expect(withRecordedFacts('   ', BLOCK)).toBe('   ');
  });
});

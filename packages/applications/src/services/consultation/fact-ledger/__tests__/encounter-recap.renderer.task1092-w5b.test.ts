/**
 * TASK-1092 w5b (F7, round 19 rerun) — the encounter-1 recap of run R19BB:
 *   Findings: empty, though the nurse measured BP 152/94 and the heart/chest/legs were examined;
 *   Medicines: Metformin missing (its statement is Malayalam script, so the whole line was dropped);
 *   Sent for: "ordering an ECG …" (right) and "Take it after breakfast" (an administration instruction).
 */
import { describe, it, expect } from 'vitest';
import { FACT_LEDGER_SCHEMA, type FactLedgerV1, type LedgerFact } from '../fact-ledger.schema';
import { renderEncounterRecap } from '../encounter-recap.renderer';

let n = 0;
function fact(kind: LedgerFact['kind'], key: string, statement: string, extra: Partial<LedgerFact> = {}): LedgerFact {
  n += 1;
  return { factId: `E1-F${n}`, key, kind, statement, critical: false, numbers: [], aliases: [], citations: ['s1'], ...extra };
}
function ledger(facts: LedgerFact[]): FactLedgerV1 {
  return {
    schema: FACT_LEDGER_SCHEMA,
    consultationId: 'c',
    encounterSeq: 1,
    inputDigest: 'd',
    sources: [{ segmentId: 's1', versionNumber: 1, label: 'S1' }],
    attachmentSources: [],
    facts,
  } as FactLedgerV1;
}
const lines = (r: ReturnType<typeof renderEncounterRecap>, key: string) => r.sections.find((s) => s.key === key)!.lines.map((l) => l.text);

describe('F7 — vitals and examination reach Findings whatever kind the extractor gave them', () => {
  it('the real exam statements, filed as negation / other / history, land under Findings', () => {
    const r = renderEncounterRecap(
      ledger([
        fact('other', 'exam_findings', 'The nurse measured your blood pressure at 152/94. and your pulse is 88'),
        fact('negation', 'exam:murmur', 'Your heart sounds are normal, no murmur.'),
        fact('other', 'chest', 'The chest is clear on both sides.'),
        fact('negation', 'legs', 'There is no swelling in your legs'),
        fact('complaint', 'complaint:chest_tightness', 'For the last two days I have had a tightness in my chest.'),
      ]),
    );

    expect(lines(r, 'findings')).toEqual([
      'The nurse measured your blood pressure at 152/94. and your pulse is 88',
      'Your heart sounds are normal, no murmur.',
      'The chest is clear on both sides.',
      'There is no swelling in your legs',
    ]);
    expect(lines(r, 'reason')).toEqual(['For the last two days I have had a tightness in my chest.']);
  });

  it('a patient-reported symptom filed as history stays under Reason', () => {
    const r = renderEncounterRecap(ledger([fact('history', 'history:swelling', 'I get swelling in my legs by evening')]));
    expect(lines(r, 'findings')).toEqual([]);
    expect(lines(r, 'reason')).toHaveLength(1);
  });
});

describe('F7 — Medicines keeps a medicine stated in non-Latin script, in English words only', () => {
  const MALAYALAM = 'metformin ഫിവ് ഹൺഡ്രഡ് മില്ലഗ്രാംസ് ട്വൈസ് എ ഡേ ഫോർ ഡയബറ്റീസ്.';

  it('lists the drug by name (no Malayalam) and still records the statement as omitted', () => {
    const r = renderEncounterRecap(
      ledger([fact('medication', 'medication:metformin', MALAYALAM), fact('medication', 'medication:atorvastatin', 'Atorvastatin ten milligrams at night')]),
    );

    expect(lines(r, 'medicines')).toEqual(['Metformin', 'Atorvastatin ten milligrams at night']);
    expect(r.omitted).toEqual([expect.objectContaining({ reason: 'non_latin_script' })]);
  });

  it('takes the dose from the fact`s own numbers when it has them', () => {
    const r = renderEncounterRecap(ledger([fact('medication', 'medication:metformin', MALAYALAM, { numbers: [{ value: '500', unit: 'mg' }] })]));
    expect(lines(r, 'medicines')).toEqual(['Metformin 500 mg']);
  });

  it('adds nothing when an English fact already states the drug', () => {
    const r = renderEncounterRecap(
      ledger([fact('medication', 'medication:metformin', MALAYALAM), fact('medication', 'medication:metformin', 'Metformin 500 mg twice a day')]),
    );
    expect(lines(r, 'medicines')).toEqual(['Metformin 500 mg twice a day']);
  });
});

describe('F7 — Sent for holds orders, not administration instructions', () => {
  it('"Take it after breakfast" is filed with Medicines; the ECG order stays in Sent for', () => {
    const r = renderEncounterRecap(
      ledger([
        fact('order', 'order:ecg', 'ordering an ECG and a troponin blood test today and an HbA1c for your diabetes'),
        fact('medication', 'medication:aspirin', 'Aspirin 75mg once daily after food'),
        fact('order', 'order:take_it_after_breakfast', 'Take it after breakfast'),
      ]),
    );

    expect(lines(r, 'sent_for')).toEqual(['ordering an ECG and a troponin blood test today and an HbA1c for your diabetes']);
    expect(lines(r, 'medicines')).toEqual(['Aspirin 75mg once daily after food', 'Take it after breakfast']);
  });

  it('an order that starts with "Take" but names a test or a referral stays in Sent for', () => {
    const r = renderEncounterRecap(ledger([fact('order', 'order:blood', 'Take a blood sample for HbA1c today')]));
    expect(lines(r, 'sent_for')).toHaveLength(1);
  });
});

/**
 * TASK-1092 w6c (X8, round 20) — the e1 recap's Reason listed the doctor's questions ("How long does
 * the tightness last?", "And does it go anywhere?"). A question states nothing: it is never a reason,
 * a finding or any other recap line.
 */
import { describe, expect, it } from 'vitest';
import { FACT_LEDGER_SCHEMA, type FactLedgerV1, type LedgerFact } from '../fact-ledger.schema';
import { renderEncounterRecap } from '../encounter-recap.renderer';

let n = 0;
const fact = (kind: LedgerFact['kind'], key: string, statement: string): LedgerFact => ({
  factId: `E1-F${++n}`,
  key,
  kind,
  statement,
  critical: false,
  numbers: [],
  aliases: [],
  citations: ['s1'],
});
const ledger = (facts: LedgerFact[]): FactLedgerV1 =>
  ({
    schema: FACT_LEDGER_SCHEMA,
    consultationId: 'c',
    encounterSeq: 1,
    inputDigest: 'd',
    sources: [{ segmentId: 's1', versionNumber: 1, label: 'S1' }],
    attachmentSources: [],
    facts,
  }) as FactLedgerV1;
const lines = (r: ReturnType<typeof renderEncounterRecap>, key: string) => r.sections.find((s) => s.key === key)!.lines.map((l) => l.text);

describe('a question is never a recap line', () => {
  it('leaves the doctor’s questions out of Reason and Findings, keeps the statements', () => {
    const r = renderEncounterRecap(
      ledger([
        fact('complaint', 'complaint:chest_tightness', 'Tightness in the chest on climbing stairs for two days.'),
        fact('complaint', 'complaint:duration', 'How long does the tightness last?'),
        fact('history', 'history:radiation', 'And does it go anywhere?'),
        fact('history', 'history:smoking', 'Do you smoke or drink alcohol'),
        fact('exam', 'exam:murmur', 'Is there any swelling in your legs?'),
        fact('exam', 'exam:chest', 'Chest is clear on both sides.'),
      ]),
    );
    expect(lines(r, 'reason')).toEqual(['Tightness in the chest on climbing stairs for two days.']);
    expect(lines(r, 'findings')).toEqual(['Chest is clear on both sides.']);
  });

  it('a negative statement that opens like a question word stays', () => {
    const r = renderEncounterRecap(ledger([fact('complaint', 'complaint:cough', 'Did not have a cough this week.')]));
    expect(lines(r, 'reason')).toEqual(['Did not have a cough this week.']);
  });
});

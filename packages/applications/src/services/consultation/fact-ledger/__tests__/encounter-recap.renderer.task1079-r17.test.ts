/** TASK-1079 r17 lane R (F7) — the encounter recap reads from ledger facts, capped, de-duplicated, English-only. */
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

describe('encounter recap (F7)', () => {
  it('puts a blood pressure into Findings even when the extractor filed it as other/history', () => {
    const r = renderEncounterRecap(
      ledger([
        fact('other', 'blood_pressure', 'Blood pressure is 152/94.', { numbers: [{ value: '152/94', unit: 'mmHg' }] }),
        fact('history', 'bp_today', 'BP 152 over 94 today'),
      ]),
    );
    expect(lines(r, 'findings').join(' ')).toContain('152/94');
    expect(lines(r, 'reason').join(' ')).not.toContain('152');
  });

  it('caps each section and de-duplicates repeated statements', () => {
    const many = Array.from({ length: 16 }, (_, i) => fact('history', `history:h${i}`, `Statement number ${i} about the patient`));
    const dup = [fact('medication', 'medication:metformin', 'Takes metformin 500 mg.'), fact('medication', 'medication:metformin', 'takes  Metformin 500 mg')];
    const r = renderEncounterRecap(ledger([...many, ...dup]));
    expect(lines(r, 'reason').length).toBeLessThanOrEqual(6);
    expect(lines(r, 'medicines')).toHaveLength(1);
  });

  it('drops predominantly non-Latin facts for English output and records them as omitted', () => {
    const r = renderEncounterRecap(
      ledger([
        fact('medication', 'medication:x', 'മെറ്റ്ഫോർമിൻ കഴിക്കുന്നു ദിവസവും'),
        fact('medication', 'medication:amlodipine', 'Takes amlodipine 5 mg daily.'),
      ]),
    );
    expect(lines(r, 'medicines')).toEqual(['Takes amlodipine 5 mg daily.']);
    expect(r.omitted).toEqual([expect.objectContaining({ reason: 'non_latin_script' })]);
  });

  it('keeps non-Latin facts when the output language is not English', () => {
    const r = renderEncounterRecap(ledger([fact('medication', 'medication:x', 'മെറ്റ്ഫോർമിൻ കഴിക്കുന്നു ദിവസവും')]), { outputLanguage: 'ml' });
    expect(lines(r, 'medicines')).toHaveLength(1);
  });
});

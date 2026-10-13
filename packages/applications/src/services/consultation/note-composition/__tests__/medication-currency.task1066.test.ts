/**
 * One normalisation for "which medication / allergen is this fact about", shared by the note
 * prompt's Today block and the note's code-built "Today's Recorded Facts" block, so both show only
 * the CURRENT statement per drug (earlier ones kept as "previously", cited) and one line per
 * allergen.
 *
 * Live failure (cluster, ArcaAI, consultation 01a1342c…, run V1): both blocks listed
 * "Continue metformin 500mg twice daily [S20 E1]" next to "Metformin increased to 1000mg/d
 * [S41 E2]", and "Take amlodipine 5 mg [S9 E1]" next to "Increase amlodipine to 10mg [S20 E1]",
 * with no marker — under a heading that calls itself authoritative. The ledger keyed the same drug
 * three ways (`medication:take_metformin`, `medication:continue_metformin`, `medication:metformin`).
 */
import { describe, expect, it } from 'vitest';

import type { LedgerFact } from '../../fact-ledger/fact-ledger.schema';
import { allergenName, groupAllergies, groupMedications, isMeasuredVital, medicationName, type SubstanceFactEntry } from '../medication-currency';
import { V1_E1_FACTS, V1_E2_FACTS, V1_SEGMENTS, type V1Fact } from './fixtures/v1-medication-currency.task1066';

const SEQ_OF = new Map(V1_SEGMENTS.map((segment) => [segment.id, segment.segmentSeq]));

function ledgerFact(fact: V1Fact, extra: Partial<LedgerFact> = {}): LedgerFact {
  return { ...fact, critical: true, aliases: [], ...extra };
}

function entry(fact: LedgerFact, encounterSeq: number): SubstanceFactEntry & { id: string } {
  return { id: fact.factId, fact, encounterSeq, position: Math.min(...fact.citations.map((id) => SEQ_OF.get(id) ?? Infinity)) };
}

const V1_ENTRIES = [...V1_E1_FACTS.map((fact) => entry(ledgerFact(fact), 1)), ...V1_E2_FACTS.map((fact) => entry(ledgerFact(fact), 2))];
const ids = (entries: ReadonlyArray<{ id: string }>) => entries.map((e) => e.id);

describe('medicationName', () => {
  it('names the drug of every live V1 medication fact, whatever verb or key spelling it carries', () => {
    const names = Object.fromEntries(
      [...V1_E1_FACTS, ...V1_E2_FACTS]
        .filter((f) => f.kind !== 'vital' && f.kind !== 'allergy')
        .map((f) => [f.factId, medicationName(ledgerFact(f))]),
    );
    expect(names).toEqual({
      'E1-F4': 'amlodipine',
      'E1-F5': 'metformin',
      'E1-F6': 'aspirin',
      'E1-F7': 'vastatin',
      'E1-F13': 'metformin',
      'E1-F14': 'amlodipine',
      'E2-F4': 'amlodipine',
      'E2-F7': 'metformin',
    });
  });

  it('ignores case, tablet prefixes and the dose', () => {
    const fact = ledgerFact({
      factId: 'X',
      key: 'medication:nebicard_5mg',
      kind: 'medication',
      statement: 'T. NEBICARD 5MG 1-0-1',
      numbers: [],
      citations: [],
    });
    expect(medicationName(fact)).toBe('nebicard');
  });

  it('is null when neither the key nor the statement names a drug', () => {
    const fact = ledgerFact({
      factId: 'X',
      key: 'medication:new',
      kind: 'medication',
      statement: 'Continue the same dose.',
      numbers: [],
      citations: [],
    });
    expect(medicationName(fact)).toBeNull();
  });
});

describe('groupMedications', () => {
  it('V1 encounters 1+2: the latest statement per drug is current, earlier ones newest first', () => {
    const groups = groupMedications(V1_ENTRIES.filter((e) => e.fact.kind === 'medication' || e.fact.kind === 'dose_change'));

    expect(groups.map((group) => [group.current[0]!.id, group.earlier.map(ids)])).toEqual([
      ['E2-F7', [['E1-F5'], ['E1-F13']]],
      ['E2-F4', [['E1-F4'], ['E1-F14']]],
      ['E1-F6', []],
      ['E1-F7', []],
    ]);
  });

  it('within one encounter a fact counts from the line it was FIRST stated on (a repeated ingest run does not make it newer)', () => {
    // "Take amlodipine 5 mg" cites S9 and its duplicate S34; the increase to 10 mg is S20.
    const groups = groupMedications(V1_ENTRIES.filter((e) => e.encounterSeq === 1 && e.fact.kind !== 'vital' && e.fact.kind !== 'allergy'));
    const amlodipine = groups.find((group) => group.current[0]!.id === 'E1-F4');
    expect(amlodipine?.earlier.map(ids)).toEqual([['E1-F14']]);
    const metformin = groups.find((group) => group.current[0]!.id === 'E1-F5');
    expect(metformin?.earlier.map(ids)).toEqual([['E1-F13']]);
  });

  it('the same statement restated in a later encounter is one current line with both citations', () => {
    const again = entry(ledgerFact(V1_E2_FACTS[1]!, { factId: 'E3-F3', citations: ['seg-51'] }), 3);
    const groups = groupMedications([...V1_ENTRIES.filter((e) => e.fact.kind === 'dose_change' && e.fact.key.endsWith('amlodipine')), again]);
    expect(groups.map((group) => [ids(group.current), group.earlier.map(ids)])).toEqual([[['E3-F3', 'E2-F4'], [['E1-F4']]]]);
  });

  it('a brand the ledger lists as an alias joins its generic', () => {
    const generic = entry(ledgerFact(V1_E1_FACTS[3]!), 1);
    const brand = entry(
      ledgerFact(
        {
          factId: 'E2-F9',
          key: 'medication:glycomet',
          kind: 'dose_change',
          statement: 'Glycomet 1000mg twice daily.',
          numbers: [],
          citations: ['seg-50'],
        },
        { aliases: ['Metformin'] },
      ),
      2,
    );
    const groups = groupMedications([generic, brand]);
    expect(groups.map((group) => [ids(group.current), group.earlier.map(ids)])).toEqual([[['E2-F9'], [['E1-F5']]]]);
  });

  it('a fact naming no drug stands alone', () => {
    const vague = entry(
      ledgerFact({ factId: 'E1-F99', key: 'medication:new', kind: 'medication', statement: 'Continue the same dose.', numbers: [], citations: [] }),
      1,
    );
    const groups = groupMedications([vague, entry(ledgerFact(V1_E1_FACTS[3]!), 1)]);
    expect(groups.map((group) => ids(group.current))).toEqual([['E1-F5'], ['E1-F99']]);
  });
});

describe('allergies', () => {
  it('names the allergen from the key or the statement', () => {
    expect(allergenName(ledgerFact(V1_E1_FACTS[6]!))).toBe('penicillin');
    expect(
      allergenName(
        ledgerFact({ factId: 'X', key: 'allergy:drug', kind: 'allergy', statement: 'Allergic to sulfa drugs.', numbers: [], citations: [] }),
      ),
    ).toBe('sulfa');
    expect(
      allergenName(
        ledgerFact({ factId: 'X', key: 'allergy:none', kind: 'negation', statement: 'No known drug allergies.', numbers: [], citations: [] }),
      ),
    ).toBeNull();
  });

  it('one line per allergen: the latest statement, earlier differing ones kept', () => {
    const first = entry(ledgerFact(V1_E1_FACTS[6]!), 1);
    const again = entry(
      ledgerFact({
        factId: 'E2-F2',
        key: 'allergy:penicillin_allergy',
        kind: 'allergy',
        statement: 'Penicillin allergy noted.',
        numbers: [],
        citations: ['seg-40'],
      }),
      2,
    );
    const groups = groupAllergies([first, again]);
    expect(groups.map((group) => [ids(group.current), group.earlier.map(ids)])).toEqual([[['E2-F2'], [['E1-F12']]]]);
  });
});

describe('isMeasuredVital', () => {
  it('a vital fact is a measurement only when it carries a number', () => {
    expect(isMeasuredVital(ledgerFact(V1_E1_FACTS[1]!))).toBe(true); // "Pulse is 88." (numbers: [])
    expect(isMeasuredVital(ledgerFact(V1_E2_FACTS[0]!))).toBe(false); // "Your ECG is normal."
  });
});

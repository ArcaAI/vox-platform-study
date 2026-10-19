/**
 * TASK-1079 lane N3 item 5 — the live chips come from TWO producers (the NER tool's entities and the
 * findings node's rows) that each pass the hygiene alone. The same mention could therefore stand once in
 * each: "penicillin" as MEDICATION and as ALLERGY, "BP 150/95" twice. The served Key Findings pass the
 * union through one hygiene; the live payload now does the same across its two lists. Config is passed
 * by the caller, as in production (the selected NER row's taxonomy).
 */
import { describe, expect, it } from 'vitest';
import { reconcileLiveEntitySets } from '../entity-hygiene';

const FILLER = ['a', 'the', 'i', 'when', 'mostly', 'is', 'of', 'to', 'and', 'today', 'take', 'takes', 'taking'];
const CONFIG = {
  fillerWords: FILLER,
  labelRules: [{ terms: ['penicillin', 'metformin'], from: ['DISEASE_DISORDER'], to: 'MEDICATION' }],
  allergyLabel: 'ALLERGY',
  allergyCues: ['allergic to', 'allergy to', 'allergies', 'allergy'],
  allergyFrom: ['MEDICATION', 'DISEASE_DISORDER'],
  valueContextCues: ['bp', 'blood pressure'],
  vitalLabel: 'VITAL_SIGN',
  vitalPrefix: 'BP',
};
const NOTE = 'Allergy: allergic to penicillin (rash). Metformin 500 mg twice daily. Vitals: BP 150/95 mmHg.';
const pairs = (out: Array<{ text: string; type: string }>) => out.map((e) => `${e.text}|${e.type}`);

describe('item 5 — one mention, one chip, across entities and findings', () => {
  it('penicillin stands once, as the allergy — not also as a medication', () => {
    const out = reconcileLiveEntitySets(
      [
        { text: 'penicillin', type: 'MEDICATION' },
        { text: 'Metformin 500 mg', type: 'MEDICATION' },
      ],
      [{ text: 'penicillin', type: 'ALLERGY' }],
      NOTE,
      CONFIG,
    );
    const all = [...pairs(out.findings), ...pairs(out.entities)];
    expect(all.filter((pair) => pair.startsWith('penicillin|'))).toEqual(['penicillin|ALLERGY']);
    expect(pairs(out.entities)).toContain('Metformin 500 mg|MEDICATION');
  });

  it('the note states the allergy: a MEDICATION penicillin is the allergy even when findings do not carry it', () => {
    const out = reconcileLiveEntitySets([{ text: 'penicillin', type: 'MEDICATION' }], [], NOTE, CONFIG);
    expect(pairs(out.entities)).toEqual(['penicillin|ALLERGY']);
  });

  it('BP is one chip: the findings row and the entity spelling collapse to the findings one', () => {
    const out = reconcileLiveEntitySets(
      [{ text: 'BP 150/95', type: 'VITAL_SIGN' }],
      [{ text: 'Blood pressure today is 150/95', type: 'LAB_VALUE' }],
      NOTE,
      CONFIG,
    );
    expect(pairs(out.findings)).toEqual(['BP 150/95|VITAL_SIGN']);
    expect(out.entities).toEqual([]);
  });

  it('the offsets and extra fields of a kept chip are untouched', () => {
    const out = reconcileLiveEntitySets(
      [{ text: 'Metformin 500 mg', type: 'MEDICATION', start: 38, end: 54, confidence: 0.9 }],
      [{ text: 'penicillin', type: 'ALLERGY', start: 20, end: 30 }],
      NOTE,
      CONFIG,
    );
    expect(out.entities).toEqual([{ text: 'Metformin 500 mg', type: 'MEDICATION', start: 38, end: 54, confidence: 0.9 }]);
    expect(out.findings).toEqual([{ text: 'penicillin', type: 'ALLERGY', start: 20, end: 30 }]);
  });

  it('no config and distinct mentions: both lists come back as they were', () => {
    const entities = [{ text: 'chest tightness', type: 'SIGN_SYMPTOM' }];
    const findings = [{ text: 'ECG', type: 'DIAGNOSTIC_PROCEDURE' }];
    expect(reconcileLiveEntitySets(entities, findings, 'chest tightness; ECG', {})).toEqual({ entities, findings });
  });
});

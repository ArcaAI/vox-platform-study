/**
 * TASK-1073 — deterministic hygiene for the live Key Findings / NER entities.
 * Cap on span length, case-insensitive dedupe per label, config-driven label reclassification.
 */
import { describe, it, expect } from 'vitest';
import { MAX_ENTITY_SPAN_CHARS, MAX_ENTITY_SPAN_WORDS, entityDedupeKey, sanitizeLiveEntities } from '../entity-hygiene';
import { parseImportantFindings } from '../parse-findings';

const SENTENCE = 'The patient reports that she has had a persistent dry cough for the last two weeks that worsens at night.';

describe('sanitizeLiveEntities', () => {
  it('rejects a sentence-length span and keeps a short one', () => {
    const out = sanitizeLiveEntities([
      { text: SENTENCE, type: 'FINDING' },
      { text: 'dry cough', type: 'SYMPTOM' },
    ]);
    expect(out.map((e) => e.text)).toEqual(['dry cough']);
    expect(SENTENCE.length).toBeGreaterThan(MAX_ENTITY_SPAN_CHARS);
    expect(SENTENCE.split(/\s+/).length).toBeGreaterThan(MAX_ENTITY_SPAN_WORDS);
  });

  it('honours an explicit cap', () => {
    const out = sanitizeLiveEntities([{ text: 'a b c d', type: 'X' }], { maxChars: 3 });
    expect(out).toEqual([]);
  });

  // TASK-1075 superseded "per label": one entry per normalised text, first label seen wins with no precedence configured.
  it('dedupes case/space/trailing-punctuation insensitively, one label per text, first wins', () => {
    const out = sanitizeLiveEntities([
      { text: 'Penicillin', type: 'ALLERGY', confidence: 0.9 },
      { text: 'penicillin ', type: 'ALLERGY' },
      { text: 'PENICILLIN.', type: 'ALLERGY' },
      { text: 'penicillin', type: 'MEDICATION' },
    ]);
    expect(out.map((e) => [e.text, e.type])).toEqual([['Penicillin', 'ALLERGY']]);
  });

  it('keeps distinct transcript mentions of the same text apart only via the same key (one per label)', () => {
    expect(entityDedupeKey({ text: ' Aspirin', type: 'Med' })).toBe(entityDedupeKey({ text: 'aspirin,', type: 'Med' }));
  });

  it('reclassifies configured terms off the wrong label, never inventing without config', () => {
    const input = [{ text: 'Penicillin', type: 'DISEASE_DISORDER' }];
    expect(sanitizeLiveEntities(input)[0].type).toBe('DISEASE_DISORDER');
    const out = sanitizeLiveEntities(input, {
      labelRules: [{ terms: ['penicillin'], from: ['DISEASE_DISORDER'], to: 'MEDICATION' }],
    });
    expect(out[0].type).toBe('MEDICATION');
  });

  it('a reclassified entity dedupes against an existing one of the target label', () => {
    const out = sanitizeLiveEntities(
      [
        { text: 'penicillin', type: 'MEDICATION' },
        { text: 'Penicillin', type: 'DISEASE_DISORDER' },
      ],
      { labelRules: [{ terms: ['penicillin'], from: ['DISEASE_DISORDER'], to: 'MEDICATION' }] },
    );
    expect(out).toHaveLength(1);
  });

  it('does not reclassify when the rule `from` does not match', () => {
    const out = sanitizeLiveEntities([{ text: 'penicillin', type: 'ALLERGY' }], {
      labelRules: [{ terms: ['penicillin'], from: ['DISEASE_DISORDER'], to: 'MEDICATION' }],
    });
    expect(out[0].type).toBe('ALLERGY');
  });
});

describe('parseImportantFindings hygiene', () => {
  it('drops sentence spans and duplicates the model repeats', () => {
    const reply = JSON.stringify({
      findings: [
        { text: SENTENCE, type: 'FINDING' },
        { text: SENTENCE, type: 'FINDING' },
        { text: SENTENCE, type: 'FINDING' },
        { text: 'Penicillin allergy', type: 'ALLERGY' },
        { text: 'penicillin allergy', type: 'ALLERGY' },
      ],
    });
    expect(parseImportantFindings(reply).map((f) => f.text)).toEqual(['Penicillin allergy']);
  });
});

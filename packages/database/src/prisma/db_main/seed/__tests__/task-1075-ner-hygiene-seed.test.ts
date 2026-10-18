/**
 * TASK-1075 — the SYSTEM NER row (`nlp.ner`) carries the Key Findings hygiene config beside its
 * lexicon: a stoplist of generic single tokens, filler words, a minimum length and a label
 * precedence. Config on the row (`_metadata.labelTaxonomy`), never a list in gateway code.
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_AI_MODELS } from '../06-ai-models';
import { SYSTEM_TASK_DEFAULT_ROUTING } from '../16-ai-routing-policy';

const nerSlug = SYSTEM_TASK_DEFAULT_ROUTING.find((r) => r.taskKey === 'nlp.ner')!.modelSlug;
const ner = DEFAULT_AI_MODELS.find((m) => m.slug === nerSlug)!;
const taxonomy = () =>
  (ner.metaData?.labelTaxonomy ?? {}) as {
    lexicon?: Record<string, { terms: string[] }>;
    stoplist?: string[];
    fillerWords?: string[];
    minChars?: number;
    labelPrecedence?: string[];
  };

describe('nlp.ner seed — labelTaxonomy hygiene', () => {
  it('stoplists the generic tokens round 4 surfaced, and none of the lexicon terms', () => {
    const { stoplist = [], lexicon = {} } = taxonomy();
    expect(stoplist).toEqual(expect.arrayContaining(['blood', 'hard', 'allergies', 'high', 'normal']));
    const terms = new Set(Object.values(lexicon).flatMap((entry) => entry.terms));
    expect(stoplist.filter((word) => terms.has(word))).toEqual([]);
    for (const word of stoplist) expect(word).toBe(word.toLowerCase().trim());
  });

  it('declares filler words, a minimum length and a label precedence that ranks a symptom over a disease', () => {
    const { fillerWords = [], minChars, labelPrecedence = [] } = taxonomy();
    expect(fillerWords).toEqual(expect.arrayContaining(['mostly', 'when', 'i', 'the']));
    expect(minChars).toBe(3);
    // TASK-1077 — ALLERGY (a mention the note states as an allergy) now outranks MEDICATION.
    expect(labelPrecedence.slice(0, 2)).toEqual(['ALLERGY', 'MEDICATION']);
    expect(labelPrecedence.indexOf('SIGN_SYMPTOM')).toBeLessThan(labelPrecedence.indexOf('DISEASE_DISORDER'));
    expect(labelPrecedence.indexOf('DISEASE_DISORDER')).toBeLessThan(labelPrecedence.indexOf('DETAILED_DESCRIPTION'));
  });

  it('declares no classifier keys, so the row stays a token classifier with no threshold-reset copy', () => {
    expect(Object.keys(taxonomy()).filter((key) => ['labels', 'tasks', 'threshold', 'benignLabels'].includes(key))).toEqual([]);
    expect(ner.metaData?.labelTaxonomyDefaults).toBeUndefined();
  });
});

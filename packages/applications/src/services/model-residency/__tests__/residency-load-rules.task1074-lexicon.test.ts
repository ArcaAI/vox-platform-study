/**
 * TASK-1074 — a NER checkpoint may carry `_metadata.labelTaxonomy.lexicon` (label-correction terms)
 * without becoming a guardrail CLASSIFIER: only a taxonomy that declares classification (`labels`,
 * `tasks`, `threshold`, `benignLabels`) routes a row to `/guard/classify`.
 */
import { describe, expect, it } from 'vitest';
import { ModelTaskType } from '@arcaai/domains';
import { staticNlpSlot } from '../residency-load-rules';

const ner = (metaData: unknown) =>
  ({
    slug: 'medical-ner',
    sourceUri: 'blaze999/Medical-NER',
    libraryName: 'transformers',
    taskType: ModelTaskType.TOKEN_CLASSIFICATION,
    metaData,
  }) as never;

describe('staticNlpSlot — lexicon-only labelTaxonomy', () => {
  it('a lexicon-only taxonomy keeps the row a token classifier', () => {
    expect(staticNlpSlot(ner({ labelTaxonomy: { lexicon: { MEDICATION: { terms: ['penicillin'] } } } }))).toEqual({ cache: 'nlp_token_classifier' });
  });

  it('a classifier taxonomy still routes to the guard classifier', () => {
    expect(staticNlpSlot(ner({ labelTaxonomy: { threshold: 0.5, labels: ['injection'] } }))).not.toEqual({ cache: 'nlp_token_classifier' });
  });
});

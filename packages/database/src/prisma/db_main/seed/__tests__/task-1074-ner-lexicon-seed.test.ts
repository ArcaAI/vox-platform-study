/**
 * TASK-1074 (owner decision a) — the SYSTEM NER row (`nlp.ner` → `medical-ner`) ships a small
 * label-correction lexicon on `_metadata.labelTaxonomy.lexicon`, so a drug the checkpoint tags as a
 * disease ("penicillin" → DISEASE_DISORDER) is shown as a MEDICATION. Config on the row, not code.
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_AI_MODELS } from '../06-ai-models';
import { SYSTEM_TASK_DEFAULT_ROUTING } from '../16-ai-routing-policy';

const nerSlug = SYSTEM_TASK_DEFAULT_ROUTING.find((r) => r.taskKey === 'nlp.ner')!.modelSlug;
const ner = DEFAULT_AI_MODELS.find((m) => m.slug === nerSlug)!;
type Lexicon = Record<string, { terms: string[]; from?: string[] }>;
const lexicon = () => (ner.metaData?.labelTaxonomy as { lexicon?: Lexicon } | undefined)?.lexicon ?? {};

describe('nlp.ner seed — labelTaxonomy.lexicon', () => {
  it('moves penicillin (and other common drugs) off the disease/symptom labels to MEDICATION', () => {
    const medication = lexicon().MEDICATION;
    expect(medication).toBeDefined();
    if (!medication) return;
    expect(medication.terms).toEqual(expect.arrayContaining(['penicillin', 'amoxicillin', 'metformin', 'allopurinol']));
    expect(medication.from).toEqual(expect.arrayContaining(['DISEASE_DISORDER', 'SIGN_SYMPTOM']));
  });

  it('every term is a lower-case single mention, never a sentence', () => {
    for (const entry of Object.values(lexicon())) {
      for (const term of entry.terms) {
        expect(term).toBe(term.toLowerCase().trim());
        expect(term.split(/\s+/).length).toBeLessThanOrEqual(3);
      }
    }
  });

  it('the lexicon declares no classifier keys and gets no threshold-reset copy', () => {
    // TASK-1075 added the hygiene keys beside the lexicon; TASK-1077 added the drop / allergy /
    // value-context keys; TASK-1078 the vital-chip keys. Still no classifier key.
    expect(Object.keys(ner.metaData?.labelTaxonomy ?? {})).toEqual([
      'lexicon',
      'stoplist',
      'fillerWords',
      'minChars',
      'labelPrecedence',
      'dropLabels',
      'allergyLabel',
      'allergyCues',
      'allergyFrom',
      'valueContextCues',
      'vitalLabel',
      'vitalPrefix',
    ]);
    expect(ner.metaData?.labelTaxonomyDefaults).toBeUndefined();
  });
});

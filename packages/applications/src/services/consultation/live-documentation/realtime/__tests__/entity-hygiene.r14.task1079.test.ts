/**
 * TASK-1079 round-14 lane V (e) — the live chips. e2e r14 (`.e2e-tools/t1079/r14/out/e1-R14A.jsonl`, the
 * early `entities` frame at 31.8 s and the later ones): "traffic" (from "The traffic was terrible this
 * morning") served as DISEASE_DISORDER at confidence 0.096, and "office" (0.132), "clear" (LAB_VALUE,
 * 0.788, "The chest is clear on both sides") and "parents" (FAMILY_HISTORY, 0.526) as chips.
 *
 * Two config filters (`consultation.realtime.entities.*`): a stoplist of common non-clinical surface
 * forms, and a minimum NER confidence — the score the NER response already carries. A lexicon-labelled
 * mention is kept whatever its score, like the stoplist's own rule; a mention with no score is kept.
 */
import { describe, expect, it } from 'vitest';

import { sanitizeLiveEntities } from '../entity-hygiene';

const FRAME = [
  { text: 'traffic', type: 'DISEASE_DISORDER', confidence: 0.09629172086715698 },
  { text: 'tightness', type: 'SIGN_SYMPTOM', confidence: 0.9383541345596313 },
  { text: 'office', type: 'NONBIOLOGICAL_LOCATION', confidence: 0.13174143433570862 },
  { text: 'clear', type: 'LAB_VALUE', confidence: 0.788 },
  { text: 'parents', type: 'FAMILY_HISTORY', confidence: 0.526 },
  { text: 'diabetes', type: 'DISEASE_DISORDER', confidence: 0.2763 },
  { text: 'metformin', type: 'MEDICATION', confidence: 0.1 },
  { text: 'angina', type: 'DISEASE_DISORDER' },
];

describe('(e) the live chip filter', () => {
  it('drops the r14 noise chips: below the confidence floor, or on the stoplist', () => {
    const kept = sanitizeLiveEntities(FRAME, {
      minConfidence: 0.15,
      stoplist: ['clear', 'parents'],
      labelRules: [{ terms: ['metformin'], to: 'MEDICATION' }],
    });
    expect(kept.map((entity) => entity.text)).toEqual(['tightness', 'diabetes', 'metformin', 'angina']);
  });

  it('the confidence floor alone drops "traffic" and "office" and keeps the rest', () => {
    const kept = sanitizeLiveEntities(FRAME, { minConfidence: 0.15 });
    expect(kept.map((entity) => entity.text)).toEqual(['tightness', 'clear', 'parents', 'diabetes', 'angina']);
  });

  it('no floor configured: nothing is dropped for its score', () => {
    expect(sanitizeLiveEntities(FRAME).map((entity) => entity.text)).toEqual(FRAME.map((entity) => entity.text));
  });
});

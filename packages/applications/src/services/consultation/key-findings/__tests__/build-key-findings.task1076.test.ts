/**
 * TASK-1076 — the served Key Findings of a reopened encounter (round-5 L2 enc1: 18 chips against 13
 * in session) collapse exactly as the live view does: spoken BP / dose forms are one finding served
 * in the note's form, a bare number is none, and the five overlapping climb/stairs phrases are one.
 */
import { describe, expect, it } from 'vitest';
import { groundEntitiesInNote } from '../../live-documentation/realtime/entity-hygiene';
import { buildKeyFindings } from '../build-key-findings';

const NOTE =
  '## Presenting Complaints\nChest tightness for two days, mostly when I climb the stairs. Blood pressure today is 150/95.\n\n' +
  '## Plan\nMetformin 1000mg twice daily. HbA1c 12.';

const STORED = [
  { text: 'chest tightness', type: 'SIGN_SYMPTOM' },
  { text: 'climb', type: 'DETAILED_DESCRIPTION' },
  { text: 'stairs', type: 'DETAILED_DESCRIPTION' },
  { text: 'climb the stairs', type: 'DETAILED_DESCRIPTION' },
  { text: 'when I climb the stairs', type: 'DETAILED_DESCRIPTION' },
  { text: 'mostly when I climb the stairs', type: 'DETAILED_DESCRIPTION' },
  { text: 'one-fifty over ninety-five', type: 'LAB_VALUE' },
  { text: '150/95', type: 'LAB_VALUE' },
  { text: 'one thousand milligrams twice daily', type: 'DOSAGE' },
  { text: '1000mg twice daily', type: 'DOSAGE' },
  { text: '12', type: 'LAB_VALUE' },
];
const HYGIENE = { fillerWords: ['the', 'i', 'when', 'mostly'] };

describe('buildKeyFindings — TASK-1076', () => {
  it('collapses spoken-number and near-duplicate variants, serving the form the note carries', () => {
    const out = buildKeyFindings(STORED, NOTE, HYGIENE);
    expect(out.map((f) => f.text)).toEqual(['chest tightness', 'climb the stairs', '150/95', '1000mg twice daily']);
    for (const finding of out) expect(NOTE.slice(finding.start, finding.end).toLowerCase()).toBe(finding.text.toLowerCase());
  });

  it('serves the same set the live view grounds from the same entities and config', () => {
    const served = buildKeyFindings(STORED, NOTE, HYGIENE).map((f) => f.text.toLowerCase());
    const live = groundEntitiesInNote(STORED, NOTE, HYGIENE).map((e) => e.text.toLowerCase());
    expect(served).toEqual(live);
  });
});

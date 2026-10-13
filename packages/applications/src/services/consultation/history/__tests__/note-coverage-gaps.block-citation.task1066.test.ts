/**
 * Live (consultation 01a1342c…, encounter 1): "Citation [Pre-Summary of Medical History] in Past
 * Medical & Surgical History does not resolve." was listed as a safety-critical MEDICATION gap — the
 * section key "past_medical_surgical_history" reads as a medication section because "medical"
 * starts with "medic". A citation naming a block instead of a source label cites nothing that could
 * mislead about a drug, an allergy or a vital: it is never safety-critical, whatever section it
 * sits in. A label-shaped citation that does not resolve is still placed by its section.
 */
import { describe, expect, it } from 'vitest';
import { buildNoteCoverageGaps, categorizeCoverageGap } from '../note-coverage-gaps';

describe('an unresolved citation that names a block, not a source label', () => {
  it.each([
    ['past_medical_surgical_history', 'Citation [Pre-Summary of Medical History] in Past Medical & Surgical History does not resolve.'],
    ['family_history', 'Citation Pre-Summary of Medical History in Family History does not resolve.'],
    ['medications_allergies', 'Citation [Previous visits] in Medications & Allergies does not resolve.'],
  ])('%s: %s -> other', (sectionKey, detail) => {
    expect(categorizeCoverageGap({ kind: 'unresolved_citation', sectionKey, detail })).toBe('other');
  });

  it('a label-shaped citation in a medication section stays a medication gap, a removed one too', () => {
    expect(
      categorizeCoverageGap({
        kind: 'unresolved_citation',
        sectionKey: 'medications_allergies',
        detail: 'Citation [E1-F19] in Medications & Allergies does not resolve; it was removed from the note.',
      }),
    ).toBe('medication');
  });

  it('a "past medical" section is not a medication section', () => {
    expect(
      categorizeCoverageGap({
        kind: 'unresolved_citation',
        sectionKey: 'past_medical_surgical_history',
        detail: 'Citation S99 in Past Medical & Surgical History does not resolve.',
      }),
    ).toBe('other');
  });

  it('the live report: the block-name citation is listed, not counted safety-critical', () => {
    const gaps = buildNoteCoverageGaps({
      noteId: 'note-1',
      consultationId: 'c-1',
      encounterSeq: 1,
      noteContent: '## Past Medical & Surgical History\nCAD [Pre-Summary of Medical History].',
      report: {
        schema: 'hope.note_coverage.v1',
        status: 'gaps',
        repairPasses: 1,
        criticalFacts: { total: 0, present: 0, missing: [] },
        numbers: { total: 0, matched: 0, unsupported: 0 },
        citations: { total: 1, resolved: 0, unresolved: ['[Pre-Summary of Medical History]'] },
        gaps: [
          {
            kind: 'unresolved_citation',
            sectionKey: 'past_medical_surgical_history',
            detail: 'Citation [Pre-Summary of Medical History] in Past Medical & Surgical History does not resolve.',
          },
        ],
      },
    });

    expect(gaps.counts).toEqual({ total: 1, safetyCritical: 0 });
    expect(gaps.gaps[0]).toMatchObject({ category: 'other', safetyCritical: false, source: '[Pre-Summary of Medical History]' });
  });
});

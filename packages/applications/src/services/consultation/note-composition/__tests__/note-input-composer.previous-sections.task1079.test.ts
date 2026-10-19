import { describe, expect, it } from 'vitest';

import { previousSectionsOf } from '../note-input-composer.service';
import { notePlanEnvelopeSchema } from '../note-plan.types';

/**
 * TASK-1079 N2-C — the plan envelope carries the latest note version's section text
 * (`previousSections`) so a SUPERSEDING harness run can tell when its regenerate lost content the
 * previous version stated. It is never prompt input (the warm-start switch still decides whether
 * the AI draft is shown to the model): the harness has no other read of the latest note version.
 */

const SOAP = [
  { key: 'subjective', title: 'Subjective' },
  { key: 'objective', title: 'Objective' },
  { key: 'assessment', title: 'Assessment' },
  { key: 'plan', title: 'Plan' },
];

const draft = {
  itemId: 'draft-1',
  versionNumber: 4,
  latestText: [
    '## Subjective',
    'Chest tightness for two days [S2].',
    '## Objective',
    'ECG normal [S4].',
    '## Assessment',
    'Not discussed',
    '## Plan',
    'Come back with the ECG and troponin results [S3].',
    "## Today's Recorded Facts",
    'Allergies: none stated.',
  ].join('\n'),
  aiText: null,
};

describe('previousSectionsOf', () => {
  it('cuts the latest note version into its template sections, the recorded-facts box left out', () => {
    expect(previousSectionsOf({ draft, headings: SOAP })).toEqual([
      { key: 'subjective', content: 'Chest tightness for two days [S2].' },
      { key: 'objective', content: 'ECG normal [S4].' },
      { key: 'assessment', content: 'Not discussed' },
      { key: 'plan', content: 'Come back with the ECG and troponin results [S3].' },
    ]);
  });

  it('is empty when there is no note yet (a first finalize)', () => {
    expect(previousSectionsOf({ draft: null, headings: SOAP })).toEqual([]);
  });
});

describe('notePlanEnvelopeSchema', () => {
  it('accepts an envelope with previousSections and one cached before the field existed', () => {
    const { previousSections } = notePlanEnvelopeSchema.shape;
    expect(previousSections.safeParse([{ key: 'plan', content: 'Review in four weeks.' }]).success).toBe(true);
    expect(previousSections.safeParse(undefined).success).toBe(true);
    expect(previousSections.safeParse([{ key: 'plan' }]).success).toBe(false);
  });
});

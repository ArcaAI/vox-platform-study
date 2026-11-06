/**
 * BUG-063 — the SEEDED `dna-style.*` values on synthetic V1/V2/V3 persona notes. The processor
 * tests use a short test list, so nothing else proves that what the rows hold gives the issue's
 * expected result. The measurement module is pure, and this folder is outside the package build,
 * so the import adds no build or runtime edge.
 */
import { describe, expect, it } from 'vitest';
import {
  measureStyleFeatures,
  type StyleMeasurementConfig,
} from '../../../applications/src/services/dna-writing-style/dna-style-measurement';
import { DNA_STYLE_SETTINGS } from '../prisma/db_main/seed/08-dna-writing-style';

const value = (key: string) => DNA_STYLE_SETTINGS.find((setting) => setting.key === key)!.value;

const seeded: StyleMeasurementConfig = {
  abbreviationTerms: JSON.parse(value('dna-style.abbreviation-terms')) as string[],
  abbreviationMediumAt: Number(value('dna-style.abbreviation-medium-at')),
  abbreviationHighAt: Number(value('dna-style.abbreviation-high-at')),
  abbreviationMinWords: Number(value('dna-style.abbreviation-min-words')),
  labTerms: JSON.parse(value('dna-style.lab-terms')) as string[],
  labSlashMinCount: Number(value('dna-style.lab-slash-min-count')),
  maxChars: 100_000,
};

const V1_TABULAR = `Subjective: 58 y/o M with T2DM and HTN, c/o fatigue and reduced appetite for 2 wks. Denies fever, SOB or chest pain. Taking metformin BID.

Objective: BP 138/84, HR 82, afebrile. CVS and RS normal.

| Test | 01 Mar | 15 Mar | 29 Mar |
|---|---|---|---|
| Hb | 10.8 | 11.0 | 11.4 |
| Creatinine | 1.4 | 1.5 | 1.3 |
| Potassium | 4.9 | 5.1 | 4.6 |

Trend Commentary: renal function stable, Hb slowly improving.

Assessment: CKD stage 3 with anaemia, stable.

Plan:
1. Continue metformin BID, review dose at f/u.
2. Repeat labs in 4 wks.`;

const V2_NARRATIVE = `The patient is a retired teacher who attended the clinic today accompanied by her daughter, and she described a gradual worsening of breathlessness over the past three weeks. She reported that climbing a single flight of stairs now leaves her needing to rest, although she has had no chest pain, no palpitations and no swelling of the ankles. She continues to take her blood pressure medication every morning as prescribed.

On examination she appeared comfortable at rest and was speaking in full sentences. Her blood pressure was 128/76 and her heart rate was regular at seventy-eight beats per minute. The heart sounds were normal and the chest was clear on both sides. Her haemoglobin was within the normal range, and her kidney function had not changed since the previous visit.

We discussed the likely causes of her symptoms at some length, and she understood that further investigation of her heart and lungs would be helpful. I have arranged an echocardiogram and a review in the clinic in four weeks, and she knows to seek urgent attention if her breathing worsens suddenly.`;

const V3_EXECUTIVE = `Problem 1: CKD 3b, stable
- Cr trend 1.4/1.5/1.3
- Na/K/Cl 138/4.6/102
- Continue ACEi, avoid NSAIDs

Problem 2: Anaemia of CKD
- Hb/MCV/Ferritin 10.8/84/110
- Start oral iron, recheck 6 wks

Problem 3: T2DM
- HbA1c improving, no hypos
- Metformin BID, PO, continue
- F/U 3 mo, BP 132/78

Problem 4: HTN
- BP at target on ACEi, no postural symptoms
- ECG sinus rhythm, CXR clear
- Salt restriction reinforced, home readings reviewed and acceptable

Disposition: stable for outpatient care, return earlier if unwell.`;

describe('seeded dna-style lists on the issue personas (BUG-063)', () => {
  it('V1 tabular: reports the Markdown lab table', () => {
    expect(measureStyleFeatures([V1_TABULAR], seeded).labRepresentation).toBe('markdown_table');
  });

  it('V2 narrative: reports low abbreviation frequency and no lab layout', () => {
    expect(measureStyleFeatures([V2_NARRATIVE], seeded)).toEqual({ abbreviationFrequency: 'low', labRepresentation: 'none' });
  });

  it('V3 executive: reports inline slash labs and high abbreviation frequency', () => {
    expect(measureStyleFeatures([V3_EXECUTIVE], seeded)).toEqual({ abbreviationFrequency: 'high', labRepresentation: 'inline_slash' });
  });

  it('measures the same when the screen has split the pasted note on blank lines', () => {
    const split = (note: string) => note.split(/\n\s*\n/);
    expect(measureStyleFeatures(split(V1_TABULAR), seeded).labRepresentation).toBe('markdown_table');
    expect(measureStyleFeatures(split(V3_EXECUTIVE), seeded).labRepresentation).toBe('inline_slash');
  });
});

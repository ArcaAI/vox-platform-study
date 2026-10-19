/**
 * TASK-1079 C1 (D-5) — the two-line row preview: headings, rules, list markers, citation labels and
 * blank lines never take a preview line; legacy / sectioned JSON previews as its text.
 */
import { describe, expect, it } from 'vitest';
import { previewText } from '../preview-text';

describe('previewText', () => {
  it('drops a leading markdown heading and the blank line after it (the pre-summary case)', () => {
    expect(previewText('PRE_SUMMARY', '## Pre-summary\n\n- Chest pain for 2 days\n- Hypertensive, on amlodipine 5 mg\n- No fever')).toBe(
      'Chest pain for 2 days\nHypertensive, on amlodipine 5 mg',
    );
  });

  it('keeps only the first two content lines, skipping every heading and blank line between them', () => {
    expect(previewText('NOTE', '# Note\n\n## Subjective\n\nPatient reports cough.\n\n## Objective\n\nTemp 38.2 C\nHR 96')).toBe(
      'Patient reports cough.\nTemp 38.2 C',
    );
  });

  it('strips horizontal rules, numbered list markers and emphasis-only bullets', () => {
    expect(previewText('CASE_NOTE', '---\n1. LDL 162 mg/dL\n2) Start statin\n3. Recheck')).toBe('LDL 162 mg/dL\nStart statin');
    expect(previewText('NOTE', '***\n* Plan: rest\n+ Fluids')).toBe('Plan: rest\nFluids');
  });

  it('removes inline citation labels', () => {
    expect(previewText('NOTE', '## Plan\nStart statin [S7 E1]\n[S8] Recheck lipids')).toBe('Start statin\nRecheck lipids');
  });

  it('unwraps the legacy {"summary": "…"} shape', () => {
    expect(previewText('NOTE', JSON.stringify({ summary: '## Summary\n\nStable angina\nStart statin' }))).toBe('Stable angina\nStart statin');
  });

  it('previews a JSON-sectioned note as its section text, never as `{`', () => {
    const content = JSON.stringify({
      sections: [
        { key: 'hpi', label: 'HPI', text: 'Cough for a week' },
        { key: 'plan', text: 'Rest and fluids' },
      ],
    });
    expect(previewText('PRE_SUMMARY', content)).toBe('Cough for a week\nRest and fluids');
  });

  it('previews a flat JSON object as its string values in order', () => {
    expect(previewText('FACT_LEDGER', JSON.stringify({ complaint: 'Cough', duration: '7 days', count: 3 }))).toBe('Cough\n7 days');
  });

  it('returns a single line when there is only one, and null when nothing is left', () => {
    expect(previewText('NOTE', 'Plan: start statin')).toBe('Plan: start statin');
    expect(previewText('NOTE', '## Heading only\n\n---\n')).toBeNull();
    expect(previewText('NOTE', '')).toBeNull();
    expect(previewText('NOTE', null)).toBeNull();
    expect(previewText('NOTE', undefined)).toBeNull();
  });

  it('collapses runs of whitespace inside a line', () => {
    expect(previewText('TRANSCRIPT_SEGMENT', '   Good   morning,\tdoctor  ')).toBe('Good morning, doctor');
  });

  it('previews the raw JSON when the object carries no text at all', () => {
    expect(previewText('NOTE', '{"summary":5}')).toBe('{"summary":5}');
  });

  it('leaves non-JSON text that merely starts with a brace alone', () => {
    expect(previewText('NOTE', '{not json} but text')).toBe('{not json} but text');
  });
});

describe('round 9 (lane U) — placeholder lines', () => {
  it('skips bare headings, placeholder values and bare "Not discussed"', () => {
    const content = 'Not discussed\nAllergies & Contraindications:\nName: Not stated\nHistory: None\nChief complaint: cough for 3 days\nPlan: rest and fluids';
    expect(previewText('NOTE', content)).toBe('Chief complaint: cough for 3 days\nPlan: rest and fluids');
  });
  it('keeps real "Label: value" lines', () => {
    expect(previewText('NOTE', 'Name: Asha Menon')).toBe('Name: Asha Menon');
  });
  it('returns null when only placeholders remain', () => {
    expect(previewText('NOTE', 'Allergies:\nNot discussed')).toBeNull();
  });
});

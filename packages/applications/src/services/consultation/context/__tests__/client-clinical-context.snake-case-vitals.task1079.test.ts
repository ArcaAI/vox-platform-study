/**
 * TASK-1079 round 9 lane K (D5) — the e2e r9 open sent vitals in the snake_case spellings the ALaaS
 * protocol documents (`bp_systolic`, `bp_diastolic`, `heart_rate`). The tenant schema declares the
 * camelCase names and does not forbid other properties, so the open was accepted and the item
 * stored — and every prompt then rendered NO vitals at all (no results block in either encounter's
 * note plan). The unambiguous snake_case spellings of the declared readings are read as those readings;
 * a declared camelCase value wins over its alias.
 */
import { describe, expect, it } from 'vitest';

import { formatClientVitalsForPrompt, type ClientVitalsPayload } from '../client-clinical-context';

const raw = (value: Record<string, unknown>) => value as unknown as ClientVitalsPayload;

describe('formatClientVitalsForPrompt — snake_case aliases of the declared readings', () => {
  it('renders the e2e r9 revisit payload', () => {
    expect(formatClientVitalsForPrompt(raw({ bp_systolic: 142, bp_diastolic: 90, heart_rate: 78 }))).toBe('BP 142/90 mmHg · HR 78 bpm');
  });

  it('renders every documented alias', () => {
    expect(
      formatClientVitalsForPrompt(
        raw({
          blood_pressure: '120/80',
          respiratory_rate: 16,
          temperature_c: 37.1,
          spo2: 98,
          weight_kg: 70,
          height_cm: 170,
          blood_glucose: 110,
          pain_score: 2,
          recorded_at: '2026-10-19T04:34',
        }),
      ),
    ).toBe(
      'BP 120/80 mmHg · RR 16 /min · Temp 37.1 °C · SpO2 98 % · Wt 70 kg · Ht 170 cm · Glucose 110 mg/dL · Pain 2/10 · recorded 2026-10-19T04:34',
    );
  });

  it('a lone systolic or diastolic is not a blood pressure', () => {
    expect(formatClientVitalsForPrompt(raw({ bp_systolic: 142 }))).toBeUndefined();
  });

  it('the declared name wins over its alias', () => {
    expect(formatClientVitalsForPrompt(raw({ bloodPressure: '130/85', bp_systolic: 142, bp_diastolic: 90, heartRate: 70, heart_rate: 78 }))).toBe(
      'BP 130/85 mmHg · HR 70 bpm',
    );
  });

  it('a non-numeric alias value is ignored', () => {
    expect(formatClientVitalsForPrompt(raw({ heart_rate: 'fast', bp_systolic: '142', bp_diastolic: 90 }))).toBeUndefined();
  });
});

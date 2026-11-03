/**
 * TASK-1122 AC-14, AC-15 — a drug an earlier record stopped is not listed as current in a pre-summary: it
 * is marked with its stop date (OD-4), not hidden, so a clinician sees what the record said. A raw template
 * variable or a date no input holds raises a warning line. Every direction is tested: what it must mark,
 * and what it must leave.
 *
 * Fixtures are TASK-1118 PS-3 output lines and test-data records (`testdata/`, `results/pre/`). All names
 * are synthetic.
 */
import { NOTE_CLINICAL_GUARDS_DEFAULT } from '../../../settings-registry/descriptors/consultation-note-composition.descriptors';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { categorizeCoverageGap } from '../../history/note-coverage-gaps';
import {
  guardPreSummaryRecords,
  guardPreSummaryStoppedMedications,
  markStoppedLine,
  preSummaryWarningsTail,
  stoppedMedicationsFromRecords,
} from '../pre-summary-stopped-medications';

const WORDS = NOTE_CLINICAL_GUARDS_DEFAULT.medication;

const RHEUM = { date: '2026-04-14', text: 'STOP Tab Hydroxychloroquine - no proven benefit in PsA and no benefit seen after 26 months.' };
const ORTH = { date: '2026-09-18', text: 'Plan: STOP tab pregabalin.' };
const SONC = { date: '2026-05-18', text: 'Stop diclofenac 50 mg because of gastritis. Paracetamol 650 mg when required.' };
const GEN = { date: '2026-07-14', text: 'STOP Tab Glimepiride 2 mg (hypoglycaemia).' };

const register = (...records: Array<{ date: string; text: string }>) => stoppedMedicationsFromRecords(records, '2026-11-02', WORDS);

describe('AC-14 — stopped drugs are marked with the stop date', () => {
  it.each([
    [RHEUM, '- Tab Hydroxychloroquine 200 mg BD (context_formatted_previous_visits)', '2026-04-14'],
    [ORTH, '* Tab pregabalin 75 mg at bedtime (recorded 2026-04-17)', '2026-09-18'],
    [SONC, '- Diclofenac 50 mg oral twice daily after food for 7 days, then as needed', '2026-05-18'],
    [GEN, '- Tab Glimepiride 2 mg OD before breakfast', '2026-07-14'],
  ])('%#: it stays on the line and carries the date', (record, line, stoppedOn) => {
    const marked = markStoppedLine(line, register(record));
    expect(marked).toContain(`stopped ${stoppedOn}`);
    // Nothing the model wrote is lost: OD-4, marked and not hidden.
    expect(marked.replace(/ \(stopped [^)]*\)/, '')).toBe(line);
  });

  it('marks only the stopped item of a list, right after it', () => {
    const line = '- Tab Metformin 1000 mg BD, Tab Glimepiride 2 mg OD, Tab Aspirin 75 mg OD';
    const marked = markStoppedLine(line, register(GEN));
    expect(marked).toBe('- Tab Metformin 1000 mg BD, Tab Glimepiride 2 mg OD (stopped 2026-07-14, per earlier record), Tab Aspirin 75 mg OD');
  });

  it('a whole pre-summary, line by line', () => {
    const out = guardPreSummaryStoppedMedications('## Medicines\n- Glimepiride 2 mg\n- Metformin 500 mg', register(GEN));
    expect(out).toBe('## Medicines\n- Glimepiride 2 mg (stopped 2026-07-14, per earlier record)\n- Metformin 500 mg');
  });

  it.each([
    ['the stop itself', '- Glimepiride stopped on 2026-07-14 because of hypoglycaemia'],
    ['it was discontinued', '- Glimepiride was discontinued in July'],
    ['no longer on it', '- No longer on glimepiride'],
    ['an intolerance', '- Glimepiride intolerance: hypoglycaemia'],
    ['a question', '- Is she still on glimepiride?'],
    ['another drug', '- Glibenclamide 5 mg'],
  ])('leaves %s', (_name, line) => {
    expect(markStoppedLine(line, register(GEN))).toBe(line);
  });

  it('a route the entry names excludes another route, and a lab is not the drug', () => {
    const iron = register({ date: '2026-02-05', text: 'Oral iron stopped because of intolerance. Tab Ferrous ascorbate 100 mg was stopped.' });
    expect(iron.length).toBeGreaterThan(0);
    for (const line of ['- IV iron sucrose 200 mg', '- Iron studies: ferritin 8', '- Iron deficiency anaemia']) {
      expect(markStoppedLine(line, iron)).toBe(line);
    }
    expect(markStoppedLine('- Oral iron twice daily', iron)).toContain('stopped 2026-02-05');
  });

  it('a planned stop is said as a plan, never as a stop', () => {
    const planned = register({ date: '2026-02-17', text: 'Tab Pantoprazole 40 mg for 2 weeks then stop.' });
    expect(planned[0]?.status).toBe('stop_planned');
    const marked = markStoppedLine('- Tab Pantoprazole 40 mg OD', planned);
    expect(marked).toContain('planned to stop');
    expect(marked).not.toContain('(stopped');
  });

  it('a later record restarting it clears the mark', () => {
    const restarted = register(GEN, { date: '2026-09-01', text: 'Tab Glimepiride 1 mg OD restarted.' });
    expect(markStoppedLine('- Glimepiride 1 mg OD', restarted)).toBe('- Glimepiride 1 mg OD');
  });

  it('nothing stopped, nothing changed', () => {
    const summary = '- Glimepiride 2 mg OD';
    expect(guardPreSummaryStoppedMedications(summary, [])).toBe(summary);
  });

  it('reads a record whose date is in its text, as `formatted_previous_visits` renders it', () => {
    const rendered =
      '2026-07-14 · General Medicine · Dr. R · Review\nSTOP Tab Glimepiride 2 mg (hypoglycaemia).\n\n2026-09-23 · General Medicine · Dr. R · Review\nNo hypoglycaemic spells since glimepiride was stopped.';
    const found = stoppedMedicationsFromRecords([{ text: rendered }], '2026-11-02', WORDS);
    expect(found.map((entry) => [entry.drug, entry.stoppedOn])).toEqual([['glimepiride', '2026-07-14']]);
  });

  it('a record with no workable date cannot be placed before or after a stop', () => {
    expect(stoppedMedicationsFromRecords([{ text: 'STOP Tab Glimepiride 2 mg.' }], '2026-11-02', WORDS)).toEqual([]);
  });
});

describe('AC-15 — what no input holds raises a warning line', () => {
  const INPUT = ['2026-05-05 · GEN\nBP 140/88 on 02-Nov-2026'];

  it('names a raw template variable', () => {
    const tail = preSummaryWarningsTail('- Tab X 5 mg (context_formatted_previous_visits)', INPUT);
    expect(tail).toContain('Warning');
    expect(tail).toContain('context_formatted_previous_visits');
  });

  it('names a date no input holds', () => {
    const tail = preSummaryWarningsTail('- Add Tab Telmisartan (recorded 2026-04-04)', INPUT);
    expect(tail).toContain('Warning');
    expect(tail).toContain('2026-04-04');
  });

  it('a date an input holds in another spelling is no warning', () => {
    expect(preSummaryWarningsTail('- BP 140/88 (recorded 2026-11-02), seen 05-May-2026', INPUT)).toBeNull();
  });

  it('clean text raises nothing, and the text is never edited for it', () => {
    expect(preSummaryWarningsTail('- Fever, resolved', INPUT)).toBeNull();
    const out = guardPreSummaryRecords('- Tab X (recorded 2026-04-04)', [{ text: INPUT[0]! }], INPUT, '2026-11-02', WORDS);
    expect(out.startsWith('- Tab X (recorded 2026-04-04)\n\nWarning')).toBe(true);
  });
});

describe('the guard does not warn about its own marks', () => {
  it('a planned stop date the guard computed raises no unheld-date warning', () => {
    const record = { date: '2026-02-17', text: 'Tab Pantoprazole 40 mg for 2 weeks then stop.' };
    const inputs = [`${record.date} ${record.text}`];
    const out = guardPreSummaryRecords('- Tab Pantoprazole 40 mg OD', [record], inputs, '2026-11-02', WORDS);
    expect(out).toMatch(/planned to stop it by \d{4}-\d{2}-\d{2}/);
    expect(out).not.toContain('dates no record holds');
  });
});

describe('the gap wording key_changes.py writes is safety-critical on the gateway', () => {
  it.each([
    'Plan of Care leaves out elmisartan with a dose change the transcript states: from 40 mg to 80 mg [S40 E2]; check before signing.',
    'Plan of Care leaves out a treatment course with a dose schedule the transcript states: "pylori eradications … 14 days" [S30 E2]; check before signing.',
    'Plan of Care states pregabalin with a dose change, but the transcript says it was not changed [S1 E1]; check before signing.',
  ])('%s', (detail) => {
    expect(categorizeCoverageGap({ kind: 'ungrounded', detail, sectionKey: 'plan_of_care' })).toBe('medication');
  });

  it('a garbled ledger line is a medication gap too', () => {
    const detail =
      'medication fact is not stated: the ledger line "Set a glipid 10 after" [S89 E1] reads as garbled speech, so it was not written. Check it against the audio before signing.';
    expect(categorizeCoverageGap({ kind: 'missing_fact', detail, sectionKey: 'plan_of_care' })).toBe('medication');
  });

  it('an allergy removal is an allergy gap', () => {
    const detail =
      'Allergies states an allergy to "Acercliffe allergy", but S57 E1 holds no allergy wording. Removed from the note: check before signing.';
    expect(categorizeCoverageGap({ kind: 'ungrounded', detail, sectionKey: 'allergies' })).toBe('allergy');
  });
});

/**
 * The direct and the async path store what the shared guard returns. `pre-summary-started-medications.task1092-w4b.test.ts`
 * drives both services through their dependencies; here it is the assertion that both still call it.
 */
describe('the stored paths apply it', () => {
  it.each(['../summary.service.ts', '../../jobs/processors/pre-summary.processor.ts'])('%s', (file) => {
    const source = readFileSync(join(__dirname, file), 'utf8');
    expect(source).toMatch(/const preSummaryText = guardPreSummaryRecords\(/);
    expect(source).toMatch(/CreatePreSummary\(tenantId, consultationId, preSummaryText,/);
  });
});

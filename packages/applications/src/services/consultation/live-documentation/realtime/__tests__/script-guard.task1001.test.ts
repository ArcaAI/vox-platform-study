import { describe, expect, it } from 'vitest';

import { countIndicScript, countScriptWrites } from '../script-guard';
import type { TurnSectionWrite } from '../turn-contract';

// TASK-1001 wave 4 translated a live-note section the model wrote with Malayalam script in it.
// TASK-1092 NL (owner, 2026-10-22: "Do NOT filter any words") retires the translation: the script
// check is detection only — a count for the flush log line; the text is never changed.
const LEAKED = 'Folic acid 5mg ഓട് follow ചെയ്യണം.';

const write = (over: Partial<TurnSectionWrite>): TurnSectionWrite => ({
  sectionKey: 'plan_of_care',
  title: 'Plan of Care',
  idx: 1,
  mode: 'append',
  content: LEAKED,
  ...over,
});

describe('countIndicScript', () => {
  it('counts Malayalam and other Indic-script characters, and nothing in Latin text', () => {
    expect(countIndicScript('ferric carboxymaltose 1000 mg')).toBe(0);
    expect(countIndicScript('ഓട്')).toBe(3);
    expect(countIndicScript('नमस्ते')).toBeGreaterThan(0);
    expect(countIndicScript('')).toBe(0);
  });
});

describe('countScriptWrites', () => {
  it('counts the writes that carry Indic script and nothing else', () => {
    expect(countScriptWrites([write({}), write({ content: 'Intravenous ferric carboxymaltose 1000 mg.' }), write({ mode: 'replace' })])).toBe(2);
  });

  it('is zero for a clean turn and for no writes', () => {
    expect(countScriptWrites([write({ content: 'Continue folic acid 5 mg.' })])).toBe(0);
    expect(countScriptWrites([])).toBe(0);
  });
});

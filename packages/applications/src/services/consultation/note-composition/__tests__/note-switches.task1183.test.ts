import { describe, expect, it } from 'vitest';
import { citationsOpinionOf, stripNoteCitations } from '../note-switches';

/** TASK-1183 — the workflow's citations opinion and the strip (B-1). */

// `noteAgentRefOf` (OD-2, finalizer only) was replaced by `noteAgentRefsOf` (OD-6/OD-7, 2026-11-24):
// see note-agent-switches.od6-od7.task1183.test.ts.

describe('citationsOpinionOf (graph.settings.citations)', () => {
  it('reads on / off; anything else is inherit', () => {
    expect(citationsOpinionOf({ graph: { settings: { citations: { mode: 'off' } } } })).toBe('off');
    expect(citationsOpinionOf({ graph: { settings: { citations: { mode: 'on' } } } })).toBe('on');
    expect(citationsOpinionOf({ graph: { settings: { citations: { mode: 'never' } } } })).toBe('inherit');
    expect(citationsOpinionOf({ graph: {} })).toBe('inherit');
    expect(citationsOpinionOf(null)).toBe('inherit');
  });
});

describe('stripNoteCitations (B-1)', () => {
  it.each([
    ['Fever for 3 days [S9 E1].', 'Fever for 3 days.'],
    ['BP 142/90 [R1] [S8 E1 Doctor 00:12], recheck.', 'BP 142/90, recheck.'],
    ['Chest pain [S9, S34].', 'Chest pain.'],
    ['Chest pain [S9,S34 E2].', 'Chest pain.'],
    ['- [S4 E1] Paracetamol 1 g', '- Paracetamol 1 g'],
    ['## Plan\n  [S3 E1] Review in 2 weeks [A2]\n', '## Plan\n  Review in 2 weeks\n'],
  ])('%j → %j', (input, expected) => {
    expect(stripNoteCitations(input)).toBe(expected);
  });

  it('leaves non-citation brackets alone', () => {
    expect(stripNoteCitations('Score [mild] and [2025-07-08] [Sx]')).toBe('Score [mild] and [2025-07-08] [Sx]');
  });
});

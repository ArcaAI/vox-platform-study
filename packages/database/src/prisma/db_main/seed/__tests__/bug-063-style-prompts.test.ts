/**
 * BUG-063 — the prompt side of the style fix. The finalizer's style block is a closed list, so a
 * detected lab layout reaches a note only if the list names it. The analyst needs a rule for
 * abbreviation frequency because its answer stands on samples too short to measure.
 */
import { describe, expect, it } from 'vitest';
import { DNA_ANALYSIS_CONTENT_V3 } from '../07-prompt-template';
import { CASENOTE_FINALIZATION_SYSTEM_PROMPT } from '../25-agents';

const styleBlock = () => CASENOTE_FINALIZATION_SYSTEM_PROMPT.split('=== WRITING STYLE ===')[1]!.split('=== COMPLETENESS ===')[0]!;

describe('BUG-063 style prompts', () => {
  it('lets the finalizer apply the lab layout, inside the closed style list', () => {
    const list = styleBlock().split('and to nothing else')[0]!;
    expect(list).toContain('how lab results are laid out');
  });

  it('keeps the finalizer rule that a style never changes what the note says', () => {
    expect(styleBlock()).toContain('It must never change WHAT the note says');
    expect(styleBlock()).toContain('value, date, laterality or heading');
  });

  it('tells the analyst how to judge abbreviation frequency', () => {
    expect(DNA_ANALYSIS_CONTENT_V3).toContain('For abbreviation frequency, judge only shortened words actually written in the notes');
    expect(DNA_ANALYSIS_CONTENT_V3).toContain('do not count redaction markers or lab values as abbreviations');
  });

  it('keeps the analyst headings rule', () => {
    expect(DNA_ANALYSIS_CONTENT_V3).toContain('For the section order field, output HEADINGS ONLY');
  });
});

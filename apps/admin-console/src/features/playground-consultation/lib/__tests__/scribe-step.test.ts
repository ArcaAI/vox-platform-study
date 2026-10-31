/** TASK-1109 board 50.1 — the header stepper is derived from the seven-value lifecycle. */
import { describe, expect, it } from 'vitest';
import { SCRIBE_STEPS, deriveScribeStep } from '../scribe-step';

describe('deriveScribeStep', () => {
  it('names the four board steps in order', () => {
    expect(SCRIBE_STEPS.map((step) => step.label)).toEqual(['Capture', 'Transcript', 'Review note', 'Sign']);
  });

  it.each([
    ['no consultation', null, false, null],
    ['OPEN', 'OPEN', false, 'capture'],
    ['RECORDING', 'RECORDING', false, 'capture'],
    ['PAUSED', 'PAUSED', false, 'capture'],
    ['STOPPED without a note', 'STOPPED', false, 'transcript'],
    ['STOPPED with a note', 'STOPPED', true, 'review'],
    ['APPROVED', 'APPROVED', true, 'sign'],
    ['CLOSED_COMPLETE', 'CLOSED_COMPLETE', true, 'sign'],
    ['legacy lowercase recording', 'recording', false, 'capture'],
  ])('%s', (_label, status, hasNote, expected) => {
    expect(deriveScribeStep(status, hasNote)?.current ?? null).toBe(expected);
  });

  it('marks the sign step complete once approved', () => {
    expect(deriveScribeStep('APPROVED', true)?.complete).toBe(true);
    expect(deriveScribeStep('STOPPED', true)?.complete).toBe(false);
  });
});

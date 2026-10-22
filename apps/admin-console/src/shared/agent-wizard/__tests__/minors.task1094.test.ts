/**
 * TASK-1094 minors — the slug `pattern` attribute compiles under the `v` flag browsers apply to
 * `pattern` (an unescaped `-` in a class is a SyntaxError there, so the browser silently dropped the
 * check), and a number parameter outside its schema range names the range inline.
 */
import { describe, expect, it } from 'vitest';
import { SLUG_INPUT_PATTERN } from '../agent-wizard';
import { numberRangeProblem } from '../number-range';

describe('SLUG_INPUT_PATTERN', () => {
  it('compiles with the v flag, as the HTML pattern attribute does', () => {
    expect(() => new RegExp(`^(?:${SLUG_INPUT_PATTERN})$`, 'v')).not.toThrow();
  });

  it('accepts the slug grammar and refuses what it refuses', () => {
    const re = new RegExp(`^(?:${SLUG_INPUT_PATTERN})$`, 'v');
    for (const ok of ['ab', 'clinic-summary', 'a_b-c9']) expect(re.test(ok)).toBe(true);
    for (const bad of ['a', '-ab', 'ab-', 'Ab', 'a b']) expect(re.test(bad)).toBe(false);
  });
});

describe('numberRangeProblem', () => {
  const schema = { type: 'number', minimum: 0, maximum: 2 };
  it('is null inside the range and for an empty value', () => {
    expect(numberRangeProblem(schema, undefined)).toBeNull();
    expect(numberRangeProblem(schema, 0.7)).toBeNull();
    expect(numberRangeProblem(schema, 2)).toBeNull();
  });
  it('names the range when the value is outside it or not a number', () => {
    expect(numberRangeProblem(schema, 3)).toBe('Enter a value between 0 and 2.');
    expect(numberRangeProblem(schema, -1)).toBe('Enter a value between 0 and 2.');
    expect(numberRangeProblem({ type: 'integer', minimum: 1 }, 0)).toBe('Enter a value of at least 1.');
    expect(numberRangeProblem({ type: 'integer', minimum: 1 }, 1.5)).toBe('Enter a whole number.');
    expect(numberRangeProblem(schema, Number.NaN)).toBe('Enter a number.');
  });
});

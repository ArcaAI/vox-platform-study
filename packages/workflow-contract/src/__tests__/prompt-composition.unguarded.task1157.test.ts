import { describe, expect, it } from 'vitest';
import { unguardedConditionPaths } from '../prompt-composition';

describe('TASK-1157 unguardedConditionPaths', () => {
  it('reports a path read with no has() guard', () => {
    expect(unguardedConditionPaths('context.visitType == "new-visit"')).toEqual(['context.visitType']);
  });

  it('accepts a guarded path, including the live same-day condition', () => {
    expect(unguardedConditionPaths('has(trigger.context.same_day_prequel) && trigger.context.same_day_prequel == true')).toEqual([]);
  });

  it('does not treat a guard on a parent as covering a missing child', () => {
    expect(unguardedConditionPaths('has(context.patient) && context.patient.age > 65')).toEqual(['context.patient.age']);
  });

  it('treats a deeper guard as covering its parents', () => {
    expect(unguardedConditionPaths('has(context.patient.age) && context.patient == null')).toEqual([]);
  });

  it('names the field, never the method called on it', () => {
    expect(unguardedConditionPaths("context.name.startsWith('b')")).toEqual(['context.name']);
  });

  it('accepts a space before the guard parenthesis', () => {
    expect(unguardedConditionPaths('has (context.a) && context.a == 1')).toEqual([]);
  });

  it('ignores text inside string literals and bare bound names', () => {
    expect(unguardedConditionPaths("ward == 'context.ward'")).toEqual([]);
  });

  it('reports each unguarded path once', () => {
    expect(unguardedConditionPaths('context.a == 1 || context.a == 2 || input.b == 3')).toEqual(['context.a', 'input.b']);
  });
});

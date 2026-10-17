import { describe, expect, it } from 'vitest';

import {
  LATENCY_DEFAULT_SECTION_OUTPUT_TOKENS,
  LATENCY_MIN_SECTIONS,
  balancedContiguousGroups,
  planNoteBudget,
  type BudgetPlanInput,
  type NoteBudgetSettings,
} from '../note-budget-planner';
import { notePlanV1Schema } from '../note-plan.types';

/**
 * TASK-1069 S4 — latency-mode grouping. Behind `notePlan.parallel.enabled` (default OFF), a note
 * with many sections is written as 2–3 parallel contiguous section groups, balanced by estimated
 * output, when the KV budget holds every group's prompt + output at once. Otherwise single pass.
 */

const SETTINGS: NoteBudgetSettings = {
  singlePassRatio: 0.6,
  safetyTokens: 512,
  outputTokensPerSection: 384,
  outputOverheadTokens: 256,
  maxCallOutputTokens: 6144,
  maxSectionGroups: 10,
};

const TWELVE = Array.from({ length: 12 }, (_, i) => ({ key: `s${i + 1}`, title: `Section ${i + 1}` }));

function input(overrides: Partial<BudgetPlanInput> = {}, parallel?: NoteBudgetSettings['parallel']): BudgetPlanInput {
  return {
    contextWindow: 32768,
    settings: { ...SETTINGS, ...(parallel ? { parallel } : {}) },
    systemTokens: 1000,
    fixed: { tokens: 4000, blocks: 3 },
    priorEncounters: [],
    sections: TWELVE,
    directive: (sectionKeys, _titles, kind) => ({ text: `${kind ?? 'single'}: ${sectionKeys.join(', ')}`, tokens: 20 }),
    tokenizer: { mode: 'exact', id: 'lm-studio:gemma-4-e2b-it-qat' },
    ...overrides,
  };
}

const ON = { enabled: true, maxGroups: 3, kvBudgetTokens: 32768 };

describe('balancedContiguousGroups (linear partition)', () => {
  it('splits uniform weights into equal contiguous groups in order', () => {
    expect(balancedContiguousGroups([1, 1, 1, 1, 1, 1], 3)).toEqual([
      [0, 1],
      [2, 3],
      [4, 5],
    ]);
  });

  it('minimises the heaviest group: one dominant section gets a group of its own', () => {
    expect(balancedContiguousGroups([600, 60, 60, 60, 60, 60, 60, 60, 60], 2)).toEqual([[0], [1, 2, 3, 4, 5, 6, 7, 8]]);
  });

  it('never makes more groups than sections', () => {
    expect(balancedContiguousGroups([5, 5], 3)).toEqual([[0], [1]]);
  });
});

describe('planNoteBudget — latency-mode grouping', () => {
  it('stays single pass when the platform switch is off (the default)', () => {
    const plan = planNoteBudget(input());
    if (!plan.ok) throw new Error(plan.reason);
    expect(plan.calls).toHaveLength(1);
    expect(plan.budget.parallel).toBeUndefined();
    expect(plan.budget.strategy).toBe('single_pass');
  });

  it('writes a twelve-section note as three parallel groups of four when enabled and the KV budget fits', () => {
    const plan = planNoteBudget(input({}, ON));
    if (!plan.ok) throw new Error(plan.reason);
    expect(plan.calls.map((c) => c.callId)).toEqual(['g1', 'g2', 'g3']);
    expect(plan.calls.map((c) => c.sectionKeys)).toEqual([
      ['s1', 's2', 's3', 's4'],
      ['s5', 's6', 's7', 's8'],
      ['s9', 's10', 's11', 's12'],
    ]);
    // Every group is told it is one of several.
    expect(plan.calls.every((c) => c.directive.startsWith('latency: '))).toBe(true);
    // max(1024, 4 x 384 + 256) per group
    expect(plan.calls.every((c) => c.maxTokens === 1792)).toBe(true);
    expect(plan.budget.strategy).toBe('section_groups');
    const required = plan.calls.reduce((sum, c) => sum + c.promptTokens + c.maxTokens, 0);
    expect(plan.budget.parallel).toEqual({ mode: 'latency', groups: 3, maxParallel: 3, kvBudgetTokens: 32768, kvRequiredTokens: required });
  });

  it('never plans more groups than maxGroups', () => {
    const plan = planNoteBudget(input({}, { ...ON, maxGroups: 2 }));
    if (!plan.ok) throw new Error(plan.reason);
    expect(plan.calls).toHaveLength(2);
    expect(plan.budget.parallel?.groups).toBe(2);
  });

  it('drops to fewer groups when the KV budget cannot hold three prompts at once, and to single pass when not even two fit', () => {
    const free = planNoteBudget(input({}, { ...ON, maxGroups: 2, kvBudgetTokens: 1_000_000 }));
    if (!free.ok) throw new Error(free.reason);
    const twoGroups = free.calls.reduce((sum, c) => sum + c.promptTokens + c.maxTokens, 0);

    const two = planNoteBudget(input({}, { ...ON, kvBudgetTokens: twoGroups }));
    if (!two.ok) throw new Error(two.reason);
    expect(two.calls).toHaveLength(2);
    expect(two.budget.parallel?.kvRequiredTokens).toBe(twoGroups);

    const none = planNoteBudget(input({}, { ...ON, kvBudgetTokens: twoGroups - 1 }));
    if (!none.ok) throw new Error(none.reason);
    expect(none.calls).toHaveLength(1);
    expect(none.budget.parallel).toBeUndefined();
  });

  it('skips the KV check when no KV pool applies (a cloud model: kvBudgetTokens null)', () => {
    const plan = planNoteBudget(input({}, { ...ON, kvBudgetTokens: null }));
    if (!plan.ok) throw new Error(plan.reason);
    expect(plan.calls).toHaveLength(3);
    expect(plan.budget.parallel?.kvBudgetTokens).toBeNull();
  });

  it('keeps a note with few sections single pass', () => {
    const plan = planNoteBudget(input({ sections: TWELVE.slice(0, LATENCY_MIN_SECTIONS - 1) }, ON));
    if (!plan.ok) throw new Error(plan.reason);
    expect(plan.calls).toHaveLength(1);
  });

  it('keeps a note with little expected output single pass', () => {
    const plan = planNoteBudget(input({ sectionWeights: TWELVE.map(() => 10) }, ON));
    if (!plan.ok) throw new Error(plan.reason);
    expect(plan.calls).toHaveLength(1);
  });

  it('balances the groups by estimated output, contiguously', () => {
    const weights = TWELVE.map((_, i) => (i === 0 ? 900 : LATENCY_DEFAULT_SECTION_OUTPUT_TOKENS));
    const plan = planNoteBudget(input({ sectionWeights: weights }, { ...ON, maxGroups: 2 }));
    if (!plan.ok) throw new Error(plan.reason);
    expect(plan.calls.map((c) => c.sectionKeys)).toEqual([['s1'], TWELVE.slice(1).map((s) => s.key)]);
  });

  it('never latency-groups a section regenerate', () => {
    const plan = planNoteBudget(input({ callIdPrefix: 'r' }, ON));
    if (!plan.ok) throw new Error(plan.reason);
    expect(plan.calls).toHaveLength(1);
    expect(plan.calls[0].callId).toBe('r1');
  });

  it('leaves a plan the output ceiling already split (capacity groups) as it was', () => {
    const plan = planNoteBudget(input({ settings: { ...SETTINGS, maxCallOutputTokens: 2048, parallel: ON } }));
    if (!plan.ok) throw new Error(plan.reason);
    expect(plan.calls.length).toBeGreaterThan(1);
    expect(plan.calls.every((c) => c.directive.startsWith('groups: '))).toBe(true);
    expect(plan.budget.parallel).toBeUndefined();
  });

  it('a latency plan parses against the wire schema', () => {
    const result = planNoteBudget(input({}, ON));
    if (!result.ok) throw new Error(result.reason);
    const budget = notePlanV1Schema.shape.budget.safeParse(result.budget);
    expect(budget.success, budget.success ? '' : JSON.stringify(budget.error.issues)).toBe(true);
  });
});

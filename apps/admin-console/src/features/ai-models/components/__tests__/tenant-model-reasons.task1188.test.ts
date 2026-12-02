/**
 * TASK-1188 C-4 — the catalogue greys a model whose monthly spend cap is reached (`spend-cap-reached`); the tenant
 * catalogue says so in plain words, never as the machine code.
 */
import { describe, expect, it } from 'vitest';
import { rowStateOf } from '../tenant-models-screen';
import { TASK_REASON_TEXT } from '../tenant-model-reasons';

const base = { id: 'm-1', name: 'gpt-4o', usable: false, notInPlan: false, optedOut: false } as unknown as Parameters<typeof rowStateOf>[0];

describe('tenant catalogue reasons (TASK-1188)', () => {
  it('names a reached spend cap in plain words', () => {
    const state = rowStateOf({ ...base, unusableReason: 'spend-cap-reached' } as typeof base, false);
    expect(state.label).toBe('Spend cap reached');
    expect(state.note).toBe(TASK_REASON_TEXT['spend-cap-reached']);
    expect(state.note).toMatch(/monthly spend cap/);
    expect(state.note).not.toContain('spend-cap-reached');
  });

  it('has words for every reason the gateway can grey a row with', () => {
    for (const reason of ['spend-cap-reached', 'connection-suspended', 'engine-not-registered', 'engine-unhealthy']) {
      expect(TASK_REASON_TEXT[reason], reason).toBeTruthy();
    }
  });
});

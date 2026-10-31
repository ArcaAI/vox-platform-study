/** TASK-1114 — the inspector's PHI mask keeps run structure readable and hides values. */
import { describe, expect, it } from 'vitest';
import { maskPayload, maskText, PHI_MASK, toDisplayJson } from '../mask';

describe('maskPayload', () => {
  it('keeps model.response structure and hides free values', () => {
    const masked = maskPayload({
      seq: 9,
      type: 'model.response',
      data: { outcome: 'ok', finishReason: 'stop', ttftMs: 410, requestId: 'req_2', costEstimate: { amount: 0.004, currency: 'USD' }, text: 'Patient said X' },
    });
    expect(masked).toEqual({
      seq: 9,
      type: 'model.response',
      data: { outcome: 'ok', finishReason: 'stop', ttftMs: 410, requestId: 'req_2', costEstimate: { amount: 0.004, currency: 'USD' }, text: PHI_MASK },
    });
  });

  it('masks bound values but not their labels', () => {
    expect(maskPayload({ inputs: [{ input: 'transcript', value: 'secret', phiClass: 'PHI' }] })).toEqual({ inputs: [{ input: 'transcript', value: PHI_MASK, phiClass: 'PHI' }] });
  });

  it('reveals only on request and describes masked text by length', () => {
    expect(toDisplayJson({ value: 'secret' })).not.toContain('secret');
    expect(toDisplayJson({ value: 'secret' }, true)).toContain('secret');
    expect(maskText('abcd')).toBe(`${PHI_MASK} masked (4 chars)`);
  });
});

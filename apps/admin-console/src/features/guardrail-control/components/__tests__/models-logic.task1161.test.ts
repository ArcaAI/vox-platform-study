/** TASK-1161 — the gateway's guard selection refusals, as an admin reads them (AC-5, AC-16). */
import { describe, expect, it } from 'vitest';
import { GatewayError } from '@/shared/api';
import { loadConfirmFrom, selectionErrorMessage } from '../models-logic';

const refusal = (status: number, details: Record<string, unknown>) => new GatewayError(status, 'The raw gateway message.', undefined, details);

describe('selectionErrorMessage', () => {
  it('400 GUARD_SELECTION_THRESHOLD_BELOW_FLOOR names the threshold and floor, not the policy key', () => {
    const message = selectionErrorMessage(
      refusal(400, { code: 'GUARD_SELECTION_THRESHOLD_BELOW_FLOOR', taskKey: 'guardrail.injection', threshold: 0.1, floor: 0.4, floorKey: 'injectionFlagScoreFloor' }),
    );
    expect(message).toBe("The threshold 0.1 for guardrail.injection is under this model's flag floor of 0.4, so it would change nothing. Raise the threshold, or lower the floor first.");
  });

  it('400 GUARD_SELECTION_THRESHOLD_SHARED names both tasks', () => {
    const message = selectionErrorMessage(refusal(400, { code: 'GUARD_SELECTION_THRESHOLD_SHARED', taskKey: 'guardrail.pii', sharedWith: 'guardrail.pii.spans' }));
    expect(message).toBe('guardrail.pii and guardrail.pii.spans share one threshold on this model. Select them together at the same value.');
  });

  it('400 GUARD_SELECTION_THRESHOLD_NOT_HONOURED says what to do', () => {
    const message = selectionErrorMessage(refusal(400, { code: 'GUARD_SELECTION_THRESHOLD_NOT_HONOURED', taskKey: 'guardrail.safety', modelSlug: 'gliner', threshold: 0.2 }));
    expect(message).toBe('gliner cannot apply a threshold to guardrail.safety. Clear the threshold to run it as it is configured.');
  });

  it('any other error keeps its gateway message', () => {
    expect(selectionErrorMessage(refusal(400, { code: 'ROUTING_MODEL_TASK_MISMATCH' }))).toBe('The raw gateway message.');
    expect(selectionErrorMessage(new Error('boom'))).toBe('boom');
  });
});

describe('loadConfirmFrom', () => {
  const first = { modelSlug: 'a', sizeBytes: 1, capacityLeftBytes: 5 };

  it('takes every model of `models[]`', () => {
    const models = [first, { modelSlug: 'b', sizeBytes: null, capacityLeftBytes: null }];
    expect(loadConfirmFrom(refusal(409, { code: 'MODEL_NOT_RESIDENT', ...first, models }))).toEqual({ models });
  });

  it('a body with no `models[]` is its one model', () => {
    expect(loadConfirmFrom(refusal(409, { code: 'MODEL_NOT_RESIDENT', ...first }))).toEqual({ models: [first] });
  });

  it('another 409 is no confirm', () => {
    expect(loadConfirmFrom(refusal(409, { code: 'OVER_BUDGET' }))).toBeNull();
  });
});

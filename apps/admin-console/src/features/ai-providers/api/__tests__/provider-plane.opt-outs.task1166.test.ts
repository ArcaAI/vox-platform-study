/** TASK-1166 (OD-11) — W2's `GET admin/ai-models/opt-outs` rows: only `optedOut: true` rows are switched off. */
import { describe, expect, it } from 'vitest';
import { normaliseOptOuts } from '../provider-plane';

describe('normaliseOptOuts', () => {
  it('keeps only targets that are switched off now', () => {
    const result = normaliseOptOuts([
      { id: 'o-1', tenantId: 't', modelId: 'm-off', connectionId: null, optedOut: true, updatedAt: null },
      { id: 'o-2', tenantId: 't', modelId: null, connectionId: 'c-off', optedOut: true, updatedAt: null },
      { id: 'o-3', tenantId: 't', modelId: null, connectionId: 'c-back-on', optedOut: false, updatedAt: null },
    ]);
    expect([...result.modelIds]).toEqual(['m-off']);
    expect([...result.connectionIds]).toEqual(['c-off']);
  });

  it('reads an empty or unexpected body as nothing switched off', () => {
    expect(normaliseOptOuts(null).connectionIds.size).toBe(0);
    expect(normaliseOptOuts({}).modelIds.size).toBe(0);
  });
});

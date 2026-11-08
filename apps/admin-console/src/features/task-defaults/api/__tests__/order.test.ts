/**
 * TASK-1166 OD-5 — a tier's task default is every enabled, active routing row ordered by `priority`
 * (lower serves first), at most three. Saving an edited order rewrites rows, because `priority` is
 * only writable on a DRAFT.
 */
import { describe, expect, it } from 'vitest';

import { chainOf, planOrderChange } from '../order';
import type { RoutingRow } from '../types';

function row(over: Partial<RoutingRow> & { id: string }): RoutingRow {
  return {
    tenantId: 'sys',
    taskKey: 'text.generation',
    displayName: null,
    providerConnectionId: null,
    modelId: null,
    isDefault: false,
    enabled: true,
    status: 'ACTIVE',
    priority: 0,
    policyVersion: 1,
    version: 1,
    resourceStatus: 'ENABLED',
    ...over,
  };
}

describe('chainOf', () => {
  it('keeps only active, enabled, undeleted rows of the task, ordered by priority', () => {
    const rows = [
      row({ id: 'b', modelId: 'm-b', priority: 1 }),
      row({ id: 'a', modelId: 'm-a', priority: 0, isDefault: true }),
      row({ id: 'draft', modelId: 'm-d', status: 'DRAFT' }),
      row({ id: 'off', modelId: 'm-o', enabled: false }),
      row({ id: 'gone', modelId: 'm-g', resourceStatus: 'DELETED' }),
      row({ id: 'other', modelId: 'm-x', taskKey: 'stt.transcribe' }),
    ];
    expect(chainOf(rows, 'text.generation').map((r) => r.id)).toEqual(['a', 'b']);
  });

  it('puts the elected default first on equal priority and caps the chain at three', () => {
    const rows = [
      row({ id: '1', modelId: 'm1' }),
      row({ id: '2', modelId: 'm2', isDefault: true }),
      row({ id: '3', modelId: 'm3' }),
      row({ id: '4', modelId: 'm4' }),
    ];
    const chain = chainOf(rows, 'text.generation');
    expect(chain).toHaveLength(3);
    expect(chain[0]?.id).toBe('2');
  });
});

describe('planOrderChange', () => {
  const A = { modelId: 'm-a', providerConnectionId: 'c-1', label: 'A' };
  const B = { modelId: 'm-b', providerConnectionId: 'c-2', label: 'B' };
  const C = { modelId: 'm-c', providerConnectionId: null, label: 'C' };

  it('is empty when the order is unchanged and the first row is already elected', () => {
    const chain = [
      row({ id: 'a', modelId: 'm-a', providerConnectionId: 'c-1', priority: 0, isDefault: true }),
      row({ id: 'b', modelId: 'm-b', providerConnectionId: 'c-2', priority: 1 }),
    ];
    expect(planOrderChange(chain, [A, B])).toEqual({ creates: [], deletes: [], elect: null });
  });

  it('rewrites both rows when two swap places, and elects the new first', () => {
    const chain = [
      row({ id: 'a', modelId: 'm-a', providerConnectionId: 'c-1', priority: 0, isDefault: true }),
      row({ id: 'b', modelId: 'm-b', providerConnectionId: 'c-2', priority: 1 }),
    ];
    const plan = planOrderChange(chain, [B, A]);
    expect(plan.creates).toEqual([
      { candidate: B, priority: 0 },
      { candidate: A, priority: 1 },
    ]);
    expect(plan.deletes.sort()).toEqual(['a', 'b']);
    expect(plan.elect).toEqual({ createdIndex: 0 });
  });

  it('adds a new fallback without touching the rows before it', () => {
    const chain = [row({ id: 'a', modelId: 'm-a', providerConnectionId: 'c-1', priority: 0, isDefault: true })];
    const plan = planOrderChange(chain, [A, C]);
    expect(plan.creates).toEqual([{ candidate: C, priority: 1 }]);
    expect(plan.deletes).toEqual([]);
    expect(plan.elect).toBeNull();
  });

  it('removes a row that left the list', () => {
    const chain = [
      row({ id: 'a', modelId: 'm-a', providerConnectionId: 'c-1', priority: 0, isDefault: true }),
      row({ id: 'b', modelId: 'm-b', providerConnectionId: 'c-2', priority: 1 }),
    ];
    expect(planOrderChange(chain, [A])).toEqual({ creates: [], deletes: ['b'], elect: null });
  });

  it('elects an existing first row that is not yet the default', () => {
    const chain = [row({ id: 'a', modelId: 'm-a', providerConnectionId: 'c-1', priority: 0, isDefault: false })];
    expect(planOrderChange(chain, [A]).elect).toEqual({ rowId: 'a' });
  });

  it('refuses more than three entries', () => {
    expect(() => planOrderChange([], [A, B, C, { modelId: 'm-d', providerConnectionId: null, label: 'D' }])).toThrow(/three/i);
  });
});

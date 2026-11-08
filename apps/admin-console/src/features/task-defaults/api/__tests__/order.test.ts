/**
 * TASK-1166 OD-5 — a tier's task default is every enabled, active routing row ordered by `priority`
 * (lower serves first), at most three. Saving an edited order is one atomic replace on the gateway
 * (`PUT admin/routing-policies/tasks/:taskKey/defaults`).
 */
import { describe, expect, it } from 'vitest';

import { chainOf } from '../order';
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

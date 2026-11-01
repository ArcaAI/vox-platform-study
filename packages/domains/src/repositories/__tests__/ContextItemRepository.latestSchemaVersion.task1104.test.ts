import { describe, expect, it, vi } from 'vitest';
import 'reflect-metadata';
import { ContextItemRepository } from '../generated/core/ContextItemRepository';

function make(delegate: Record<string, unknown>) {
  return new ContextItemRepository({ getDatabaseService: () => ({ contextItem: delegate }) } as never);
}

describe('ContextItemRepository.findLatestContextSchemaVersionId (TASK-1104)', () => {
  it('reads the newest ENABLED item that carries a schema version, tenant-scoped', async () => {
    const findFirst = vi.fn().mockResolvedValue({ contextSchemaVersionId: 'v7' });
    expect(await make({ findFirst }).findLatestContextSchemaVersionId('c1', 't1')).toBe('v7');
    const arg = findFirst.mock.calls[0][0];
    expect(arg.where).toMatchObject({ consultationId: 'c1', tenantId: 't1', contextSchemaVersionId: { not: null }, resourceStatus: 'ENABLED' });
    expect(arg.orderBy).toEqual([{ createdAt: 'desc' }, { id: 'desc' }]);
  });

  it('answers null when no item carries one', async () => {
    expect(await make({ findFirst: vi.fn().mockResolvedValue(null) }).findLatestContextSchemaVersionId('c1', 't1')).toBeNull();
  });

  it('answers null (not a throw) when the read fails', async () => {
    expect(await make({ findFirst: vi.fn().mockRejectedValue(new Error('db')) }).findLatestContextSchemaVersionId('c1', 't1')).toBeNull();
  });
});

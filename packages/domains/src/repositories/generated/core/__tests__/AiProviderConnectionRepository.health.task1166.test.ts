/**
 * TASK-1166 (F-1) — health is machine-written state. Writing it must not move the admin `_version`
 * (an open edit form would then 412 on an unrelated save) nor `updatedAt` (a health pass is not an
 * edit). Prisma's `@updatedAt` is stamped by the client on every typed `update`, so the health write
 * is one parameterised UPDATE of the three health columns, nothing else.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it, vi } from 'vitest';
import { AiProviderConnectionRepository } from '../AiProviderConnectionRepository';

const HEALTH = {
  healthStatus: 'HEALTHY',
  healthCheckedAt: new Date('2026-11-08T12:00:00.000Z'),
  healthDetail: { errorClass: null, httpStatus: null },
};

function makeRepo() {
  const extended = { $executeRaw: vi.fn(async () => 1), aiProviderConnection: { update: vi.fn() } };
  const repo = new AiProviderConnectionRepository({ getDatabaseService: () => extended } as any);
  const tx = { $executeRaw: vi.fn(async () => 1), aiProviderConnection: { update: vi.fn() } };
  return { repo, extended, tx };
}

const sqlOf = (mock: ReturnType<typeof vi.fn>) => {
  const query = (mock.mock.calls[0] as any[])[0];
  return { text: (query.strings as string[]).join('?'), values: query.values as unknown[] };
};

describe('AiProviderConnectionRepository.writeHealth (TASK-1166 F-1)', () => {
  it('writes exactly the three health columns, by id, as bound parameters', async () => {
    const { repo, tx } = makeRepo();

    const count = await repo.writeHealth('conn-1', HEALTH, tx);

    expect(count).toBe(1);
    const { text, values } = sqlOf(tx.$executeRaw);
    expect(text).toMatch(/UPDATE\s+"core"\."AiProviderConnection"/);
    expect(text).toContain('"healthStatus"');
    expect(text).toContain('"healthCheckedAt"');
    expect(text).toContain('"healthDetail"');
    expect(text).toMatch(/WHERE\s+"id"\s*=/);
    expect(values).toEqual(['HEALTHY', '2026-11-08T12:00:00.000Z', JSON.stringify(HEALTH.healthDetail), 'conn-1']);
  });

  it('touches neither `_version` nor `updatedAt`, and never goes through the typed update', async () => {
    const { repo, tx } = makeRepo();
    await repo.writeHealth('conn-1', HEALTH, tx);

    const { text } = sqlOf(tx.$executeRaw);
    expect(text).not.toContain('_version');
    expect(text).not.toContain('updatedAt');
    expect(text).not.toContain('updatedBy');
    expect(tx.aiProviderConnection.update).not.toHaveBeenCalled();
  });

  it('uses the extended client when no client is passed', async () => {
    const { repo, extended } = makeRepo();
    await repo.writeHealth('conn-1', HEALTH);
    expect(extended.$executeRaw).toHaveBeenCalledTimes(1);
  });
});

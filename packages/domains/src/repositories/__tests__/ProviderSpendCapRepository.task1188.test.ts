/**
 * TASK-1188 C-4 — the spend-cap repository's two hand-written reads/writes: the guarded notice claim
 * (once per cap per threshold per month, no version bump) and the by-key lookup a re-create uses.
 */
import { describe, expect, it, vi } from 'vitest';
import { ProviderSpendCapRepository } from '../generated/core/ProviderSpendCapRepository';

function make(rows: unknown[] = [], updated = 1) {
  const delegate = {
    updateMany: vi.fn(async () => ({ count: updated })),
    findMany: vi.fn(async () => rows),
  };
  const uow = { getDatabaseService: () => ({ providerSpendCap: delegate }) };
  return { repo: new ProviderSpendCapRepository(uow as never), delegate };
}

describe('TASK-1188 C-4 ProviderSpendCapRepository.claimNotice', () => {
  it('records the threshold only where nothing at or above it is recorded for the period, without a version bump', async () => {
    const { repo, delegate } = make();
    await expect(repo.claimNotice('cap-1', '2026-11', 80)).resolves.toBe(true);
    const args = (delegate.updateMany.mock.calls[0] as unknown as [{ where: Record<string, unknown>; data: Record<string, unknown> }])[0];
    expect(args.where.id).toBe('cap-1');
    expect(args.where.OR).toEqual([
      { lastNotifiedPeriod: null },
      { lastNotifiedPeriod: { not: '2026-11' } },
      { lastNotifiedPct: null },
      { lastNotifiedPct: { lt: 80 } },
    ]);
    expect(args.data).toEqual({ lastNotifiedPct: 80, lastNotifiedPeriod: '2026-11' });
    expect(args.data).not.toHaveProperty('version');
  });

  it('a lost race (nothing updated) answers false', async () => {
    const { repo } = make([], 0);
    await expect(repo.claimNotice('cap-1', '2026-11', 100)).resolves.toBe(false);
  });
});

describe('TASK-1188 C-4 ProviderSpendCapRepository.findByKey', () => {
  const row = (over: Record<string, unknown>) => ({
    id: 'c',
    tenantId: 't',
    service: 'llm',
    provider: 'azure',
    connectionId: null,
    monthlyCapMicros: 1n,
    notifyAtPct: [80, 100],
    resourceStatus: 'ENABLED',
    ...over,
  });

  it('prefers the live row and filters the null connection as the provider-wide key', async () => {
    const { repo, delegate } = make([row({ id: 'gone', resourceStatus: 'DELETED' }), row({ id: 'live' })]);
    const found = await repo.findByKey('t', 'llm', 'azure', null);
    expect(found?.id).toBe('live');
    const where = (delegate.findMany.mock.calls[0] as unknown as [{ where: Record<string, unknown> }])[0].where;
    expect(where).toMatchObject({ tenantId: 't', service: 'llm', provider: 'azure', connectionId: null });
  });

  it('falls back to a soft-deleted row (it still owns the unique key), or null', async () => {
    await expect(make([row({ id: 'gone', resourceStatus: 'DELETED' })]).repo.findByKey('t', 'llm', 'azure', null)).resolves.toMatchObject({
      id: 'gone',
    });
    await expect(make([]).repo.findByKey('t', 'llm', 'azure', null)).resolves.toBeNull();
  });
});

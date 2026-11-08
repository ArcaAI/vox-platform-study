/**
 * TASK-1166 (D-2, OD-10) — a SUSPENDED endpoint is invisible to every inference read, but its OWNER's
 * admin reads (list / GET / PUT / DELETE) must still see it, or a tenant editing its suspended row would
 * be shown a placeholder and its PUT would try to INSERT over the unique (tenant, service, slug) index.
 *
 * The finders therefore default to ENABLED (unchanged for every existing caller) and widen to
 * ENABLED + SUSPENDED only when asked with `{ includeSuspended: true }` — on both lanes.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it, vi } from 'vitest';
import { AiProviderConnectionRepository } from '../AiProviderConnectionRepository';

const LIVE = { in: ['ENABLED', 'SUSPENDED'] };

function makeRepo() {
  const delegate = { findFirst: vi.fn(async () => null), findMany: vi.fn(async () => []) };
  const unitOfWork = { getDatabaseService: () => ({ aiProviderConnection: delegate }) };
  const repo = new AiProviderConnectionRepository(unitOfWork as any);
  const tx = { aiProviderConnection: { findFirst: vi.fn(async () => null), findMany: vi.fn(async () => []) } };
  return { repo, delegate, tx };
}

const statusOf = (mock: ReturnType<typeof vi.fn>) => (mock.mock.calls[0] as any[])[0].where.resourceStatus;

describe('AiProviderConnectionRepository — SUSPENDED rows (TASK-1166)', () => {
  it('findByTenantServiceSlug stays ENABLED-only by default, on both lanes', async () => {
    const { repo, delegate, tx } = makeRepo();
    await repo.findByTenantServiceSlug('llm', 'gpu', 't1');
    await repo.findByTenantServiceSlug('llm', 'gpu', 't1', tx);
    expect(statusOf(delegate.findFirst)).toBe('ENABLED');
    expect(statusOf(tx.aiProviderConnection.findFirst)).toBe('ENABLED');
  });

  it('findByTenantServiceSlug sees SUSPENDED rows when asked', async () => {
    const { repo, delegate, tx } = makeRepo();
    await repo.findByTenantServiceSlug('llm', 'gpu', 't1', undefined, { includeSuspended: true });
    await repo.findByTenantServiceSlug('llm', 'gpu', 't1', tx, { includeSuspended: true });
    expect(statusOf(delegate.findFirst)).toEqual(LIVE);
    expect(statusOf(tx.aiProviderConnection.findFirst)).toEqual(LIVE);
  });

  it('findByTenantIdAndService (the admin list) widens only when asked', async () => {
    const { repo, tx } = makeRepo();
    await repo.findByTenantIdAndService('llm', 't1', tx);
    await repo.findByTenantIdAndService('llm', 't1', tx, { includeSuspended: true });
    expect((tx.aiProviderConnection.findMany.mock.calls[0] as any[])[0].where.resourceStatus).toBe('ENABLED');
    expect((tx.aiProviderConnection.findMany.mock.calls[1] as any[])[0].where.resourceStatus).toEqual(LIVE);
  });

  it('findDefaultByTenantServiceProvider widens only when asked (a suspended default still holds the default slot)', async () => {
    const { repo, tx } = makeRepo();
    await repo.findDefaultByTenantServiceProvider('llm', 'openai', 't1', tx);
    await repo.findDefaultByTenantServiceProvider('llm', 'openai', 't1', tx, { includeSuspended: true });
    expect((tx.aiProviderConnection.findFirst.mock.calls[0] as any[])[0].where.resourceStatus).toBe('ENABLED');
    expect((tx.aiProviderConnection.findFirst.mock.calls[1] as any[])[0].where.resourceStatus).toEqual(LIVE);
  });

  it('findAllByTenantServiceProvider widens only when asked (a suspended sibling still counts)', async () => {
    const { repo, tx } = makeRepo();
    await repo.findAllByTenantServiceProvider('llm', 'openai', 't1', tx);
    await repo.findAllByTenantServiceProvider('llm', 'openai', 't1', tx, { includeSuspended: true });
    expect((tx.aiProviderConnection.findMany.mock.calls[0] as any[])[0].where.resourceStatus).toBe('ENABLED');
    expect((tx.aiProviderConnection.findMany.mock.calls[1] as any[])[0].where.resourceStatus).toEqual(LIVE);
  });
});

/**
 * TASK-1188 (Phase 2 leftover, lane 3d-ledger) — `withDefaultFlip` joins the caller's transaction.
 *
 * Electing a new default clears the previous one first (the unique `(tenantId, service,
 * defaultForProvider)` index forces the order). On an OUTER lane — an engine registration creating
 * its connection inside the engine transaction (C-1) — the flip opened its OWN transaction, so the
 * clear and the new row committed outside the caller's: a rolled-back registration still left the
 * previous default cleared. On a lane the flip now writes on that lane and opens nothing; without a
 * lane it still opens one, so the two writes stay atomic.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AiProviderConnectionFactory, SYSTEM_TENANT_ID } from '@arcaai/domains';
import { AiProviderConnectionService } from '../ai-provider-connection.service';

const TENANT = 'aaaaaaaa-0000-0000-0000-000000000001';
const LANE = { outer: 'tx' } as const;

function makeService(opts: { tenant?: string; roles?: string[]; rows?: any[] } = {}) {
  const rows: any[] = opts.rows ?? [];
  const repo = {
    findByTenantServiceSlug: vi.fn(
      async (service: string, slug: string, tenantId: string) =>
        rows.find((r) => r.service === service && r.slug === slug && r.tenantId === tenantId) ?? null,
    ),
    findDeletedByTenantServiceSlug: vi.fn(async () => null),
    findDefaultByTenantServiceProvider: vi.fn(
      async (service: string, provider: string, tenantId: string) =>
        rows.find((r) => r.service === service && r.provider === provider && r.tenantId === tenantId && r.isDefault) ?? null,
    ),
    findAllByTenantServiceProvider: vi.fn(async (service: string, provider: string, tenantId: string) =>
      rows.filter((r) => r.service === service && r.provider === provider && r.tenantId === tenantId),
    ),
    findByTenantIdAndService: vi.fn(async (service: string, tenantId: string) =>
      rows.filter((r) => r.service === service && r.tenantId === tenantId),
    ),
    create: vi.fn(async (entity: any) => {
      rows.push(entity);
      return entity;
    }),
    updateWithVersion: vi.fn(async (_id: string, entity: any) => entity),
  };
  const tenant = opts.tenant ?? SYSTEM_TENANT_ID;
  const roles = opts.roles ?? (tenant === SYSTEM_TENANT_ID ? ['SUPER_ADMIN'] : ['TENANT_ADMIN']);
  const cls = { get: vi.fn((k: string) => (k === 'tenantId' ? tenant : k === 'user' ? { id: 'admin-1', roles } : undefined)) };
  const $transaction = vi.fn(async (fn: any) => fn({ inner: 'own-tx' }));
  const emitter = { emit: vi.fn() };
  const svc = new AiProviderConnectionService(
    repo as any,
    { baseClient: { $transaction } } as any,
    emitter as any,
    cls as any,
    { encrypt: vi.fn(async () => 'vault:v1:x'), decrypt: vi.fn(async () => Buffer.from('k')), supportsTransit: vi.fn(() => true) } as any,
    { isFeatureEnabled: vi.fn(async () => false), assertQuantityQuota: vi.fn() } as any,
    { findAll: vi.fn(async () => []) } as any,
    undefined,
    { getValueFromCache: vi.fn(() => null), getTenantValueFromCache: vi.fn(() => null) } as any,
  );
  return { svc, repo, $transaction, rows, emitter };
}

const engineConnection = {
  provider: 'openai-compatible',
  providerType: 'lm-studio',
  baseUrl: 'http://hope-lmstudio-2.hope.svc.cluster.local:1234/v1',
  enabled: true,
  extraJson: { authMode: 'none' },
};

const previousDefault = () =>
  AiProviderConnectionFactory.CreateAiProviderConnection({
    tenantId: SYSTEM_TENANT_ID,
    service: 'llm',
    slug: 'lmstudio-gpu-1',
    provider: 'openai-compatible',
    providerType: 'lm-studio',
    baseUrl: 'http://hope-lmstudio-1.hope.svc.cluster.local:1234/v1',
    enabled: true,
    defaultForProvider: 'openai-compatible',
    extraJson: { authMode: 'none' },
  } as any);

beforeEach(() => vi.clearAllMocks());

describe('withDefaultFlip on a caller lane (TASK-1188)', () => {
  it('clears the previous default and writes the new row on the caller lane, opening no transaction', async () => {
    const existing = previousDefault();
    const { svc, repo, $transaction } = makeService({ rows: [existing] });

    await svc.upsertRow('llm', 'lmstudio-gpu-2', { ...engineConnection, isDefault: true } as any, SYSTEM_TENANT_ID, 0, LANE);

    expect($transaction).not.toHaveBeenCalled();
    expect(repo.updateWithVersion).toHaveBeenCalledWith(existing.id, expect.anything(), expect.any(Number), LANE);
    expect(repo.create).toHaveBeenCalledWith(expect.anything(), LANE);
  });

  it('without a lane the flip still runs in ONE transaction of its own', async () => {
    const existing = previousDefault();
    const { svc, repo, $transaction } = makeService({ rows: [existing] });

    await svc.upsertRow('llm', 'lmstudio-gpu-2', { ...engineConnection, isDefault: true } as any, SYSTEM_TENANT_ID, 0);

    expect($transaction).toHaveBeenCalledTimes(1);
    expect(repo.updateWithVersion).toHaveBeenCalledWith(existing.id, expect.anything(), expect.any(Number), { inner: 'own-tx' });
    expect(repo.create).toHaveBeenCalledWith(expect.anything(), { inner: 'own-tx' });
  });
});

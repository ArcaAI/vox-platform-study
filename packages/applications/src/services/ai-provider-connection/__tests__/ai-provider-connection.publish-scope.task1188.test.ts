/**
 * TASK-1188 C-3 — a platform admin reading the SYSTEM tier sees each connection's publish list
 * (`limitedToTenants`), so the console can say who a built-in provider is published to. The list
 * names OTHER tenants, so no tenant-facing read ever carries it.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it, vi } from 'vitest';
import { AiProviderConnectionFactory, SYSTEM_TENANT_ID } from '@arcaai/domains';
import { AiProviderConnectionService } from '../ai-provider-connection.service';
import { withTask958Lookups } from './task958-repo-lookups';

const TENANT = 'tenant-abc';
const SECRET_URL = 'http://hope-vllm.internal:8000/v1';

function row(overrides: Record<string, unknown> = {}) {
  return AiProviderConnectionFactory.CreateAiProviderConnection({
    tenantId: SYSTEM_TENANT_ID,
    service: 'llm',
    provider: 'vllm',
    baseUrl: SECRET_URL,
    enabled: true,
    extraJson: { modelPath: '/models/internal-weights' },
    maxConcurrent: 8,
    rpmLimit: 600,
    ...overrides,
  } as never);
}

function makeService(rows: Record<string, ReturnType<typeof row>>, roles: string[] = []) {
  const repo = withTask958Lookups({
    findByTenantIdAndService: vi.fn(async (service: string, tenantId: string) =>
      Object.entries(rows)
        .filter(([key]) => key.startsWith(`${tenantId}:${service}:`))
        .map(([, value]) => value),
    ),
    findByTenantServiceProvider: vi.fn(async (service: string, provider: string, tenantId: string) => rows[`${tenantId}:${service}:${provider}`] ?? null),
    create: vi.fn(),
    updateWithVersion: vi.fn(),
    softDelete: vi.fn(),
  });
  const cls = { get: vi.fn((k: string) => (k === 'user' ? { id: 'u1', roles } : k === 'tenantId' ? TENANT : undefined)) };
  const svc = new AiProviderConnectionService(
    repo as any,
    { baseClient: {} } as any,
    { emit: vi.fn() } as any,
    cls as any,
    { encrypt: vi.fn(), decrypt: vi.fn(), supportsTransit: vi.fn(() => true), getSecretOptional: vi.fn() } as any,
    { isFeatureEnabled: vi.fn(async () => true), assertQuantityQuota: vi.fn() } as any,
    undefined,
    undefined,
    { getValueWithDefault: vi.fn((_key: string, fallback: unknown) => fallback) } as any,
  );
  return { svc, repo };
}

const systemKey = (service: string, provider: string) => `${SYSTEM_TENANT_ID}:${service}:${provider}`;

describe('SYSTEM connection reads carry limitedToTenants for a platform admin only (C-3)', () => {
  const published = () => row({ limitedToTenants: ['t-1', 't-2'] });

  it('the SYSTEM list and single-row read carry the publish list', async () => {
    const { svc } = makeService({ [systemKey('llm', 'vllm')]: published() }, ['SUPER_ADMIN']);

    const list = await svc.list('llm', SYSTEM_TENANT_ID);
    expect(list.find((r) => r.provider === 'vllm')?.limitedToTenants).toEqual(['t-1', 't-2']);

    const one = await svc.getRow('llm', 'vllm', SYSTEM_TENANT_ID);
    expect(one.limitedToTenants).toEqual(['t-1', 't-2']);
  });

  it('an unrestricted SYSTEM row reads as an empty list (= every tenant)', async () => {
    const { svc } = makeService({ [systemKey('llm', 'vllm')]: row() }, ['SUPER_ADMIN']);
    expect((await svc.list('llm', SYSTEM_TENANT_ID))[0].limitedToTenants).toEqual([]);
  });

  it('a tenant list never carries the publish list of a built-in', async () => {
    const { svc } = makeService({ [systemKey('llm', 'vllm')]: published() });
    const res = await svc.list('llm', TENANT);
    for (const r of res) expect(r.limitedToTenants).toBeUndefined();
  });
});

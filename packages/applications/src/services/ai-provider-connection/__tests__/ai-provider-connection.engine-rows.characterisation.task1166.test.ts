/**
 * TASK-1166 AC-A7 — CHARACTERISATION, written before the SYSTEM `openai-compatible` change.
 *
 * OD-2 keeps the engine rows (`vllm`, `lm-studio`, `lmstudio`, `ollama`, `llama-cpp`) as they are.
 * This file pins how they behave today so the new SYSTEM sibling rows cannot change them: their class,
 * who may write them, how they resolve for a tenant, and how a tenant sees them.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it, vi } from 'vitest';
import { ForbiddenException } from '@nestjs/common';
import { AiProviderConnectionFactory, SYSTEM_TENANT_ID } from '@arcaai/domains';
import { AiProviderConnectionService } from '../ai-provider-connection.service';
import { isTenantVisibleBuiltIn, mayTenantHold, providerClassOf } from '../constants';
import { withTask958Lookups } from './task958-repo-lookups';

const TENANT = 'tenant-abc';
const ENGINES = ['vllm', 'lm-studio', 'lmstudio', 'ollama', 'llama-cpp'] as const;

function row(overrides: Record<string, unknown> = {}) {
  return AiProviderConnectionFactory.CreateAiProviderConnection({
    tenantId: SYSTEM_TENANT_ID,
    service: 'llm',
    provider: 'vllm',
    baseUrl: 'http://hope-vllm.internal:8000/v1',
    enabled: true,
    ...overrides,
  } as never);
}

function makeService(rows: Record<string, ReturnType<typeof row>>, opts: { roles?: string[]; tenant?: string } = {}) {
  const tenant = opts.tenant ?? TENANT;
  const repo = withTask958Lookups({
    findByTenantIdAndService: vi.fn(async (service: string, tenantId: string) =>
      Object.entries(rows)
        .filter(([key]) => key.startsWith(`${tenantId}:${service}:`))
        .map(([, value]) => value),
    ),
    findByTenantServiceProvider: vi.fn(async (service: string, provider: string, tenantId: string) => rows[`${tenantId}:${service}:${provider}`] ?? null),
    create: vi.fn(async (entity: any) => entity),
    updateWithVersion: vi.fn(async (_id: string, entity: any) => entity),
    softDelete: vi.fn(),
  });
  const cls = { get: vi.fn((k: string) => (k === 'user' ? { id: 'u1', roles: opts.roles ?? [] } : k === 'tenantId' ? tenant : undefined)) };
  const svc = new AiProviderConnectionService(
    repo as any,
    { baseClient: { $transaction: vi.fn(async (fn: any) => fn({})) } } as any,
    { emit: vi.fn() } as any,
    cls as any,
    { encrypt: vi.fn(async () => 'vault:v1:x'), decrypt: vi.fn(), supportsTransit: vi.fn(() => true), getSecretOptional: vi.fn() } as any,
    { isFeatureEnabled: vi.fn(async () => true), assertQuantityQuota: vi.fn() } as any,
    undefined,
    undefined,
    { getValueWithDefault: vi.fn((_key: string, fallback: unknown) => fallback) } as any,
  );
  return { svc, repo };
}

const systemKey = (service: string, provider: string) => `${SYSTEM_TENANT_ID}:${service}:${provider}`;

describe('AC-A7 characterisation — the engine rows', () => {
  it.each(ENGINES)('%s is engine-served on SYSTEM, a tenant-visible built-in, and not tenant-holdable', (engine) => {
    expect(providerClassOf('llm', engine, { tenantId: SYSTEM_TENANT_ID })).toBe('engine-served');
    expect(isTenantVisibleBuiltIn('llm', engine)).toBe(true);
    expect(mayTenantHold('llm', engine)).toBe(false);
  });

  it.each(ENGINES)('a super admin saves the SYSTEM %s row named after its provider, as the default', async (engine) => {
    const { svc, repo } = makeService({}, { roles: ['SUPER_ADMIN'], tenant: SYSTEM_TENANT_ID });
    const res = await svc.upsertRow('llm', engine, { baseUrl: 'http://engine.internal/v1', enabled: false, expectedVersion: 0 } as any, SYSTEM_TENANT_ID);
    expect(repo.create).toHaveBeenCalledTimes(1);
    expect(res).toMatchObject({ provider: engine, slug: engine, isDefault: true, baseUrl: 'http://engine.internal/v1' });
  });

  it.each(ENGINES)('a tenant admin may not write %s (403)', async (engine) => {
    const { svc, repo } = makeService({}, { roles: ['TENANT_ADMIN'] });
    await expect(svc.upsertRow('llm', engine, { baseUrl: 'https://x.example.com/v1', expectedVersion: 0 } as any, TENANT)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(repo.create).not.toHaveBeenCalled();
  });

  it.each(ENGINES)('%s resolves for a tenant by provider name from the SYSTEM row', async (engine) => {
    const system = row({ provider: engine });
    const { svc } = makeService({ [systemKey('llm', engine)]: system });
    const resolved = await svc.resolveConnection('llm', engine, TENANT);
    expect(resolved).toMatchObject({ provider: engine, baseUrl: 'http://hope-vllm.internal:8000/v1', source: 'system' });
  });

  it('a disabled SYSTEM engine row resolves to nothing', async () => {
    const { svc } = makeService({ [systemKey('llm', 'ollama')]: row({ provider: 'ollama', enabled: false }) });
    expect(await svc.resolveConnection('llm', 'ollama', TENANT)).toBeNull();
  });

  it('a tenant sees every engine built-in masked, with the lmstudio alias folded into lm-studio', async () => {
    const { svc } = makeService(Object.fromEntries(ENGINES.map((engine) => [systemKey('llm', engine), row({ provider: engine })])));
    const res = await svc.list('llm', TENANT);
    expect(res.map((r) => r.provider).sort()).toEqual(['llama-cpp', 'lm-studio', 'ollama', 'vllm']);
    for (const entry of res) expect(entry).toMatchObject({ managedBy: 'platform', baseUrl: null, hasKey: false, version: 0, id: '' });
  });
});

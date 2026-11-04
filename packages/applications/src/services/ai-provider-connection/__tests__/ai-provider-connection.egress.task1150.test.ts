/**
 * TASK-1150 AC-1, AC-4 — a tenant's `baseUrl` goes through `public_only` on every write.
 *
 * The verdict itself belongs to the guard's vectors. What is pinned here is the wiring: which
 * writes are checked, which are exempt, that a refused row is never written, and that the
 * check fails closed when the policy is not wired in. The real `EgressPolicyService` runs with
 * a stub resolver, so no test here performs DNS.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ServiceUnavailableException } from '@nestjs/common';
import { ArgumentInvalidException } from '@arcaai/exceptions';
import { AiProviderConnectionFactory, SYSTEM_TENANT_ID } from '@arcaai/domains';
import { AiProviderConnectionService } from '../ai-provider-connection.service';
import { AiProviderConnectionServiceModule } from '../ai-provider-connection.service.module';
import { EgressPolicyService } from '../../../common/egress';

const TENANT = '11111111-1111-1111-1111-111111111111';
const PUBLIC_URL = 'https://api.tenant.example.com/v1';
const PRIVATE_URL = 'https://evil.tenant.example.com/v1?token=SUPERSECRET';

const DNS: Record<string, string[]> = {
  'api.tenant.example.com': ['203.0.113.30'],
  'evil.tenant.example.com': ['10.0.0.5'],
  'meta.tenant.example.com': ['169.254.169.254'],
};

function makeRow(over: Record<string, unknown> = {}) {
  return AiProviderConnectionFactory.CreateAiProviderConnection({
    tenantId: TENANT,
    service: 'llm',
    provider: 'openai',
    slug: 'openai',
    baseUrl: null,
    enabled: true,
    encryptedApiKey: Buffer.from('vault:v3:cipher', 'utf8'),
    keyVersion: 3,
    isDefault: true,
    ...over,
  } as any);
}

function makeService(opts: { existing?: any; deleted?: any; tenant?: string; policy?: EgressPolicyService | null } = {}) {
  const repo = {
    findByTenantServiceSlug: vi.fn(async () => opts.existing ?? null),
    findDeletedByTenantServiceSlug: vi.fn(async () => opts.deleted ?? null),
    findDefaultByTenantServiceProvider: vi.fn(async () => opts.existing ?? null),
    create: vi.fn(async (entity: any) => entity),
    updateWithVersion: vi.fn(async (_id: string, entity: any) => entity),
    clearDefault: vi.fn(async () => undefined),
    count: vi.fn(async () => 0),
    findByTenantIdAndService: vi.fn(async () => []),
  };
  const db = { baseClient: { $transaction: vi.fn(async (fn: any) => fn({})) } };
  const emitter = { emit: vi.fn() };
  const tenant = opts.tenant ?? TENANT;
  const cls = {
    get: vi.fn((key: string) =>
      key === 'tenantId' ? tenant : key === 'user' ? { id: 'admin-1', isSuperAdmin: tenant === SYSTEM_TENANT_ID, roles: ['SUPER_ADMIN'] } : undefined,
    ),
  };
  const secrets = { encrypt: vi.fn(async () => 'vault:v3:cipher'), decrypt: vi.fn(), supportsTransit: vi.fn(() => true) };
  const entitlements = { isFeatureEnabled: vi.fn(async () => true), assertQuantityQuota: vi.fn() };
  const policy =
    opts.policy === null
      ? undefined
      : (opts.policy ??
        (() => {
          const real = new EgressPolicyService({ getValueFromCache: vi.fn(() => null) } as any);
          (real as any).resolveHost = vi.fn(async (host: string) => DNS[host] ?? []);
          return real;
        })());
  const svc = new AiProviderConnectionService(
    repo as any,
    db as any,
    emitter as any,
    cls as any,
    secrets as any,
    entitlements as any,
    undefined,
    undefined,
    undefined,
    policy,
  );
  return { svc, repo, secrets };
}

describe('a TENANT write with a baseUrl', () => {
  beforeEach(() => vi.clearAllMocks());

  it('CREATE: a public host is stored', async () => {
    const { svc, repo } = makeService();
    const res = await svc.upsertRow('llm', 'openai', { baseUrl: PUBLIC_URL, apiKey: 'k', expectedVersion: 0 }, TENANT);
    expect(repo.create).toHaveBeenCalledTimes(1);
    expect(res.baseUrl).toBe(PUBLIC_URL);
  });

  it('CREATE: a name resolving to a private address is a 400 naming the host, and nothing is written or encrypted', async () => {
    const { svc, repo, secrets } = makeService();
    const refusal = svc.upsertRow('llm', 'openai', { baseUrl: PRIVATE_URL, apiKey: 'k', expectedVersion: 0 }, TENANT);
    await expect(refusal).rejects.toBeInstanceOf(ArgumentInvalidException);
    await expect(refusal).rejects.toThrow(/evil\.tenant\.example\.com/);
    await expect(refusal).rejects.not.toThrow(/SUPERSECRET|token=|https:\/\//);
    expect(repo.create).not.toHaveBeenCalled();
    expect(secrets.encrypt).not.toHaveBeenCalled();
  });

  it('CREATE: a DISABLED row is checked too', async () => {
    const { svc, repo } = makeService();
    await expect(svc.upsertRow('llm', 'openai', { baseUrl: PRIVATE_URL, enabled: false, expectedVersion: 0 }, TENANT)).rejects.toBeInstanceOf(
      ArgumentInvalidException,
    );
    expect(repo.create).not.toHaveBeenCalled();
  });

  it.each([
    ['stt', 'azure-foundry'],
    ['tts', 'sarvam'],
    ['vector', 'qdrant'],
  ])('CREATE: every service and provider is covered (%s:%s)', async (service, provider) => {
    const { svc, repo } = makeService();
    await expect(svc.upsertRow(service as any, provider, { baseUrl: PRIVATE_URL, apiKey: 'k', expectedVersion: 0 }, TENANT)).rejects.toBeInstanceOf(
      ArgumentInvalidException,
    );
    expect(repo.create).not.toHaveBeenCalled();
  });

  it('UPDATE: changing baseUrl to a private host is refused and the row is untouched', async () => {
    const existing = makeRow({ baseUrl: PUBLIC_URL });
    const { svc, repo } = makeService({ existing });
    await expect(svc.upsertRow('llm', 'openai', { baseUrl: PRIVATE_URL, expectedVersion: existing.version }, TENANT)).rejects.toBeInstanceOf(
      ArgumentInvalidException,
    );
    expect(repo.updateWithVersion).not.toHaveBeenCalled();
  });

  it('UPDATE: changing baseUrl to a public host is stored', async () => {
    const existing = makeRow({ baseUrl: PUBLIC_URL });
    const { svc, repo } = makeService({ existing });
    DNS['other.tenant.example.com'] = ['203.0.113.31'];
    await svc.upsertRow('llm', 'openai', { baseUrl: 'https://other.tenant.example.com/v1', expectedVersion: existing.version }, TENANT);
    expect(repo.updateWithVersion).toHaveBeenCalledTimes(1);
  });

  it('UPDATE: an edit that does not submit a baseUrl does not re-judge the stored one', async () => {
    // A legacy row keeps working for a key rotation; call time is what protects it.
    const existing = makeRow({ baseUrl: 'https://evil.tenant.example.com/v1' });
    const { svc, repo } = makeService({ existing });
    await svc.upsertRow('llm', 'openai', { apiKey: 'rotated', expectedVersion: existing.version }, TENANT);
    expect(repo.updateWithVersion).toHaveBeenCalledTimes(1);
  });

  it('REVIVE: a soft-deleted row is revived only onto a public host', async () => {
    const deleted = makeRow({ baseUrl: PUBLIC_URL });
    deleted.delete();
    const { svc, repo } = makeService({ deleted });
    await expect(svc.upsertRow('llm', 'openai', { baseUrl: PRIVATE_URL, apiKey: 'k', expectedVersion: 0 }, TENANT)).rejects.toBeInstanceOf(
      ArgumentInvalidException,
    );
    expect(repo.updateWithVersion).not.toHaveBeenCalled();

    await svc.upsertRow('llm', 'openai', { baseUrl: PUBLIC_URL, apiKey: 'k', expectedVersion: 0 }, TENANT);
    expect(repo.updateWithVersion).toHaveBeenCalledTimes(1);
  });

  it.each([[''], ['   '], [null]])('an empty baseUrl (%j) is not a target, so there is nothing to refuse', async (baseUrl) => {
    const { svc, repo } = makeService();
    await svc.upsertRow('llm', 'openai', { baseUrl, apiKey: 'k', expectedVersion: 0 } as any, TENANT);
    expect(repo.create).toHaveBeenCalledTimes(1);
  });

  it('fails CLOSED when the policy is not wired in: the row is refused rather than unchecked', async () => {
    const { svc, repo } = makeService({ policy: null });
    await expect(svc.upsertRow('llm', 'openai', { baseUrl: PUBLIC_URL, apiKey: 'k', expectedVersion: 0 }, TENANT)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(repo.create).not.toHaveBeenCalled();
  });
});

describe('a SYSTEM write (AC-4)', () => {
  it('is exempt: platform engines are in-cluster', async () => {
    const { svc, repo } = makeService({ tenant: SYSTEM_TENANT_ID });
    await svc.upsertRow('llm', 'lm-studio', { baseUrl: 'http://hope-lmstudio:1234/v1', enabled: true, expectedVersion: 0 }, SYSTEM_TENANT_ID);
    expect(repo.create).toHaveBeenCalledTimes(1);
  });

  it('needs no policy wired in', async () => {
    const { svc, repo } = makeService({ tenant: SYSTEM_TENANT_ID, policy: null });
    await svc.upsertRow('llm', 'lm-studio', { baseUrl: 'http://hope-lmstudio:1234/v1', enabled: true, expectedVersion: 0 }, SYSTEM_TENANT_ID);
    expect(repo.create).toHaveBeenCalledTimes(1);
  });
});

describe('the module', () => {
  it('provides the policy, because an absent one refuses every tenant endpoint', () => {
    const providers = Reflect.getMetadata('providers', AiProviderConnectionServiceModule) as unknown[];
    expect(providers).toContain(EgressPolicyService);
  });
});

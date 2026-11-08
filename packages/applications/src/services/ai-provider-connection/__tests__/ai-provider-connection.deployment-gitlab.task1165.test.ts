/**
 * TASK-1165 lane T — the GitLab token the vLLM placement service commits with is a SYSTEM-only
 * `AiProviderConnection(deployment, gitlab)`: a platform super admin sets, rotates and clears it
 * from the console like the `model-registry` rows. A tenant row is a 403, `extraJson` is exactly
 * `{project, env}`, and the token is Vault-Transit ciphertext, never echoed.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ForbiddenException } from '@nestjs/common';
import { ArgumentInvalidException } from '@arcaai/exceptions';
import { AiProviderConnectionFactory, SYSTEM_TENANT_ID } from '@arcaai/domains';
import { AiProviderConnectionService } from '../ai-provider-connection.service';
import { builtInDefaultFor } from '../built-in-defaults';
import { CLOUD_BYO_PROVIDERS, PROVIDER_SERVICES, mayTenantHold } from '../constants';
import { validateProviderRequirements } from '../provider-requirements';
import { withTask958Lookups } from './task958-repo-lookups';

const TENANT = '50000000-0000-0000-0000-000000000000';
const VALID = { project: 'arca/hope-v2-deployment', env: 'dev' };

function makeService(opts: { roles?: string[]; tenantId?: string; existing?: any } = {}) {
  const repo = withTask958Lookups({
    findByTenantServiceProvider: vi.fn().mockResolvedValue(opts.existing ?? null),
    findDeletedByTenantServiceProvider: vi.fn().mockResolvedValue(null),
    findByTenantIdAndService: vi.fn().mockResolvedValue([]),
    create: vi.fn(async (e: any) => e),
    updateWithVersion: vi.fn(async (_id: string, e: any) => e),
    softDelete: vi.fn(),
  });
  const emitter = { emit: vi.fn() };
  const cls = {
    get: vi.fn((k: string) =>
      k === 'user' ? { id: 'u1', roles: opts.roles ?? ['SUPER_ADMIN'] } : k === 'tenantId' ? (opts.tenantId ?? SYSTEM_TENANT_ID) : undefined,
    ),
  };
  const secrets = {
    encrypt: vi.fn(async () => 'vault:v3:cipher'),
    decrypt: vi.fn(async () => Buffer.from('glpat-plain', 'utf8')),
    supportsTransit: vi.fn(() => true),
  };
  const entitlements = { isFeatureEnabled: vi.fn(async () => true), assertQuantityQuota: vi.fn() };
  const svc = new AiProviderConnectionService(
    repo as any,
    { baseClient: {} } as any,
    emitter as any,
    cls as any,
    secrets as any,
    entitlements as any,
  );
  return { svc, repo, emitter };
}

const body = (over: Record<string, unknown> = {}) =>
  ({ baseUrl: 'https://git.taphuynh.dev', enabled: true, extraJson: VALID, expectedVersion: 0, ...over }) as any;

beforeEach(() => vi.clearAllMocks());

describe('deployment — a SYSTEM-only provider service', () => {
  it('is a provider service with no tenant-holdable provider', () => {
    expect(PROVIDER_SERVICES).toContain('deployment');
    expect(CLOUD_BYO_PROVIDERS.deployment).toEqual([]);
    expect(mayTenantHold('deployment', 'gitlab')).toBe(false);
  });

  it('403 for a tenant row, even from a super admin', async () => {
    const { svc, repo } = makeService({ tenantId: TENANT });
    await expect(svc.upsertRow('deployment', 'gitlab', body({ apiKey: 'glpat-x' }), TENANT)).rejects.toBeInstanceOf(ForbiddenException);
    expect(repo.create).not.toHaveBeenCalled();
  });

  it('403 for a SYSTEM write by anyone but a super admin', async () => {
    const { svc, repo } = makeService({ roles: ['TENANT_ADMIN'] });
    await expect(svc.upsertRow('deployment', 'gitlab', body({ apiKey: 'glpat-x' }), SYSTEM_TENANT_ID)).rejects.toBeInstanceOf(ForbiddenException);
    expect(repo.create).not.toHaveBeenCalled();
  });

  it('a super admin saves the token: encrypted, never in the response or the audit event', async () => {
    const { svc, repo, emitter } = makeService();
    const res = await svc.upsertRow('deployment', 'gitlab', body({ apiKey: 'glpat-secret' }), SYSTEM_TENANT_ID);
    expect(repo.create).toHaveBeenCalledTimes(1);
    expect(Buffer.from(repo.create.mock.calls[0][0].encryptedApiKey).toString()).not.toContain('glpat-secret');
    expect(res).toMatchObject({ service: 'deployment', provider: 'gitlab', hasKey: true, extraJson: VALID });
    expect(JSON.stringify(res)).not.toContain('glpat-secret');
    expect(emitter.emit).toHaveBeenCalled();
    expect(JSON.stringify(emitter.emit.mock.calls)).not.toContain('glpat-secret');
  });

  it('rotating the token on the stored row is audited as a key rotation', async () => {
    const existing = AiProviderConnectionFactory.CreateAiProviderConnection({
      tenantId: SYSTEM_TENANT_ID,
      service: 'deployment',
      provider: 'gitlab',
      baseUrl: 'https://git.taphuynh.dev',
      enabled: true,
      extraJson: VALID,
      encryptedApiKey: Buffer.from('vault:v1:old'),
      keyVersion: 1,
    } as any);
    const { svc, emitter } = makeService({ existing });
    await svc.upsertRow('deployment', 'gitlab', { apiKey: 'glpat-new', expectedVersion: existing.version } as any, SYSTEM_TENANT_ID);
    expect(emitter.emit.mock.calls.at(-1)![1].data).toMatchObject({ service: 'deployment', provider: 'gitlab', action: 'connection-key-rotated' });
  });
});

describe('deployment:gitlab — extraJson is exactly {project, env}', () => {
  const subject = (extraJson: unknown, over: Record<string, unknown> = {}) => ({
    enabled: true,
    baseUrl: 'https://git.taphuynh.dev',
    hasApiKey: true,
    extraJson,
    ...over,
  });

  it('accepts a GitLab project path and a lowercase overlay env', () => {
    expect(validateProviderRequirements('deployment', 'gitlab', subject(VALID))).toEqual([]);
    expect(validateProviderRequirements('deployment', 'gitlab', subject({ project: 'group/sub-group/repo.name', env: 'prod-eu-1' }))).toEqual([]);
  });

  it('requires project, env and the base URL, naming each', () => {
    const errors = validateProviderRequirements('deployment', 'gitlab', subject({}, { baseUrl: null }));
    expect(errors.join(' ')).toMatch(/baseUrl/);
    expect(errors.join(' ')).toMatch(/extraJson\.project/);
    expect(errors.join(' ')).toMatch(/extraJson\.env/);
  });

  it('refuses a project that is not a namespace/path and an env that is not lowercase [a-z0-9-]', () => {
    expect(validateProviderRequirements('deployment', 'gitlab', subject({ project: 'hope-v2-deployment', env: 'dev' })).join(' ')).toMatch(/project/);
    expect(validateProviderRequirements('deployment', 'gitlab', subject({ project: 'a/b', env: 'Dev' })).join(' ')).toMatch(/env/);
    expect(validateProviderRequirements('deployment', 'gitlab', subject({ project: 'a/b', env: 'dev/x' })).join(' ')).toMatch(/env/);
  });

  it('refuses any other key, even on a disabled row', () => {
    expect(validateProviderRequirements('deployment', 'gitlab', subject({ ...VALID, branch: 'main' })).join(' ')).toMatch(/branch/);
    expect(validateProviderRequirements('deployment', 'gitlab', subject({ ...VALID, branch: 'main' }, { enabled: false })).join(' ')).toMatch(
      /branch/,
    );
  });

  it('does NOT require the token: a keyless row saves, and placement refuses it at use (503)', () => {
    expect(validateProviderRequirements('deployment', 'gitlab', subject(VALID, { hasApiKey: false }))).toEqual([]);
  });

  it('the write path refuses an invalid row with a 400 and stores nothing', async () => {
    const { svc, repo } = makeService();
    await expect(
      svc.upsertRow(
        'deployment',
        'gitlab',
        body({ apiKey: 'glpat-x', extraJson: { project: 'arca/hope-v2-deployment', env: 'DEV' } }),
        SYSTEM_TENANT_ID,
      ),
    ).rejects.toBeInstanceOf(ArgumentInvalidException);
    await expect(
      svc.upsertRow('deployment', 'gitlab', body({ apiKey: 'glpat-x', extraJson: { ...VALID, ref: 'main' } }), SYSTEM_TENANT_ID),
    ).rejects.toBeInstanceOf(ArgumentInvalidException);
    expect(repo.create).not.toHaveBeenCalled();
  });
});

describe('deployment:gitlab — the built-in default', () => {
  it('points at the deployment repo, keyless and enabled, so reset clears the token', () => {
    expect(builtInDefaultFor('deployment', 'gitlab')).toEqual({
      service: 'deployment',
      provider: 'gitlab',
      baseUrl: 'https://git.taphuynh.dev',
      apiKey: null,
      enabled: true,
      extraJson: { project: 'arca/hope-v2-deployment', env: 'dev' },
    });
  });
});

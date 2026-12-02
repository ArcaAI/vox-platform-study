/**
 * TASK-1188 — two pins on the connection plane.
 *
 * 1. (C-1, one transaction) `upsertRow` joins an OUTER transaction lane when one is handed in, so an
 *    engine registration creates its SYSTEM self-hosted connection through the SAME create path and
 *    validation as the providers screen, and commits or rolls back with the engine row. Without a
 *    lane the create path is unchanged (OD-7: the SYSTEM self-hosted create path keeps working).
 * 2. (B3) The `model-registry` plane is platform infrastructure: a tenant admin cannot create or
 *    update a `model-registry` connection, and cannot read one back (404). The write refusal is the
 *    documented `assertWriteAllowed` privilege 403, never a stored row; the read is the existence 404.
 *    The HuggingFace download client reads the SYSTEM token only for a SYSTEM job.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NotFoundException } from '@nestjs/common';
import { AiProviderConnectionFactory, SYSTEM_TENANT_ID } from '@arcaai/domains';
import { AiProviderConnectionService } from '../ai-provider-connection.service';
import { HuggingFaceModelSourceClient } from '../../ai-model/publish/huggingface-model-source.client';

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
    findDefaultByTenantServiceProvider: vi.fn(async () => null),
    findAllByTenantServiceProvider: vi.fn(async () => []),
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

beforeEach(() => vi.clearAllMocks());

describe('upsertRow joins an outer transaction lane (TASK-1188 C-1)', () => {
  it('reads and creates on the lane it is handed, and opens no transaction of its own', async () => {
    const { svc, repo, $transaction } = makeService();
    const res = await svc.upsertRow('llm', 'lmstudio-gpu-2', engineConnection as any, SYSTEM_TENANT_ID, 0, LANE);
    expect(res).toMatchObject({ slug: 'lmstudio-gpu-2', provider: 'openai-compatible', providerType: 'lm-studio', tenantId: SYSTEM_TENANT_ID });
    expect(repo.findByTenantServiceSlug.mock.calls[0][3]).toBe(LANE);
    expect(repo.create).toHaveBeenCalledWith(expect.anything(), LANE);
    expect($transaction).not.toHaveBeenCalled();
  });

  it('applies the same create validation on the lane (no provider type → 400, nothing written)', async () => {
    const { svc, repo } = makeService();
    const { providerType: _omit, ...noType } = engineConnection;
    await expect(svc.upsertRow('llm', 'lmstudio-gpu-2', noType as any, SYSTEM_TENANT_ID, 0, LANE)).rejects.toMatchObject({
      response: { code: 'CONNECTION_PROVIDER_TYPE_REQUIRED' },
    });
    expect(repo.create).not.toHaveBeenCalled();
  });

  // TASK-1188 Phase 2 follow-up — the connection's sys-event fired before the OUTER transaction
  // committed, so a rolled-back engine registration still announced a connection that never existed.
  it('on a lane with an after-commit queue, the sys-event is queued, not emitted, until the caller runs it', async () => {
    const { svc, emitter } = makeService();
    const afterCommit: Array<() => void> = [];
    await svc.upsertRow('llm', 'lmstudio-gpu-2', engineConnection as any, SYSTEM_TENANT_ID, 0, LANE, afterCommit);
    expect(emitter.emit).not.toHaveBeenCalled();
    expect(afterCommit.length).toBeGreaterThan(0);
    // The caller's post-commit step.
    for (const emit of afterCommit) emit();
    expect(emitter.emit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ data: expect.objectContaining({ action: 'connection-created', slug: 'lmstudio-gpu-2' }) }),
    );
  });

  it('a refused write on a lane queues nothing (nothing to announce)', async () => {
    const { svc, emitter } = makeService();
    const { providerType: _omit, ...noType } = engineConnection;
    const afterCommit: Array<() => void> = [];
    await expect(svc.upsertRow('llm', 'lmstudio-gpu-2', noType as any, SYSTEM_TENANT_ID, 0, LANE, afterCommit)).rejects.toBeDefined();
    expect(afterCommit).toEqual([]);
    expect(emitter.emit).not.toHaveBeenCalled();
  });

  it('without an after-commit queue the sys-event is emitted at once, as before', async () => {
    const { svc, emitter } = makeService();
    await svc.upsertRow('llm', 'gpu-pool', engineConnection as any, SYSTEM_TENANT_ID, 0);
    expect(emitter.emit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ data: expect.objectContaining({ action: 'connection-created' }) }));
  });

  it('without a lane the SYSTEM self-hosted create path is unchanged (OD-7)', async () => {
    const { svc, repo } = makeService();
    await svc.upsertRow('llm', 'gpu-pool', engineConnection as any, SYSTEM_TENANT_ID, 0);
    expect(repo.create).toHaveBeenCalledTimes(1);
    expect(repo.create.mock.calls[0][1]).toBeUndefined();
  });
});

describe('B3 — a tenant admin cannot create, update or read a model-registry connection', () => {
  const tenantAdmin = () => makeService({ tenant: TENANT, roles: ['TENANT_ADMIN'] });

  it.each([
    ['create the provider-named row', 'huggingface', {}],
    ['create a named sibling', 'my-hub', { provider: 'huggingface' }],
    ['create an s3 weight store', 's3', { baseUrl: 'https://s3.example.com', extraJson: { accessKeyId: 'AKIA' } }],
  ])('%s: refused before anything is stored', async (_label, slug, body) => {
    const { svc, repo } = tenantAdmin();
    const refusal = svc.upsertRow('model-registry', slug, { apiKey: 'hf_x', enabled: true, expectedVersion: 0, ...body } as any, TENANT, 0);
    // The documented privilege refusal of `assertWriteAllowed` (a tenant acting on its own tier), never a write.
    await expect(refusal).rejects.toMatchObject({ status: 403 });
    expect(repo.create).not.toHaveBeenCalled();
    expect(repo.updateWithVersion).not.toHaveBeenCalled();
  });

  it('update of a (legacy) tenant model-registry row is refused too', async () => {
    const legacy = AiProviderConnectionFactory.CreateAiProviderConnection({
      tenantId: TENANT,
      service: 'model-registry',
      provider: 'huggingface',
      slug: 'huggingface',
      enabled: true,
      defaultForProvider: 'huggingface',
    } as any);
    const { svc, repo } = makeService({ tenant: TENANT, roles: ['TENANT_ADMIN'], rows: [legacy] });
    await expect(svc.upsertRow('model-registry', 'huggingface', { enabled: false } as any, TENANT, legacy.version)).rejects.toMatchObject({
      status: 403,
    });
    expect(repo.updateWithVersion).not.toHaveBeenCalled();
  });

  it('reading the platform model-registry row back is a 404 for a tenant', async () => {
    const { svc } = tenantAdmin();
    await expect(svc.getRow('model-registry', 'huggingface', TENANT)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('the tenant list of the model-registry plane names no platform row', async () => {
    const platform = AiProviderConnectionFactory.CreateAiProviderConnection({
      tenantId: SYSTEM_TENANT_ID,
      service: 'model-registry',
      provider: 'huggingface',
      slug: 'huggingface',
      enabled: true,
      defaultForProvider: 'huggingface',
    } as any);
    const { svc } = makeService({ tenant: TENANT, roles: ['TENANT_ADMIN'], rows: [platform] });
    await expect(svc.list('model-registry', TENANT)).resolves.toEqual([]);
  });
});

describe('B3 — the HuggingFace client reads the SYSTEM token for a SYSTEM job only', () => {
  function client() {
    const resolveCredential = vi.fn(async () => ({ outcome: 'resolved', apiKey: 'hf_platform', funding: 'platform' }));
    const findDefaultRow = vi.fn(async () => null);
    const get = vi.fn(async () => ({ data: [] }));
    const hf = new HuggingFaceModelSourceClient({ axiosRef: { get } } as never, { resolveCredential, findDefaultRow } as never);
    return { hf, resolveCredential, findDefaultRow, get };
  }

  it('a SYSTEM job resolves the SYSTEM row', async () => {
    const { hf, resolveCredential } = client();
    await hf.listRepoFiles('org/repo').catch(() => undefined);
    expect(resolveCredential).toHaveBeenCalledWith('model-registry', 'huggingface', SYSTEM_TENANT_ID);
  });

  it('a tenant job with no own keyed row never asks for a credential (the SYSTEM token is not reachable)', async () => {
    const { hf, resolveCredential, findDefaultRow } = client();
    await hf.listRepoFiles('org/repo', 'main', { tenantId: TENANT }).catch(() => undefined);
    expect(findDefaultRow).toHaveBeenCalledWith('model-registry', 'huggingface', TENANT);
    expect(resolveCredential).not.toHaveBeenCalled();
  });
});

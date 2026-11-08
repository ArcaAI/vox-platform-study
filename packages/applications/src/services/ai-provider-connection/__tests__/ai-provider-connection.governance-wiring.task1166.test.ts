/**
 * TASK-1166 AC-E1 / AC-E2 / AC-E3 / AC-E5 / OD-10 — the governance service wired into the connection
 * service's own routes:
 *
 *  - a platform admin's PUT / DELETE on a TENANT row needs a reason (checked BEFORE the write) and is
 *    recorded AFTER it (EDIT / DELETE, with the changed field names);
 *  - the tenant's own writes need none and record nothing;
 *  - a suspended row is still the tenant's to read, edit and delete (never re-inserted), but a tenant
 *    may not enable it (409 `CONNECTION_SUSPENDED`);
 *  - the single-row GET carries the `governance` block, the list and the GET say `suspended`.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { AiProviderConnectionFactory, ResourceStatusType, SYSTEM_TENANT_ID } from '@arcaai/domains';
import { AiProviderConnectionService } from '../ai-provider-connection.service';

const TENANT = '11111111-1111-1111-1111-111111111111';
const WORKING = '50000000-0000-0000-0000-000000000000';
const REASON = 'Rotating the vendor account after a key leak';
const LIVE = { includeSuspended: true };

const SUPER = { id: 'platform-1', tenantId: SYSTEM_TENANT_ID, roles: ['SUPER_ADMIN'] };
const TENANT_ADMIN = { id: 'tadmin-1', tenantId: TENANT, roles: ['TENANT_ADMIN'] };

function makeRow(over: { suspended?: boolean; enabled?: boolean; tenantId?: string } = {}) {
  const row = AiProviderConnectionFactory.CreateAiProviderConnection({
    tenantId: over.tenantId ?? TENANT,
    service: 'llm',
    provider: 'bedrock',
    slug: 'bedrock',
    region: 'us-east-1',
    enabled: over.enabled ?? true,
    encryptedApiKey: Buffer.from('vault:v3:cipher', 'utf8'),
    keyVersion: 3,
    defaultForProvider: 'bedrock',
  } as any);
  if (over.suspended) row.suspend('platform-1');
  return row;
}

function makeService(opts: { user?: Record<string, unknown>; clsTenant?: string; existing?: any; rows?: any[] } = {}) {
  const repo = {
    findByTenantServiceSlug: vi.fn(async () => opts.existing ?? null),
    findDeletedByTenantServiceSlug: vi.fn(async () => null),
    findDefaultByTenantServiceProvider: vi.fn(async () => opts.existing ?? null),
    findAllByTenantServiceProvider: vi.fn(async () => (opts.existing ? [opts.existing] : [])),
    findByTenantIdAndService: vi.fn(async () => opts.rows ?? []),
    create: vi.fn(async (entity: any) => entity),
    updateWithVersion: vi.fn(async (_id: string, entity: any) => entity),
    softDelete: vi.fn(async () => undefined),
  };
  const db = { baseClient: { $lane: 'base', $transaction: vi.fn(async (fn: any) => fn({ $lane: 'tx' })) } };
  const emitter = { emit: vi.fn() };
  const user = opts.user ?? SUPER;
  const clsTenant = opts.clsTenant ?? WORKING;
  const cls = { get: vi.fn((key: string) => (key === 'tenantId' ? clsTenant : key === 'user' ? user : undefined)) };
  const secrets = { encrypt: vi.fn(async () => 'vault:v3:cipher'), decrypt: vi.fn(), supportsTransit: vi.fn(() => true) };
  const entitlements = { isFeatureEnabled: vi.fn(async () => true), assertQuantityQuota: vi.fn() };
  const governance = {
    assertGovernanceReason: vi.fn((actor: any, target: string, reason: string | undefined) => {
      if (target === actor?.tenantId || target === SYSTEM_TENANT_ID) return null;
      if (!reason || reason.trim().length < 10) throw new BadRequestException({ code: 'GOVERNANCE_REASON_REQUIRED' });
      return reason.trim();
    }),
    recordGovernedChange: vi.fn(async () => ({ id: 'action-1' })),
    assertTenantMayEnable: vi.fn((row: any) => {
      if (row.resourceStatus === ResourceStatusType.SUSPENDED && !(user as any).roles.includes('SUPER_ADMIN')) {
        throw new ConflictException({ code: 'CONNECTION_SUSPENDED' });
      }
    }),
    governanceFor: vi.fn(async () => ({ state: 'SUSPENDED', action: 'SUSPEND', reason: REASON, actorName: 'Pat Operator', at: '2026-11-08T10:00:00.000Z' })),
  };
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
    { assertPublicEndpointAllowed: vi.fn(async () => undefined) } as any,
    governance as any,
  );
  return { svc, repo, governance, emitter };
}

beforeEach(() => vi.clearAllMocks());

describe('TASK-1166 AC-E2 / AC-E3 — a platform PUT on a tenant row', () => {
  it('refuses without a reason, before anything is written', async () => {
    const existing = makeRow();
    const { svc, repo, governance } = makeService({ existing });
    await expect(svc.upsertRow('llm', 'bedrock', { name: 'Research', expectedVersion: existing.version } as any, TENANT)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(governance.assertGovernanceReason).toHaveBeenCalledWith(SUPER, TENANT, undefined);
    expect(repo.updateWithVersion).not.toHaveBeenCalled();
    expect(repo.create).not.toHaveBeenCalled();
    expect(governance.recordGovernedChange).not.toHaveBeenCalled();
  });

  it('with a reason, writes, then records EDIT with the changed field names (never values)', async () => {
    const existing = makeRow();
    const { svc, repo, governance } = makeService({ existing });
    await svc.upsertRow('llm', 'bedrock', { name: 'Research', apiKey: 'sk-new', reason: REASON, expectedVersion: existing.version } as any, TENANT);
    expect(repo.updateWithVersion).toHaveBeenCalledTimes(1);
    expect(governance.recordGovernedChange).toHaveBeenCalledTimes(1);
    const [input] = governance.recordGovernedChange.mock.calls[0] as any[];
    expect(input).toMatchObject({ action: 'EDIT', reason: REASON, connection: { id: existing.id, tenantId: TENANT, slug: 'bedrock', service: 'llm' } });
    expect(input.changedFields.sort()).toEqual(['apiKey', 'name']);
    // The record follows the write.
    expect(repo.updateWithVersion.mock.invocationCallOrder[0]).toBeLessThan(governance.recordGovernedChange.mock.invocationCallOrder[0]);
  });

  it('records a platform CREATE of a tenant row as EDIT too', async () => {
    const { svc, governance } = makeService({ existing: null });
    await svc.upsertRow('llm', 'bedrock', { region: 'us-east-1', apiKey: 'sk', enabled: true, reason: REASON, expectedVersion: 0 } as any, TENANT);
    const [input] = governance.recordGovernedChange.mock.calls[0] as any[];
    expect(input.action).toBe('EDIT');
    expect(input.changedFields).toEqual(expect.arrayContaining(['region', 'apiKey', 'enabled']));
    expect(input.changedFields).not.toContain('reason');
  });

  it('records nothing when the PUT changes nothing', async () => {
    const existing = makeRow();
    const { svc, governance } = makeService({ existing });
    await svc.upsertRow('llm', 'bedrock', { reason: REASON, expectedVersion: existing.version } as any, TENANT);
    expect(governance.recordGovernedChange).not.toHaveBeenCalled();
  });

  it('the tenant’s own PUT needs no reason and records nothing', async () => {
    const existing = makeRow();
    const { svc, governance, repo } = makeService({ existing, user: TENANT_ADMIN, clsTenant: TENANT });
    await svc.upsertRow('llm', 'bedrock', { name: 'Mine', expectedVersion: existing.version } as any, TENANT);
    expect(repo.updateWithVersion).toHaveBeenCalledTimes(1);
    expect(governance.recordGovernedChange).not.toHaveBeenCalled();
  });
});

describe('TASK-1166 OD-10 — a suspended row stays the tenant’s to edit, not to enable', () => {
  it('reads the row with SUSPENDED included, so the PUT updates it and never re-inserts', async () => {
    const existing = makeRow({ suspended: true });
    const { svc, repo } = makeService({ existing, user: TENANT_ADMIN, clsTenant: TENANT });
    await svc.upsertRow('llm', 'bedrock', { name: 'Edited while suspended', expectedVersion: existing.version } as any, TENANT);
    expect(repo.findByTenantServiceSlug).toHaveBeenCalledWith('llm', 'bedrock', TENANT, undefined, LIVE);
    expect(repo.create).not.toHaveBeenCalled();
    expect(repo.updateWithVersion).toHaveBeenCalledTimes(1);
    expect(existing.resourceStatus).toBe(ResourceStatusType.SUSPENDED);
  });

  it('409 CONNECTION_SUSPENDED when the tenant turns a suspended, disabled row on', async () => {
    const existing = makeRow({ suspended: true, enabled: false });
    const { svc, repo, governance } = makeService({ existing, user: TENANT_ADMIN, clsTenant: TENANT });
    const error = await svc.upsertRow('llm', 'bedrock', { enabled: true, expectedVersion: existing.version } as any, TENANT).catch((e) => e);
    expect(error).toBeInstanceOf(ConflictException);
    expect(governance.assertTenantMayEnable).toHaveBeenCalledWith(existing);
    expect(repo.updateWithVersion).not.toHaveBeenCalled();
  });

  it('does not ask when the row is already enabled (re-sending the form is not enabling)', async () => {
    const existing = makeRow({ suspended: true, enabled: true });
    const { svc, governance } = makeService({ existing, user: TENANT_ADMIN, clsTenant: TENANT });
    await svc.upsertRow('llm', 'bedrock', { enabled: true, name: 'x', expectedVersion: existing.version } as any, TENANT);
    expect(governance.assertTenantMayEnable).not.toHaveBeenCalled();
  });
});

describe('TASK-1166 AC-E2 / AC-E3 — a platform DELETE of a tenant row', () => {
  it('refuses without a reason, before anything is deleted', async () => {
    const existing = makeRow();
    const { svc, repo, governance } = makeService({ existing });
    await expect(svc.deleteRow('llm', 'bedrock', TENANT)).rejects.toBeInstanceOf(BadRequestException);
    expect(repo.softDelete).not.toHaveBeenCalled();
    expect(governance.recordGovernedChange).not.toHaveBeenCalled();
  });

  it('with a reason, deletes, then records DELETE', async () => {
    const existing = makeRow();
    const { svc, repo, governance } = makeService({ existing });
    await svc.deleteRow('llm', 'bedrock', TENANT, undefined, REASON);
    expect(repo.softDelete).toHaveBeenCalledTimes(1);
    expect(governance.recordGovernedChange).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'DELETE', reason: REASON, connection: expect.objectContaining({ id: existing.id, tenantId: TENANT }) }),
    );
    expect(repo.softDelete.mock.invocationCallOrder[0]).toBeLessThan(governance.recordGovernedChange.mock.invocationCallOrder[0]);
  });

  it('finds a suspended row (the platform and the tenant may delete it)', async () => {
    const existing = makeRow({ suspended: true });
    const { svc, repo } = makeService({ existing, user: TENANT_ADMIN, clsTenant: TENANT });
    await svc.deleteRow('llm', 'bedrock', TENANT);
    expect(repo.findByTenantServiceSlug).toHaveBeenCalledWith('llm', 'bedrock', TENANT, undefined, LIVE);
    expect(repo.softDelete).toHaveBeenCalledTimes(1);
  });
});

describe('TASK-1166 AC-E5 — what the tenant reads', () => {
  it('the single-row GET carries the governance block and `suspended`', async () => {
    const existing = makeRow({ suspended: true });
    const { svc, repo, governance } = makeService({ existing, user: TENANT_ADMIN, clsTenant: TENANT });
    const res = await svc.getRow('llm', 'bedrock', TENANT);
    expect(repo.findByTenantServiceSlug).toHaveBeenCalledWith('llm', 'bedrock', TENANT, undefined, LIVE);
    expect(governance.governanceFor).toHaveBeenCalledWith(existing);
    expect(res.suspended).toBe(true);
    expect(res.governance).toEqual({ state: 'SUSPENDED', action: 'SUSPEND', reason: REASON, actorName: 'Pat Operator', at: '2026-11-08T10:00:00.000Z' });
  });

  it('a platform row carries no governance block (the platform does not govern itself)', async () => {
    const existing = makeRow({ tenantId: SYSTEM_TENANT_ID });
    const { svc, governance } = makeService({ existing, clsTenant: SYSTEM_TENANT_ID });
    const res = await svc.getRow('llm', 'bedrock', SYSTEM_TENANT_ID);
    expect(governance.governanceFor).not.toHaveBeenCalled();
    expect(res.governance).toBeNull();
  });

  it('the list includes the tenant’s suspended rows, flagged', async () => {
    const live = makeRow();
    const suspended = makeRow({ suspended: true });
    const { svc, repo } = makeService({ rows: [live, suspended], user: TENANT_ADMIN, clsTenant: TENANT });
    const res = await svc.list('llm', TENANT);
    expect(repo.findByTenantIdAndService).toHaveBeenCalledWith('llm', TENANT, undefined, LIVE);
    expect(res.filter((r) => r.tenantId === TENANT).map((r) => r.suspended)).toEqual([false, true]);
  });
});

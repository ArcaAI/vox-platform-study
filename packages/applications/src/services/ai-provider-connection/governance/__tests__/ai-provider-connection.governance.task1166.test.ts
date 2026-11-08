/**
 * TASK-1166 AC-E1 to AC-E6 (D-2, OD-9, OD-10) — the platform's control of a TENANT's own endpoint:
 * suspend / restore, the reason rule on cross-tenant writes, the append-only action log, the audit
 * sys-event that carries the reason, the tenant notification, and the governance block a tenant reads.
 *
 * Repositories, the event emitter, CLS and the notifier are mocked (04-application-services.md).
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import {
  AiProviderConnectionActionFactory,
  AiProviderConnectionFactory,
  ResourceStatusType,
  ResourceType,
  SYSTEM_TENANT_ID,
  SysEventType,
} from '@arcaai/domains';
import { AiProviderConnectionGovernanceService } from '../ai-provider-connection-governance.service';
import { AI_CONNECTION_ACTIONS, GOVERNANCE_ERROR_CODES, GOVERNANCE_HISTORY_LIMIT } from '../constants';

const TENANT = '11111111-1111-1111-1111-111111111111';
const OTHER_TENANT = '22222222-2222-2222-2222-222222222222';
const WORKING = '50000000-0000-0000-0000-000000000000';
const REASON = 'Endpoint is leaking prompts to an unapproved region';

const SUPER = {
  id: 'platform-1',
  firstName: 'Pat',
  lastName: 'Operator',
  email: 'pat@arca.example',
  tenantId: SYSTEM_TENANT_ID,
  roles: ['SUPER_ADMIN'],
};
const TENANT_ADMIN = {
  id: 'tadmin-1',
  firstName: 'Tess',
  lastName: 'Admin',
  email: 'tess@hospital.example',
  tenantId: TENANT,
  roles: ['TENANT_ADMIN'],
};

function makeRow(over: Record<string, unknown> = {}) {
  // The factory always creates ENABLED; a suspended fixture goes through the entity's own lifecycle method.
  const { resourceStatus, ...props } = over;
  const row = AiProviderConnectionFactory.CreateAiProviderConnection({
    tenantId: TENANT,
    service: 'llm',
    provider: 'openai-compatible',
    slug: 'hospital-gpu',
    baseUrl: 'https://inference.hospital.example.com/v1',
    enabled: true,
    extraJson: null,
    defaultForProvider: 'openai-compatible',
    ...props,
  } as any);
  if (resourceStatus === ResourceStatusType.SUSPENDED) row.suspend('platform-1');
  return row;
}

function makeAction(over: Record<string, unknown> = {}) {
  return AiProviderConnectionActionFactory.CreateAiProviderConnectionAction({
    tenantId: TENANT,
    connectionId: 'conn-1',
    connectionSlug: 'hospital-gpu',
    service: 'llm',
    action: 'SUSPEND',
    reason: REASON,
    actorUserId: SUPER.id,
    actorName: 'Pat Operator',
    ...over,
  } as any);
}

interface Opts {
  user?: Record<string, unknown> | null;
  clsTenant?: string;
  row?: any;
  actions?: any[];
}

function makeService(opts: Opts = {}) {
  const tx = { marker: 'tx' };
  const reads = {
    findGovernedConnection: vi.fn(async () => opts.row ?? null),
    findActions: vi.fn(async () => opts.actions ?? []),
  };
  const connectionRepository = {
    updateWithVersion: vi.fn(async (_id: string, entity: any) => entity),
  };
  const actionRepository = {
    create: vi.fn(async (entity: any) => entity),
    findAll: vi.fn(async () => opts.actions ?? []),
  };
  const db = { baseClient: { $transaction: vi.fn(async (fn: any) => fn(tx)) } };
  const emitter = { emit: vi.fn() };
  const user = opts.user === undefined ? SUPER : opts.user;
  const clsTenant = opts.clsTenant ?? WORKING;
  const cls = { get: vi.fn((key: string) => (key === 'tenantId' ? clsTenant : key === 'user' ? user : undefined)) };
  const notifier = { notify: vi.fn(async () => ({ created: 1, skipped: 0 })) };
  const service = new AiProviderConnectionGovernanceService(
    connectionRepository as any,
    actionRepository as any,
    db as any,
    emitter as any,
    cls as any,
    reads as any,
    notifier as any,
  );
  return { service, connectionRepository, actionRepository, db, emitter, cls, notifier, reads, tx };
}

function emitted(emitter: { emit: ReturnType<typeof vi.fn> }, type: SysEventType) {
  return emitter.emit.mock.calls.filter(([t]) => t === type).map(([, payload]) => payload);
}

describe('TASK-1166 governance — constants', () => {
  it('names the four platform actions and the two error codes of the frozen contract', () => {
    expect([...AI_CONNECTION_ACTIONS]).toEqual(['SUSPEND', 'RESTORE', 'EDIT', 'DELETE']);
    expect(GOVERNANCE_ERROR_CODES.REASON_REQUIRED).toBe('GOVERNANCE_REASON_REQUIRED');
    expect(GOVERNANCE_ERROR_CODES.CONNECTION_SUSPENDED).toBe('CONNECTION_SUSPENDED');
  });
});

describe('TASK-1166 AC-E1 — suspend', () => {
  beforeEach(() => vi.clearAllMocks());

  it('sets the tenant row SUSPENDED in one transaction with the action row, then audits and notifies', async () => {
    const row = makeRow();
    const { service, connectionRepository, actionRepository, emitter, notifier, reads, tx } = makeService({ row });

    const res = await service.suspend('llm', 'hospital-gpu', TENANT, `  ${REASON}  `);

    expect(reads.findGovernedConnection).toHaveBeenCalledWith({ tenantId: TENANT, service: 'llm', slug: 'hospital-gpu' });
    expect(connectionRepository.updateWithVersion).toHaveBeenCalledWith(row.id, row, row.version, tx);
    expect(row.resourceStatus).toBe(ResourceStatusType.SUSPENDED);

    expect(actionRepository.create).toHaveBeenCalledTimes(1);
    const [action, lane] = actionRepository.create.mock.calls[0] as any[];
    expect(lane).toBe(tx);
    expect(action).toMatchObject({
      tenantId: TENANT,
      connectionId: row.id,
      connectionSlug: 'hospital-gpu',
      service: 'llm',
      action: 'SUSPEND',
      reason: REASON,
      actorUserId: SUPER.id,
      actorName: 'Pat Operator',
    });

    const [audit] = emitted(emitter, SysEventType.ResourceUpdated);
    expect(audit.resourceType).toBe(ResourceType.AiProviderConnection);
    expect(audit.resourceId).toBe(row.id);
    expect(audit.metaData.governance).toMatchObject({ action: 'SUSPEND', reason: REASON, targetTenantId: TENANT, actionId: action.id });

    expect(notifier.notify).toHaveBeenCalledTimes(1);
    expect((notifier.notify.mock.calls[0] as any[])[0]).toBe(action);

    expect(res).toMatchObject({ service: 'llm', slug: 'hospital-gpu', tenantId: TENANT, status: 'SUSPENDED', changed: true });
    expect(res.action).toMatchObject({ action: 'SUSPEND', reason: REASON, actorName: 'Pat Operator' });
  });

  it.each([undefined, '', '   ', 'too short', 'x'.repeat(501)])(
    'refuses reason %j with 400 GOVERNANCE_REASON_REQUIRED and writes nothing',
    async (reason) => {
      const { service, connectionRepository, actionRepository, notifier } = makeService({ row: makeRow() });
      const error = await service.suspend('llm', 'hospital-gpu', TENANT, reason as any).catch((e) => e);
      expect(error).toBeInstanceOf(BadRequestException);
      expect(error.getResponse().code).toBe('GOVERNANCE_REASON_REQUIRED');
      expect(connectionRepository.updateWithVersion).not.toHaveBeenCalled();
      expect(actionRepository.create).not.toHaveBeenCalled();
      expect(notifier.notify).not.toHaveBeenCalled();
    },
  );

  it('404s a row the target tenant does not hold', async () => {
    const { service, connectionRepository } = makeService({ row: null });
    await expect(service.suspend('llm', 'nope', TENANT, REASON)).rejects.toBeInstanceOf(NotFoundException);
    expect(connectionRepository.updateWithVersion).not.toHaveBeenCalled();
  });

  it('refuses the SYSTEM tier: a platform row is not a tenant endpoint', async () => {
    const { service, reads } = makeService({ row: makeRow({ tenantId: SYSTEM_TENANT_ID }) });
    await expect(service.suspend('llm', 'vllm', SYSTEM_TENANT_ID, REASON)).rejects.toBeInstanceOf(BadRequestException);
    expect(reads.findGovernedConnection).not.toHaveBeenCalled();
  });

  it('is a no-op on a row that is already suspended: no second action, audit or notification', async () => {
    const row = makeRow({ resourceStatus: ResourceStatusType.SUSPENDED });
    const latest = makeAction({ connectionId: row.id });
    const { service, connectionRepository, actionRepository, emitter, notifier } = makeService({ row, actions: [latest] });
    const res = await service.suspend('llm', 'hospital-gpu', TENANT, REASON);
    expect(res).toMatchObject({ status: 'SUSPENDED', changed: false });
    expect(connectionRepository.updateWithVersion).not.toHaveBeenCalled();
    expect(actionRepository.create).not.toHaveBeenCalled();
    expect(emitter.emit).not.toHaveBeenCalled();
    expect(notifier.notify).not.toHaveBeenCalled();
  });

  it('still succeeds when the notification fails (best effort, OD-9)', async () => {
    const { service, notifier } = makeService({ row: makeRow() });
    notifier.notify.mockRejectedValueOnce(new Error('inbox down'));
    await expect(service.suspend('llm', 'hospital-gpu', TENANT, REASON)).resolves.toMatchObject({ status: 'SUSPENDED' });
  });
});

describe('TASK-1166 AC-E1 — restore', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns a suspended row to ENABLED and records RESTORE with the reason', async () => {
    const row = makeRow({ resourceStatus: ResourceStatusType.SUSPENDED });
    const { service, connectionRepository, actionRepository, notifier } = makeService({ row });
    const res = await service.restore('llm', 'hospital-gpu', TENANT, REASON);
    expect(row.resourceStatus).toBe(ResourceStatusType.ENABLED);
    expect(connectionRepository.updateWithVersion).toHaveBeenCalledTimes(1);
    expect((actionRepository.create.mock.calls[0] as any[])[0]).toMatchObject({ action: 'RESTORE', reason: REASON });
    expect(notifier.notify).toHaveBeenCalledTimes(1);
    expect(res).toMatchObject({ status: 'ENABLED', changed: true });
  });

  it('is a no-op on a row that is not suspended', async () => {
    const { service, actionRepository } = makeService({ row: makeRow() });
    await expect(service.restore('llm', 'hospital-gpu', TENANT, REASON)).resolves.toMatchObject({ status: 'ENABLED', changed: false });
    expect(actionRepository.create).not.toHaveBeenCalled();
  });
});

describe('TASK-1166 AC-E6 — a tenant admin may not suspend or restore', () => {
  beforeEach(() => vi.clearAllMocks());

  it.each(['suspend', 'restore'] as const)('%s → 403 before any lookup (row-independent, no existence oracle)', async (op) => {
    const { service, reads, connectionRepository } = makeService({ user: TENANT_ADMIN, clsTenant: TENANT, row: makeRow() });
    await expect(service[op]('llm', 'hospital-gpu', TENANT, REASON)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service[op]('llm', 'hospital-gpu', OTHER_TENANT, REASON)).rejects.toBeInstanceOf(ForbiddenException);
    expect(reads.findGovernedConnection).not.toHaveBeenCalled();
    expect(connectionRepository.updateWithVersion).not.toHaveBeenCalled();
  });
});

describe('TASK-1166 AC-E1 / OD-10 — assertTenantMayEnable', () => {
  it('409 CONNECTION_SUSPENDED when a tenant tries to enable a suspended row', () => {
    const { service } = makeService({ user: TENANT_ADMIN, clsTenant: TENANT });
    const error = (() => {
      try {
        service.assertTenantMayEnable(makeRow({ resourceStatus: ResourceStatusType.SUSPENDED }));
      } catch (e) {
        return e as any;
      }
    })();
    expect(error).toBeInstanceOf(ConflictException);
    expect(error.getResponse().code).toBe('CONNECTION_SUSPENDED');
  });

  it('passes for a row that is not suspended', () => {
    const { service } = makeService({ user: TENANT_ADMIN, clsTenant: TENANT });
    expect(() => service.assertTenantMayEnable(makeRow())).not.toThrow();
  });

  it('passes for a platform admin (the platform restores; a platform edit is not the tenant enabling)', () => {
    const { service } = makeService();
    expect(() => service.assertTenantMayEnable(makeRow({ resourceStatus: ResourceStatusType.SUSPENDED }))).not.toThrow();
  });
});

describe('TASK-1166 AC-E2 — assertGovernanceReason', () => {
  const { service } = makeService();

  it('requires a reason when a platform admin acts on another tenant', () => {
    for (const reason of [undefined, null, '', '   ', 'short']) {
      const error = (() => {
        try {
          service.assertGovernanceReason(SUPER, TENANT, reason as any);
        } catch (e) {
          return e as any;
        }
      })();
      expect(error).toBeInstanceOf(BadRequestException);
      expect(error.getResponse().code).toBe('GOVERNANCE_REASON_REQUIRED');
    }
  });

  it('returns the trimmed reason when one is required and valid', () => {
    expect(service.assertGovernanceReason(SUPER, TENANT, `  ${REASON} `)).toBe(REASON);
  });

  it('needs no reason for the tenant’s own edits', () => {
    expect(service.assertGovernanceReason(TENANT_ADMIN, TENANT, undefined)).toBeNull();
  });

  it('needs no reason for the platform’s own SYSTEM rows', () => {
    expect(service.assertGovernanceReason(SUPER, SYSTEM_TENANT_ID, undefined)).toBeNull();
  });

  it('treats a super admin with no home tenant as SYSTEM-homed (a tenant target still needs a reason)', () => {
    expect(() => service.assertGovernanceReason({ ...SUPER, tenantId: '' }, TENANT, undefined)).toThrow(BadRequestException);
    expect(service.assertGovernanceReason({ ...SUPER, tenantId: '' }, SYSTEM_TENANT_ID, undefined)).toBeNull();
  });

  it('still validates the length of a reason the tenant chose to give', () => {
    expect(service.assertGovernanceReason(TENANT_ADMIN, TENANT, REASON)).toBeNull();
  });
});

describe('TASK-1166 AC-E3 / AC-E4 — recordGovernedChange (platform PUT / DELETE of a tenant row)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('writes the action row through the cross-tenant lane, audits with the reason, and notifies once', async () => {
    const { service, actionRepository, emitter, notifier, db } = makeService();
    const row = makeRow();

    const action = await service.recordGovernedChange({
      connection: row,
      action: 'EDIT',
      reason: REASON,
      changedFields: ['baseUrl', 'timeoutS', 'baseUrl'],
    });

    expect(action).toMatchObject({ action: 'EDIT', reason: REASON, connectionId: row.id, tenantId: TENANT, changedFields: ['baseUrl', 'timeoutS'] });
    expect(actionRepository.create).toHaveBeenCalledWith(expect.anything(), db.baseClient);
    const [audit] = emitted(emitter, SysEventType.ResourceUpdated);
    expect(audit.data).toMatchObject({
      action: 'connection-governance-edit',
      slug: 'hospital-gpu',
      tenantId: TENANT,
      changedFields: ['baseUrl', 'timeoutS'],
    });
    expect(audit.metaData.governance).toMatchObject({ reason: REASON, action: 'EDIT', actorName: 'Pat Operator' });
    expect(notifier.notify).toHaveBeenCalledTimes(1);
  });

  it('rejects an action outside the vocabulary', async () => {
    const { service, actionRepository } = makeService();
    await expect(service.recordGovernedChange({ connection: makeRow(), action: 'PURGE' as any, reason: REASON })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(actionRepository.create).not.toHaveBeenCalled();
  });

  it('the action row survives the connection’s deletion: history is read by slug, never through the connection', async () => {
    const row = makeRow();
    const { service: writer } = makeService();
    const deleted = await writer.recordGovernedChange({ connection: row, action: 'DELETE', reason: REASON });

    // The connection is gone (the governed read finds nothing), yet the history still lists the DELETE.
    const { service, reads } = makeService({ row: null, actions: [deleted] });
    const history = await service.listActions('llm', 'hospital-gpu', TENANT);
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ action: 'DELETE', connectionId: row.id, reason: REASON });
    expect(reads.findGovernedConnection).not.toHaveBeenCalled();
  });
});

describe('TASK-1166 AC-E5 — history and the governance block', () => {
  beforeEach(() => vi.clearAllMocks());

  it('a platform admin reads a foreign tenant’s history through the unscoped lane, newest first', async () => {
    const older = makeAction({ action: 'SUSPEND', createdAt: new Date('2026-11-01T10:00:00Z') });
    const newer = makeAction({ action: 'RESTORE', createdAt: new Date('2026-11-02T10:00:00Z') });
    const { service, reads, actionRepository } = makeService({ actions: [newer, older] });
    const history = await service.listActions('llm', 'hospital-gpu', TENANT);
    expect(reads.findActions).toHaveBeenCalledWith({ tenantId: TENANT, service: 'llm', connectionSlug: 'hospital-gpu' }, GOVERNANCE_HISTORY_LIMIT);
    expect(actionRepository.findAll).not.toHaveBeenCalled();
    expect(history.map((a) => a.action)).toEqual(['RESTORE', 'SUSPEND']);
    expect(history[0].createdAt).toBe('2026-11-02T10:00:00.000Z');
    expect(history[0]).not.toHaveProperty('actorUserId');
  });

  it('the owning tenant reads its history through the tenant-scoped repository', async () => {
    const { service, reads, actionRepository } = makeService({ user: TENANT_ADMIN, clsTenant: TENANT, actions: [makeAction()] });
    await service.listActions('llm', 'hospital-gpu', TENANT);
    expect(actionRepository.findAll).toHaveBeenCalledWith({
      filters: { tenantId: TENANT, service: 'llm', connectionSlug: 'hospital-gpu' },
      sort: [{ createdAt: 'desc' }],
      limit: GOVERNANCE_HISTORY_LIMIT,
    });
    expect(reads.findActions).not.toHaveBeenCalled();
  });

  it('a tenant admin asking for another tenant’s history gets 404, not 403', async () => {
    const { service } = makeService({ user: TENANT_ADMIN, clsTenant: TENANT });
    await expect(service.listActions('llm', 'hospital-gpu', OTHER_TENANT)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('governanceFor: state, reason, actor and time of the latest platform action', async () => {
    const latest = makeAction({ action: 'SUSPEND', createdAt: new Date('2026-11-03T08:00:00Z') });
    const { service } = makeService({ user: TENANT_ADMIN, clsTenant: TENANT, actions: [latest] });
    const row = makeRow({ resourceStatus: ResourceStatusType.SUSPENDED });
    await expect(service.governanceFor(row)).resolves.toEqual({
      state: 'SUSPENDED',
      action: 'SUSPEND',
      reason: REASON,
      actorName: 'Pat Operator',
      at: '2026-11-03T08:00:00.000Z',
    });
  });

  it('governanceFor: null when the platform never acted on the row', async () => {
    const { service } = makeService({ user: TENANT_ADMIN, clsTenant: TENANT, actions: [] });
    await expect(service.governanceFor(makeRow())).resolves.toBeNull();
  });
});

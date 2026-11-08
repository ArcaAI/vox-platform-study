/**
 * TASK-1166 AC-E1 / AC-E5 / AC-E6 — the governance routes on `admin/providers`.
 *
 * The privilege rule (platform only for suspend/restore) and the reason rule live in the service; the
 * controller owns the `:service` guard and the tenant scoping, where 404-over-403 applies: a tenant
 * admin naming another tenant learns nothing about it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ProviderGovernanceController } from '../ai-provider-governance.controller';

type Ctx = { user?: { roles?: string[] | null; tenantId?: string } | null; tenantId?: string };
const SUPER: Ctx['user'] = { roles: ['SUPER_ADMIN'], tenantId: '00000000-0000-0000-0000-000000000000' };
const TENANT_ADMIN = (tenantId: string): Ctx['user'] => ({ roles: ['TENANT_ADMIN'], tenantId });
const REASON = { reason: 'Endpoint is leaking prompts to an unapproved region' };

function makeController(ctx: Ctx) {
  const service = { suspend: vi.fn(), restore: vi.fn(), listActions: vi.fn() };
  const cls = { get: vi.fn((key: string) => (ctx as Record<string, unknown>)[key]) };
  const controller = new ProviderGovernanceController(service as never, cls as never);
  return { controller, service };
}

describe('ProviderGovernanceController — suspend / restore', () => {
  beforeEach(() => vi.clearAllMocks());

  it('passes the platform admin’s ?tenantId and reason to the service', async () => {
    const { controller, service } = makeController({ user: SUPER, tenantId: '50000000-0000-0000-0000-000000000000' });
    await controller.suspend('llm', 'hospital-gpu', REASON, 't1');
    await controller.restore('llm', 'hospital-gpu', REASON, 't1');
    expect(service.suspend).toHaveBeenCalledWith('llm', 'hospital-gpu', 't1', REASON.reason);
    expect(service.restore).toHaveBeenCalledWith('llm', 'hospital-gpu', 't1', REASON.reason);
  });

  it('hands a tenant admin’s call to the service unscoped-checked, which answers 403 for every target', async () => {
    const { controller, service } = makeController({ user: TENANT_ADMIN('t1'), tenantId: 't1' });
    await controller.suspend('llm', 'hospital-gpu', REASON, 't2');
    // The controller does NOT turn a foreign tenantId into 404 here: suspend is a privilege the
    // tenant lacks for every row, so the service's row-independent 403 is the single answer.
    expect(service.suspend).toHaveBeenCalledWith('llm', 'hospital-gpu', 't2', REASON.reason);
  });

  it('400s an unknown service segment before reaching the service', async () => {
    const { controller, service } = makeController({ user: SUPER });
    await expect(controller.suspend('nope', 'x', REASON, 't1')).rejects.toBeInstanceOf(BadRequestException);
    expect(service.suspend).not.toHaveBeenCalled();
  });

  it('400s a platform admin with no tenant to act on', async () => {
    const { controller, service } = makeController({ user: { roles: ['SUPER_ADMIN'] } });
    await expect(controller.suspend('llm', 'x', REASON, undefined)).rejects.toBeInstanceOf(BadRequestException);
    expect(service.suspend).not.toHaveBeenCalled();
  });
});

describe('ProviderGovernanceController — history', () => {
  beforeEach(() => vi.clearAllMocks());

  it('pins a tenant admin to their own tenant', async () => {
    const { controller, service } = makeController({ user: TENANT_ADMIN('t1'), tenantId: 't1' });
    service.listActions.mockResolvedValue([]);
    await controller.listActions('llm', 'hospital-gpu', undefined);
    expect(service.listActions).toHaveBeenCalledWith('llm', 'hospital-gpu', 't1');
  });

  it('404s a tenant admin naming another tenant (404-over-403)', async () => {
    const { controller, service } = makeController({ user: TENANT_ADMIN('t1'), tenantId: 't1' });
    await expect(controller.listActions('llm', 'hospital-gpu', 't2')).rejects.toBeInstanceOf(NotFoundException);
    expect(service.listActions).not.toHaveBeenCalled();
  });

  it('lets a platform admin read any tenant’s history via ?tenantId', async () => {
    const { controller, service } = makeController({ user: SUPER });
    service.listActions.mockResolvedValue([]);
    await controller.listActions('stt', 'azure-research', 't9');
    expect(service.listActions).toHaveBeenCalledWith('stt', 'azure-research', 't9');
  });
});

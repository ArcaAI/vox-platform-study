/**
 * TASK-1143 AC-3, OD-4 — `consultation_live:<tenantId>` stream tickets. The redeeming route only
 * compares the scope to the tenant inside the ticket, so this mint decides who may hold one: the
 * suffix must be the caller's working tenant, and the caller must pass the monitor's own gate.
 */
import 'reflect-metadata';
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { ConsultationLiveAccessService } from '@arcaai/applications';
import { describe, expect, it, vi } from 'vitest';
import { AuthController } from '../auth.controller';

function build(options: { tenantId?: string | null; serviceAccount?: unknown; access?: unknown; findById?: ReturnType<typeof vi.fn> } = {}) {
  const tenantId = options.tenantId === undefined ? 'tenant-a' : options.tenantId;
  const values: Record<string, unknown> = { user: { id: 'admin-1', tenantId }, tenantId, serviceAccount: options.serviceAccount };
  const cls = { get: (key: string) => values[key] ?? null };
  const issueTicket = vi.fn(async (input: { scope: string }) => ({ ticket: 'tkt', expiresAt: 1, scope: input.scope }));
  const assertCanMonitor = vi.fn(async (caller: { tenantId: string }) => caller.tenantId);
  const findById = options.findById ?? vi.fn();
  const stub = () => ({}) as never;
  const controller = new AuthController(
    stub(),
    stub(),
    stub(),
    stub(),
    stub(),
    stub(),
    stub(),
    stub(),
    cls as never,
    { issueTicket, consumeTicket: vi.fn() } as never,
    stub(),
    stub(),
    stub(),
    stub(),
    stub(),
    { findById } as never,
    { lookupBinding: vi.fn() } as never,
    { getRun: vi.fn() } as never,
    { getJob: vi.fn() } as never,
    { buildAbility: vi.fn() } as never,
    undefined as never,
    undefined as never,
    undefined as never,
    (options.access === undefined ? { assertCanMonitor } : options.access) as ConsultationLiveAccessService,
  );
  return { controller, issueTicket, assertCanMonitor, findById };
}

describe('POST /auth/stream-ticket — consultation_live:<tenantId>', () => {
  it('mints for the working tenant, after the gate', async () => {
    const { controller, issueTicket, assertCanMonitor } = build();
    const issued = await controller.issueStreamTicket({ scope: 'consultation_live:tenant-a' });
    expect(assertCanMonitor).toHaveBeenCalledWith(expect.objectContaining({ tenantId: 'tenant-a', user: expect.objectContaining({ id: 'admin-1' }) }));
    expect(issueTicket).toHaveBeenCalledWith(expect.objectContaining({ userId: 'admin-1', tenantId: 'tenant-a', scope: 'consultation_live:tenant-a' }));
    expect(issued.scope).toBe('consultation_live:tenant-a');
  });

  it('never treats the suffix as a consultation id', async () => {
    const { controller, findById } = build();
    await controller.issueStreamTicket({ scope: 'consultation_live:tenant-a' });
    expect(findById).not.toHaveBeenCalled();
  });

  it('404s for another tenant and mints nothing', async () => {
    const { controller, issueTicket, assertCanMonitor } = build();
    await expect(controller.issueStreamTicket({ scope: 'consultation_live:tenant-b' })).rejects.toBeInstanceOf(NotFoundException);
    expect(issueTicket).not.toHaveBeenCalled();
    expect(assertCanMonitor).not.toHaveBeenCalled();
  });

  it('404s for an empty suffix', async () => {
    const { controller, issueTicket } = build();
    await expect(controller.issueStreamTicket({ scope: 'consultation_live:' })).rejects.toBeInstanceOf(NotFoundException);
    expect(issueTicket).not.toHaveBeenCalled();
  });

  it('403s a caller the gate refuses (a doctor, a department admin) and mints nothing', async () => {
    const access = { assertCanMonitor: vi.fn(async () => Promise.reject(new ForbiddenException())) };
    const { controller, issueTicket } = build({ access });
    await expect(controller.issueStreamTicket({ scope: 'consultation_live:tenant-a' })).rejects.toBeInstanceOf(ForbiddenException);
    expect(issueTicket).not.toHaveBeenCalled();
  });

  it('passes a super admin with no working tenant to the gate, whose refusal says so', async () => {
    const access = { assertCanMonitor: vi.fn(async () => Promise.reject(new BadRequestException())) };
    const { controller, issueTicket } = build({ tenantId: null, access });
    await expect(controller.issueStreamTicket({ scope: 'consultation_live:tenant-a' })).rejects.toBeInstanceOf(BadRequestException);
    expect(access.assertCanMonitor).toHaveBeenCalledWith(expect.objectContaining({ tenantId: null }));
    expect(issueTicket).not.toHaveBeenCalled();
  });

  it('fails closed when the gate is not wired', async () => {
    const { controller, issueTicket } = build({ access: null });
    await expect(controller.issueStreamTicket({ scope: 'consultation_live:tenant-a' })).rejects.toBeInstanceOf(ForbiddenException);
    expect(issueTicket).not.toHaveBeenCalled();
  });

  it('refuses a service account: a ticket restores a user', async () => {
    const { controller, issueTicket } = build({ serviceAccount: { id: 'sa-1' } });
    await expect(controller.issueStreamTicket({ scope: 'consultation_live:tenant-a' })).rejects.toBeInstanceOf(ForbiddenException);
    expect(issueTicket).not.toHaveBeenCalled();
  });
});

describe('POST /auth/stream-ticket — consultation_live_transcript:<consultationId>', () => {
  const SCOPE = 'consultation_live_transcript:c-1';

  it('mints for a consultation of the working tenant, after the gate', async () => {
    const findById = vi.fn(async () => ({ tenantId: 'tenant-a' }));
    const { controller, issueTicket, assertCanMonitor } = build({ findById });
    await controller.issueStreamTicket({ scope: SCOPE });
    expect(findById).toHaveBeenCalledWith('c-1');
    expect(assertCanMonitor).toHaveBeenCalledWith(expect.objectContaining({ tenantId: 'tenant-a', user: expect.objectContaining({ id: 'admin-1' }) }));
    expect(issueTicket).toHaveBeenCalledWith(expect.objectContaining({ tenantId: 'tenant-a', scope: SCOPE }));
  });

  it('answers 404 for another tenant`s consultation, and mints nothing', async () => {
    const { controller, issueTicket, assertCanMonitor } = build({ findById: vi.fn(async () => ({ tenantId: 'tenant-b' })) });
    await expect(controller.issueStreamTicket({ scope: SCOPE })).rejects.toBeInstanceOf(NotFoundException);
    expect(assertCanMonitor).not.toHaveBeenCalled();
    expect(issueTicket).not.toHaveBeenCalled();
  });

  it('refuses a role outside the gate, and mints nothing', async () => {
    const assertCanMonitor = vi.fn(async () => Promise.reject(new ForbiddenException()));
    const { controller, issueTicket } = build({ access: { assertCanMonitor }, findById: vi.fn(async () => ({ tenantId: 'tenant-a' })) });
    await expect(controller.issueStreamTicket({ scope: SCOPE })).rejects.toBeInstanceOf(ForbiddenException);
    expect(issueTicket).not.toHaveBeenCalled();
  });

  it('refuses a service account, and mints nothing', async () => {
    const { controller, issueTicket } = build({ serviceAccount: { id: 'sa-1' }, findById: vi.fn(async () => ({ tenantId: 'tenant-a' })) });
    await expect(controller.issueStreamTicket({ scope: SCOPE })).rejects.toBeInstanceOf(ForbiddenException);
    expect(issueTicket).not.toHaveBeenCalled();
  });

  it('fails closed when the gate is not wired', async () => {
    const { controller, issueTicket } = build({ access: null, findById: vi.fn(async () => ({ tenantId: 'tenant-a' })) });
    await expect(controller.issueStreamTicket({ scope: SCOPE })).rejects.toBeInstanceOf(ForbiddenException);
    expect(issueTicket).not.toHaveBeenCalled();
  });
});

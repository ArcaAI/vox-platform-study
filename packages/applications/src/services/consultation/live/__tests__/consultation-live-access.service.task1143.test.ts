/**
 * TASK-1143 OD-4 — who may watch a tenant's sessions: a super admin or a tenant admin of the working
 * tenant. A ticket restores a user with NO roles, so the session list cannot be the only witness of
 * a super admin.
 */
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { CONSULTATION_LIVE_FORBIDDEN_CODE, CONSULTATION_LIVE_TENANT_REQUIRED_CODE } from '@arcaai/types';
import { describe, expect, it, vi } from 'vitest';
import { ConsultationLiveAccessService } from '../consultation-live-access.service';

function make(options: { superAdminAnywhere?: boolean; tenantRoles?: Record<string, string[]>; rolesFail?: boolean } = {}) {
  const repository = {
    hasEnabledSuperAdminAssignmentUnscoped: vi.fn(async () => options.superAdminAnywhere === true),
    findAll: vi.fn(async ({ where }: { where: { tenantId: string } }) => {
      if (options.rolesFail) throw new Error('db down');
      return (options.tenantRoles?.[where.tenantId] ?? []).map((name) => ({ Roles: [{ name }] }));
    }),
  };
  return { service: new ConsultationLiveAccessService(repository as never), repository };
}

const refusal = async (promise: Promise<unknown>) => {
  try {
    await promise;
    return null;
  } catch (error) {
    return error as ForbiddenException;
  }
};

describe('assertCanMonitor', () => {
  it('admits a tenant admin of the working tenant, and answers with that tenant', async () => {
    const { service } = make({ tenantRoles: { 'tenant-a': ['TENANT_ADMIN'] } });
    await expect(service.assertCanMonitor({ user: { id: 'u-1' }, tenantId: 'tenant-a' })).resolves.toBe('tenant-a');
  });

  it('admits a super admin from the session', async () => {
    const { service, repository } = make();
    await expect(service.assertCanMonitor({ user: { id: 'u-1', roles: ['SUPER_ADMIN'] }, tenantId: 'tenant-a' })).resolves.toBe('tenant-a');
    expect(repository.hasEnabledSuperAdminAssignmentUnscoped).not.toHaveBeenCalled();
  });

  it('admits a ticket-restored super admin, whose session carries no roles', async () => {
    const { service } = make({ superAdminAnywhere: true });
    await expect(service.assertCanMonitor({ user: { id: 'u-1' }, tenantId: 'tenant-a' })).resolves.toBe('tenant-a');
  });

  it('refuses a service account: OD-4 names people only', async () => {
    const { service } = make();
    const error = await refusal(service.assertCanMonitor({ user: null, serviceAccount: { id: 'sa-1' }, tenantId: 'tenant-a' }));
    expect(error).toBeInstanceOf(ForbiddenException);
    expect((error as ForbiddenException).getResponse()).toMatchObject({ code: CONSULTATION_LIVE_FORBIDDEN_CODE });
  });

  it('refuses a service account even with a super admin bound to it', async () => {
    const { service } = make({ superAdminAnywhere: true });
    expect(await refusal(service.assertCanMonitor({ user: { id: 'u-1', roles: ['SUPER_ADMIN'] }, serviceAccount: { id: 'sa-1' }, tenantId: 'tenant-a' }))).toBeInstanceOf(
      ForbiddenException,
    );
  });

  it.each(['DOCTOR', 'DEPARTMENT_ADMIN'])('refuses a %s with 403', async (role) => {
    const { service } = make({ tenantRoles: { 'tenant-a': [role] } });
    const error = await refusal(service.assertCanMonitor({ user: { id: 'u-1', roles: [role] }, tenantId: 'tenant-a' }));
    expect(error).toBeInstanceOf(ForbiddenException);
    expect((error as ForbiddenException).getResponse()).toMatchObject({ code: CONSULTATION_LIVE_FORBIDDEN_CODE });
  });

  it('refuses a tenant admin of ANOTHER tenant', async () => {
    const { service } = make({ tenantRoles: { 'tenant-b': ['TENANT_ADMIN'] } });
    expect(await refusal(service.assertCanMonitor({ user: { id: 'u-1', roles: ['TENANT_ADMIN'] }, tenantId: 'tenant-a' }))).toBeInstanceOf(ForbiddenException);
  });

  it('fails closed when roles cannot be read', async () => {
    const { service } = make({ rolesFail: true });
    expect(await refusal(service.assertCanMonitor({ user: { id: 'u-1' }, tenantId: 'tenant-a' }))).toBeInstanceOf(ForbiddenException);
  });

  it('fails closed when the super-admin read fails and no tenant role admits', async () => {
    const { service, repository } = make();
    repository.hasEnabledSuperAdminAssignmentUnscoped.mockRejectedValue(new Error('db down'));
    expect(await refusal(service.assertCanMonitor({ user: { id: 'u-1' }, tenantId: 'tenant-a' }))).toBeInstanceOf(ForbiddenException);
  });

  it('refuses no user at all', async () => {
    const { service } = make();
    expect(await refusal(service.assertCanMonitor({ user: null, tenantId: 'tenant-a' }))).toBeInstanceOf(ForbiddenException);
  });

  it('asks a super admin with no working tenant to choose one, rather than answering for all tenants', async () => {
    const { service } = make();
    for (const tenantId of [null, undefined, '']) {
      const error = await refusal(service.assertCanMonitor({ user: { id: 'u-1', roles: ['SUPER_ADMIN'] }, tenantId }));
      expect(error).toBeInstanceOf(BadRequestException);
      expect((error as BadRequestException).getResponse()).toMatchObject({ code: CONSULTATION_LIVE_TENANT_REQUIRED_CODE });
    }
  });

  it('gives a non-admin with no tenant the 403, not the 400', async () => {
    const { service } = make();
    expect(await refusal(service.assertCanMonitor({ user: { id: 'u-1' }, tenantId: null }))).toBeInstanceOf(ForbiddenException);
  });
});

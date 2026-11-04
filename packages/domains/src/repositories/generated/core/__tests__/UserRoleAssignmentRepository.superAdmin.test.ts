/**
 * TASK-1114 OD-14 — `UserRoleAssignmentRepository.hasEnabledSuperAdminAssignmentUnscoped`.
 *
 * `UserRoleAssignment` is TENANT-SCOPED (`tenant-scope.ts`), and a super admin's SUPER_ADMIN row
 * lives in the SYSTEM tenant. A ticket-restored SSE request carries no roles and a WORKING tenant,
 * so the scoped client filters that row out and the run-trace audience check refused every super
 * admin. This read answers one question — does THIS user hold an enabled SUPER_ADMIN assignment in
 * any tenant — on the unscoped base client (the `RbacRoleRepository.unscopedDelegate` precedent).
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it, vi } from 'vitest';
import { UserRoleAssignmentRepository } from '../UserRoleAssignmentRepository';

function build(count: number) {
  const unscopedCount = vi.fn(async () => count);
  const scopedFindMany = vi.fn(async () => []);
  const unitOfWork = { getDatabaseService: () => ({ userRoleAssignment: { findMany: scopedFindMany } }) } as any;
  const databaseService = { baseClient: { userRoleAssignment: { count: unscopedCount } } } as any;
  return { repository: new UserRoleAssignmentRepository(unitOfWork, databaseService), unscopedCount, scopedFindMany };
}

describe('UserRoleAssignmentRepository.hasEnabledSuperAdminAssignmentUnscoped', () => {
  it('counts the user’s own ENABLED SUPER_ADMIN assignments on the UNSCOPED client, in any tenant', async () => {
    const { repository, unscopedCount, scopedFindMany } = build(1);
    await expect(repository.hasEnabledSuperAdminAssignmentUnscoped('user-1')).resolves.toBe(true);
    expect(unscopedCount).toHaveBeenCalledWith({ where: { userId: 'user-1', resourceStatus: 'ENABLED', Role: { name: 'SUPER_ADMIN' } } });
    expect(scopedFindMany).not.toHaveBeenCalled();
  });

  it('is false when the user holds none', async () => {
    const { repository } = build(0);
    await expect(repository.hasEnabledSuperAdminAssignmentUnscoped('user-1')).resolves.toBe(false);
  });

  it('never reads without a user id', async () => {
    const { repository, unscopedCount } = build(1);
    await expect(repository.hasEnabledSuperAdminAssignmentUnscoped('')).resolves.toBe(false);
    expect(unscopedCount).not.toHaveBeenCalled();
  });
});

describe('UserRoleAssignmentRepository.hasEnabledAdminAssignmentOutsideTenantUnscoped', () => {
  it('counts built-in admin rows outside the working tenant on the unscoped client', async () => {
    const { repository, unscopedCount, scopedFindMany } = build(1);
    await expect(repository.hasEnabledAdminAssignmentOutsideTenantUnscoped('user-1', 'tenant-a')).resolves.toBe(true);
    expect(unscopedCount).toHaveBeenCalledWith({
      where: {
        userId: 'user-1',
        resourceStatus: 'ENABLED',
        Role: { name: { in: ['TENANT_ADMIN', 'DEPARTMENT_ADMIN'] } },
        tenantId: { not: 'tenant-a' },
      },
    });
    expect(scopedFindMany).not.toHaveBeenCalled();
  });

  it('is false when the user holds none', async () => {
    const { repository } = build(0);
    await expect(repository.hasEnabledAdminAssignmentOutsideTenantUnscoped('user-1', 'tenant-a')).resolves.toBe(false);
  });
});

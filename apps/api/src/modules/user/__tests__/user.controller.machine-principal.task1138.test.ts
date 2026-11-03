/**
 * TASK-1138 AC-4 — bulk `assign-role` by a machine principal.
 *
 * The real guard stack gates a service account and then discards its ability, so
 * `@UserAbility()` is undefined on this path. That is why the bulk arm refuses a
 * machine outright today; this pins it. If an ability ever does reach this arm,
 * the per-item guards in `UserRoleAssignmentService.create` are what stop the
 * grant, so the second case pins that a refusal there writes and reports a failure.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ForbiddenException } from '@nestjs/common';
import { UserController } from '../user.controller';

const TENANT = 'tenant-1';

describe('TASK-1138 POST admin/users/bulk-actions assign-role by a service account', () => {
  const userRoleAssignmentService = { create: vi.fn(), findActiveTenantIdsForUser: vi.fn() };
  const userService = { fetchById: vi.fn() };
  let controller: UserController;

  beforeEach(() => {
    vi.clearAllMocks();
    userRoleAssignmentService.findActiveTenantIdsForUser.mockResolvedValue([TENANT]);
    userService.fetchById.mockResolvedValue({ id: 'target' });
    const cls = { get: vi.fn((key: string) => (key === 'tenantId' ? TENANT : key === 'serviceAccount' ? { id: 'sa-1', roles: [] } : undefined)) };
    controller = new UserController(
      userService as any,
      {} as any,
      {} as any,
      userRoleAssignmentService as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      cls as any,
    );
  });

  it('AC-4: refuses when the request carries no ability, before any item is touched', async () => {
    await expect(controller.bulkActions({ action: 'assign-role', ids: ['target'], roleId: 'role-super' } as any, undefined)).rejects.toBeInstanceOf(
      ForbiddenException,
    );

    expect(userRoleAssignmentService.create).not.toHaveBeenCalled();
  });

  it('AC-4: if an ability ever reaches this arm, a refusal from the service guard is reported per item', async () => {
    userRoleAssignmentService.create.mockRejectedValue(new ForbiddenException('Only a SUPER_ADMIN may assign the SUPER_ADMIN role'));
    const ability = { can: vi.fn(() => true) };

    const result = await controller.bulkActions({ action: 'assign-role', ids: ['target'], roleId: 'role-super' } as any, ability as any);

    expect(result).toMatchObject({ total: 1, succeeded: 0, failed: 1 });
  });
});

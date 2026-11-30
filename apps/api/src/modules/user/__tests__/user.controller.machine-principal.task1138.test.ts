/**
 * TASK-1138 AC-4 — bulk `assign-role` by a machine principal.
 *
 * AC-4 decided that a machine gets no bulk path to a role at all: 403 before any item
 * is touched. That once held only by accident — the guard stack discarded a service
 * account's ability, so `@UserAbility()` was undefined here. Since `8d287620c`
 * (2026-11-18) the guard publishes the account's ability, which made the arm answer
 * 200 with a per-item failure instead. The refusal is now explicit, and it must hold
 * whether or not an ability reaches the arm. For a HUMAN caller holding the ability,
 * the per-item guards in `UserRoleAssignmentService.create` stop the grant, and the
 * last case pins that such a refusal writes nothing and is reported per item.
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

  it('AC-4: refuses a service account whose ability IS published, before any item is touched', async () => {
    const ability = { can: vi.fn(() => true) };

    await expect(controller.bulkActions({ action: 'assign-role', ids: ['target'], roleId: 'role-super' } as any, ability as any)).rejects.toBeInstanceOf(
      ForbiddenException,
    );

    expect(userRoleAssignmentService.create).not.toHaveBeenCalled();
  });

  it('a human caller holding the ability gets a service-guard refusal reported per item', async () => {
    const humanCls = { get: vi.fn((key: string) => (key === 'tenantId' ? TENANT : key === 'user' ? { id: 'admin-1', roles: [] } : undefined)) };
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
      humanCls as any,
    );
    userRoleAssignmentService.create.mockRejectedValue(new ForbiddenException('Only a SUPER_ADMIN may assign the SUPER_ADMIN role'));
    const ability = { can: vi.fn(() => true) };

    const result = await controller.bulkActions({ action: 'assign-role', ids: ['target'], roleId: 'role-super' } as any, ability as any);

    expect(result).toMatchObject({ total: 1, succeeded: 0, failed: 1 });
  });
});

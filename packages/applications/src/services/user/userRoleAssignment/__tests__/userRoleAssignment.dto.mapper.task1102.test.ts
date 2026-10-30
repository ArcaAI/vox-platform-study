import { describe, expect, it } from 'vitest';
import { UserRoleAssignmentEntity } from '@arcaai/domains';

import { UserRoleAssignmentDtoMapper } from '../userRoleAssignment.dto.mapper';

// TASK-1102 W3 integration — the console reads a DEPARTMENT_ADMIN's departments back from the
// role-assignment response (D-W0-1 c: they live in `scopeOverrides.departmentIds`).
function entity(scopeOverrides: unknown): UserRoleAssignmentEntity {
  return new UserRoleAssignmentEntity({
    id: 'ura-1',
    tenantId: 'tenant-1',
    userId: 'user-1',
    roleId: 'role-dept-admin',
    User: null,
    Roles: [],
    scopeOverrides: scopeOverrides as never,
    createdAt: new Date('2026-10-30T00:00:00Z'),
    updatedAt: new Date('2026-10-30T00:00:00Z'),
  } as never);
}

describe('UserRoleAssignmentDtoMapper.ToResponse — scopeOverrides (TASK-1102)', () => {
  it('exposes the administered departments', () => {
    const response = UserRoleAssignmentDtoMapper.ToResponse(entity({ departmentIds: ['d-1', 'd-2'] }));

    expect(response.scopeOverrides).toEqual({ departmentIds: ['d-1', 'd-2'] });
  });

  it('is null when the assignment has no overrides, or they are not an object', () => {
    expect(UserRoleAssignmentDtoMapper.ToResponse(entity(null)).scopeOverrides).toBeNull();
    expect(UserRoleAssignmentDtoMapper.ToResponse(entity(['d-1'])).scopeOverrides).toBeNull();
  });

  it('keeps scopeOverrides read-only on the entity (no setter, so change tracking never writes it)', () => {
    const descriptor = Object.getOwnPropertyDescriptor(UserRoleAssignmentEntity.prototype, 'scopeOverrides');

    expect(descriptor?.get).toBeTypeOf('function');
    expect(descriptor?.set).toBeUndefined();
  });
});

/**
 * TASK-1139 AC-4, AC-8 — the tier check looks at what a role grants, including through parents;
 * and `DELETE admin/users/:id/roles/:assignmentId` honours `:id` and refuses a SUPER_ADMIN row.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { DataNotFoundException } from '@arcaai/exceptions';
import { UserRoleAssignmentService } from '../userRoleAssignment.service';
import { roleGraphClient, seededRole, type GraphRole } from '../../../../authorization/__tests__/seed-role-graph.task1139';

vi.mock('@arcaai/domains', async () => {
  const actual = await vi.importActual('@arcaai/domains');
  return {
    ...actual,
    UserRoleAssignmentFactory: {
      CreateUserRoleAssignment: vi.fn((data) => ({ ...data, id: 'new-assignment', toObject: () => ({ id: 'new-assignment' }) })),
    },
  };
});

const TENANT = 'tenant-1';
const TENANT_ADMIN = { id: 'ta-1', roles: ['TENANT_ADMIN'] };
const SUPER_ADMIN = { id: 'sa-1', roles: ['SUPER_ADMIN'] };
const SERVICE_ACCOUNT = { id: 'svc-1', clientId: 'alaas', scopes: ['svc:admin:user:write'], roles: [], workingTenantId: TENANT };

const OWN: Omit<GraphRole, 'id' | 'name'> = { tenantId: TENANT, isSystemRole: false, parentRoleId: null, policies: [] };
const PLAIN_CUSTOM: GraphRole = { ...OWN, id: 'plain', name: 'CARE_LEAD', policies: ['user-profile-own'] };
const CLONE_OF_SUPER: GraphRole = { ...OWN, id: 'clone', name: 'NOT_SUPER', policies: seededRole('SUPER_ADMIN').policies };
const STUDIO_ONLY: GraphRole = { ...OWN, id: 'studio', name: 'DB_TOOLS', policies: ['prisma-studio-manage'] };
const CHILD_OF_SUPER: GraphRole = { ...OWN, id: 'child', name: 'CHILD', parentRoleId: seededRole('SUPER_ADMIN').id };
const GRANDCHILD: GraphRole = { ...OWN, id: 'grandchild', name: 'GRANDCHILD', parentRoleId: CHILD_OF_SUPER.id };

const graph = roleGraphClient([PLAIN_CUSTOM, CLONE_OF_SUPER, STUDIO_ONLY, CHILD_OF_SUPER, GRANDCHILD]);
const names = new Map([PLAIN_CUSTOM, CLONE_OF_SUPER, STUDIO_ONLY, CHILD_OF_SUPER, GRANDCHILD, seededRole('SUPER_ADMIN'), seededRole('TENANT_ADMIN'), seededRole('DOCTOR')].map((r) => [r.id, r.name]));

const FOREIGN_ROLE_ID = 'foreign-custom';

const mockClsService = { get: vi.fn(), set: vi.fn() };
const mockRepository = { findById: vi.fn(), findFirst: vi.fn(), create: vi.fn(), softDelete: vi.fn() };
const mockDatabaseService = {
  baseClient: {
    role: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => ({
        name: names.get(where.id),
        tenantId: where.id === FOREIGN_ROLE_ID ? 'tenant-2' : TENANT,
      })),
      findMany: graph.role.findMany,
    },
    userRoleAssignment: { findMany: vi.fn().mockResolvedValue([]), findFirst: vi.fn() },
  },
};

function withContext(context: Record<string, unknown>) {
  mockClsService.get.mockImplementation((key: string) => context[key] ?? null);
}

describe('TASK-1139 UserRoleAssignmentService', () => {
  let service: UserRoleAssignmentService;

  beforeEach(() => {
    vi.clearAllMocks();
    withContext({ user: TENANT_ADMIN, tenantId: TENANT });
    mockRepository.findFirst.mockRejectedValue(new DataNotFoundException('UserRoleAssignment', 'none'));
    mockRepository.create.mockResolvedValue({ id: 'written', userId: 'target', toObject: () => ({ id: 'written' }) });
    mockRepository.softDelete.mockResolvedValue({ id: 'removed', userId: 'target', toObject: () => ({ id: 'removed' }) });
    mockDatabaseService.baseClient.userRoleAssignment.findMany.mockResolvedValue([]);
    service = new UserRoleAssignmentService(mockRepository as never, { emit: vi.fn() } as never, mockClsService as never, mockDatabaseService as never);
  });

  describe('AC-4 create', () => {
    it.each([
      ['a clone of SUPER_ADMIN under another name', CLONE_OF_SUPER.id],
      ['a role holding only prisma-studio-manage', STUDIO_ONLY.id],
      ['a role whose parent is SUPER_ADMIN', CHILD_OF_SUPER.id],
      ['a role two steps from SUPER_ADMIN', GRANDCHILD.id],
      ['SUPER_ADMIN itself', seededRole('SUPER_ADMIN').id],
    ])('refuses %s, for a tenant admin and a service account', async (_name, roleId) => {
      await expect(service.create({ userId: 'target', roleId } as never)).rejects.toBeInstanceOf(ForbiddenException);
      withContext({ serviceAccount: SERVICE_ACCOUNT, tenantId: TENANT });
      await expect(service.create({ userId: 'target', roleId } as never)).rejects.toBeInstanceOf(ForbiddenException);
      expect(mockRepository.create).not.toHaveBeenCalled();
    });

    it.each([
      ['TENANT_ADMIN', seededRole('TENANT_ADMIN').id],
      ['DOCTOR', seededRole('DOCTOR').id],
      ['a plain custom role', PLAIN_CUSTOM.id],
    ])('still assigns %s', async (_name, roleId) => {
      await service.create({ userId: 'target', roleId } as never);
      expect(mockRepository.create).toHaveBeenCalledTimes(1);
    });

    it('reads another tenant\'s custom role as not found, for a tenant admin and a service account', async () => {
      await expect(service.create({ userId: 'target', roleId: FOREIGN_ROLE_ID } as never)).rejects.toBeInstanceOf(NotFoundException);
      withContext({ serviceAccount: SERVICE_ACCOUNT, tenantId: TENANT });
      await expect(service.create({ userId: 'target', roleId: FOREIGN_ROLE_ID } as never)).rejects.toBeInstanceOf(NotFoundException);
      expect(mockRepository.create).not.toHaveBeenCalled();
    });

    it('a human SUPER_ADMIN still assigns a role that reaches a platform-only policy', async () => {
      withContext({ user: SUPER_ADMIN, tenantId: TENANT });
      await service.create({ userId: 'target', roleId: CLONE_OF_SUPER.id } as never);
      expect(mockRepository.create).toHaveBeenCalledTimes(1);
    });

    it('a path with no principal still assigns it (bootstrap)', async () => {
      withContext({ tenantId: TENANT });
      await service.create({ userId: 'target', roleId: CLONE_OF_SUPER.id } as never);
      expect(mockRepository.create).toHaveBeenCalledTimes(1);
    });
  });

  describe('AC-8 removal', () => {
    const row = (overrides: Record<string, unknown> = {}) => ({ id: 'a-1', userId: 'target', roleId: PLAIN_CUSTOM.id, tenantId: TENANT, ...overrides });

    it('a tenant admin may not remove a SUPER_ADMIN row', async () => {
      mockRepository.findById.mockResolvedValue(row({ roleId: seededRole('SUPER_ADMIN').id }));
      await expect(service.deleteById('a-1', 'target')).rejects.toBeInstanceOf(ForbiddenException);
      expect(mockRepository.softDelete).not.toHaveBeenCalled();
    });

    it('a row belonging to another user is the same 404 as an unknown id', async () => {
      mockRepository.findById.mockResolvedValue(row({ userId: 'someone-else' }));
      await expect(service.deleteById('a-1', 'target')).rejects.toBeInstanceOf(DataNotFoundException);
      expect(mockRepository.softDelete).not.toHaveBeenCalled();
    });

    it('a row in another tenant is a 404 even if the read ever returned it', async () => {
      mockRepository.findById.mockResolvedValue(row({ tenantId: 'tenant-2' }));
      await expect(service.deleteById('a-1', 'target')).rejects.toBeInstanceOf(DataNotFoundException);
      expect(mockRepository.softDelete).not.toHaveBeenCalled();
    });

    it('a service account gets the same refusal on a row of another user', async () => {
      withContext({ serviceAccount: SERVICE_ACCOUNT, tenantId: TENANT });
      mockRepository.findById.mockResolvedValue(row({ userId: 'someone-else' }));
      await expect(service.deleteById('a-1', 'target')).rejects.toBeInstanceOf(DataNotFoundException);
      expect(mockRepository.softDelete).not.toHaveBeenCalled();
    });

    it('a tenant admin removes an ordinary role of that user', async () => {
      mockRepository.findById.mockResolvedValue(row());
      await service.deleteById('a-1', 'target');
      expect(mockRepository.softDelete).toHaveBeenCalledWith('a-1');
    });

    it('a tenant admin may remove a role made before the fix: taking away a grant is the safe direction', async () => {
      mockRepository.findById.mockResolvedValue(row({ roleId: CLONE_OF_SUPER.id }));
      await service.deleteById('a-1', 'target');
      expect(mockRepository.softDelete).toHaveBeenCalledWith('a-1');
    });

    it('a human SUPER_ADMIN is unchanged', async () => {
      withContext({ user: SUPER_ADMIN, tenantId: TENANT });
      await service.deleteById('a-1', 'target');
      expect(mockRepository.findById).not.toHaveBeenCalled();
      expect(mockRepository.softDelete).toHaveBeenCalledWith('a-1');
    });
  });
});

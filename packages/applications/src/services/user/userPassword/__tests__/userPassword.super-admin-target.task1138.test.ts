/**
 * TASK-1138 D1 — a reset is a takeover when the target holds SUPER_ADMIN.
 *
 * `mode: temporary` hands the caller a plaintext password and `mode: link` a raw
 * token. `assertUserInScope` only proves the target is in the caller's tenant: a
 * platform account with no working tenant acts on SYSTEM, where the seeded super
 * admin's row lives, so tenant scope passes for it.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ForbiddenException } from '@nestjs/common';
import { UserPasswordService } from '../userPassword.service';

const TENANT = 'tenant-1';
const SYSTEM_TENANT = '00000000-0000-0000-0000-000000000000';
const TARGET = 'target-user';
const SERVICE_ACCOUNT = { id: 'sa-1', clientId: 'alaas', scopes: ['svc:admin:user:write'], roles: [], workingTenantId: TENANT };

const mockClsService = { get: vi.fn(), set: vi.fn() };
const mockUserRepository = { findById: vi.fn(), update: vi.fn() };
const mockTokenRepository = { create: vi.fn(), findActiveForUser: vi.fn(), update: vi.fn() };
const hasEnabledSuperAdminAssignmentUnscoped = vi.fn();

function withContext(context: Record<string, unknown>) {
  mockClsService.get.mockImplementation((key: string) => context[key] ?? null);
}

const CALLERS_WHO_MAY_NOT_TOUCH_A_HOLDER: Array<[string, Record<string, unknown>]> = [
  ['tenant-bound service account', { serviceAccount: SERVICE_ACCOUNT, tenantId: TENANT }],
  ['platform account with no working tenant', { serviceAccount: { ...SERVICE_ACCOUNT, workingTenantId: SYSTEM_TENANT }, tenantId: SYSTEM_TENANT }],
  ['platform account with the superAdmin flag', { serviceAccount: { ...SERVICE_ACCOUNT, roles: ['SUPER_ADMIN'] }, tenantId: TENANT }],
  ['machine beside an elevated session', { serviceAccount: SERVICE_ACCOUNT, tenantId: TENANT, user: { id: undefined, roles: ['SUPER_ADMIN'] } }],
  ['API key', { apiKey: { id: 'key-1', scopes: [] }, tenantId: TENANT }],
  ['API key bound to the holder', { apiKey: { id: 'key-1', scopes: [] }, user: { id: TARGET, tenantId: TENANT }, tenantId: TENANT }],
  ['human TENANT_ADMIN', { user: { id: 'u-1', roles: ['TENANT_ADMIN'] }, tenantId: TENANT }],
];

describe('TASK-1138 admin password reset on a SUPER_ADMIN target', () => {
  let service: UserPasswordService;

  beforeEach(() => {
    vi.clearAllMocks();
    hasEnabledSuperAdminAssignmentUnscoped.mockResolvedValue(true);
    mockUserRepository.findById.mockResolvedValue({ id: TARGET, UserProfile: { email: null } });
    mockUserRepository.update.mockResolvedValue({ id: TARGET });
    mockTokenRepository.findActiveForUser.mockResolvedValue([]);
    mockTokenRepository.create.mockResolvedValue({ id: 'token-1' });
    service = new UserPasswordService(
      mockUserRepository as never,
      {} as never,
      mockTokenRepository as never,
      { hash: vi.fn(async (pw: string) => `hashed::${pw}`) } as never,
      { getValueWithDefault: vi.fn(<T>(_key: string, defaultValue: T): T => defaultValue) } as never,
      { emit: vi.fn() } as never,
      mockClsService as never,
      undefined,
      undefined,
      { hasEnabledAdminAssignmentOutsideTenantUnscoped: vi.fn(async () => false), hasEnabledSuperAdminAssignmentUnscoped } as never,
    );
  });

  describe.each(CALLERS_WHO_MAY_NOT_TOUCH_A_HOLDER)('%s', (_name, context) => {
    beforeEach(() => withContext(context));

    it('setTemporaryPassword is 403, and nothing is written or returned', async () => {
      await expect(service.setTemporaryPassword(TARGET)).rejects.toBeInstanceOf(ForbiddenException);

      expect(mockUserRepository.update).not.toHaveBeenCalled();
    });

    it('createResetLink is 403, and no token is minted', async () => {
      await expect(service.createResetLink(TARGET)).rejects.toBeInstanceOf(ForbiddenException);

      expect(mockTokenRepository.create).not.toHaveBeenCalled();
    });
  });

  it('a human SUPER_ADMIN can still reset a holder, with no guard read', async () => {
    withContext({ user: { id: 'u-2', roles: ['SUPER_ADMIN'] } });

    await expect(service.setTemporaryPassword(TARGET)).resolves.toHaveProperty('temporaryPassword');
    await expect(service.createResetLink(TARGET)).resolves.toHaveProperty('token');

    expect(hasEnabledSuperAdminAssignmentUnscoped).not.toHaveBeenCalled();
  });

  it('a holder acting on their own account is not refused', async () => {
    withContext({ user: { id: TARGET, roles: ['TENANT_ADMIN'] }, tenantId: TENANT });

    await expect(service.setTemporaryPassword(TARGET)).resolves.toHaveProperty('temporaryPassword');
  });

  it('a path with no principal is unchanged', async () => {
    withContext({});

    await expect(service.setTemporaryPassword(TARGET)).resolves.toHaveProperty('temporaryPassword');

    expect(hasEnabledSuperAdminAssignmentUnscoped).not.toHaveBeenCalled();
  });

  describe('a target who does not hold SUPER_ADMIN', () => {
    beforeEach(() => hasEnabledSuperAdminAssignmentUnscoped.mockResolvedValue(false));

    it('a tenant admin can still reset them, in both modes', async () => {
      withContext({ user: { id: 'u-1', roles: ['TENANT_ADMIN'] }, tenantId: TENANT });

      await expect(service.setTemporaryPassword(TARGET)).resolves.toHaveProperty('temporaryPassword');
      await expect(service.createResetLink(TARGET)).resolves.toHaveProperty('token');
    });

    it('a service account can still reset them', async () => {
      withContext({ serviceAccount: SERVICE_ACCOUNT, tenantId: TENANT });

      await expect(service.setTemporaryPassword(TARGET)).resolves.toHaveProperty('temporaryPassword');
    });
  });

  it('fails closed when the holder check cannot be evaluated', async () => {
    withContext({ user: { id: 'u-1', roles: ['TENANT_ADMIN'] }, tenantId: TENANT });
    const unwired = new UserPasswordService(
      mockUserRepository as never,
      {} as never,
      mockTokenRepository as never,
      { hash: vi.fn() } as never,
      { getValueWithDefault: vi.fn(<T>(_key: string, defaultValue: T): T => defaultValue) } as never,
      { emit: vi.fn() } as never,
      mockClsService as never,
    );

    await expect(unwired.setTemporaryPassword(TARGET)).rejects.toBeInstanceOf(ForbiddenException);

    expect(mockUserRepository.update).not.toHaveBeenCalled();
  });
});

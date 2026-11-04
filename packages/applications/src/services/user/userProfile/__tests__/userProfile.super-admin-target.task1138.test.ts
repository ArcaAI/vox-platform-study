/**
 * TASK-1138 D1 — the profile email is the recovery channel.
 *
 * `requestSelfServiceReset` mails a token to whatever address the profile holds, so
 * whoever can edit a holder's profile can take the account without touching the
 * password routes. `staffId` is an identity too: `ContextUserIdentityService` resolves by it.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ForbiddenException } from '@nestjs/common';
import { UserProfileService } from '../userProfile.service';

const TENANT = 'tenant-1';
const TARGET = 'target-user';

const mockClsService = { get: vi.fn(), set: vi.fn() };
const mockRepository = { findAll: vi.fn(), create: vi.fn(), update: vi.fn() };
const hasEnabledSuperAdminAssignmentUnscoped = vi.fn();

function withContext(context: Record<string, unknown>) {
  mockClsService.get.mockImplementation((key: string) => context[key] ?? null);
}

function existingProfile() {
  const profile: Record<string, unknown> = { id: 'p-1', userId: TARGET, email: 'old@example.com', hasChanges: true, changes: {} };
  profile.toObject = () => ({ id: 'p-1' });
  return profile;
}

describe('TASK-1138 admin profile write on a SUPER_ADMIN target', () => {
  let service: UserProfileService;

  beforeEach(() => {
    vi.clearAllMocks();
    hasEnabledSuperAdminAssignmentUnscoped.mockResolvedValue(true);
    mockRepository.findAll.mockResolvedValue([existingProfile()]);
    mockRepository.update.mockResolvedValue(existingProfile());
    service = new UserProfileService(
      mockRepository as never,
      { emit: vi.fn() } as never,
      mockClsService as never,
      {
        hasEnabledAdminAssignmentOutsideTenantUnscoped: vi.fn(async () => false), hasEnabledSuperAdminAssignmentUnscoped,
      } as never,
    );
  });

  it.each([
    ['service account', { serviceAccount: { id: 'sa-1', roles: [] }, tenantId: TENANT }],
    ['machine with the superAdmin flag', { serviceAccount: { id: 'sa-1', roles: ['SUPER_ADMIN'] }, tenantId: TENANT }],
    ['human TENANT_ADMIN', { user: { id: 'u-1', roles: ['TENANT_ADMIN'] }, tenantId: TENANT }],
  ])('%s: an email change is 403 and nothing is written', async (_name, context) => {
    withContext(context);

    await expect(service.upsertByUserId(TARGET, { email: 'attacker@example.com' } as never)).rejects.toBeInstanceOf(ForbiddenException);

    expect(mockRepository.update).not.toHaveBeenCalled();
    expect(mockRepository.create).not.toHaveBeenCalled();
  });

  it('a human SUPER_ADMIN can still edit a holder', async () => {
    withContext({ user: { id: 'u-2', roles: ['SUPER_ADMIN'] } });

    await expect(service.upsertByUserId(TARGET, { email: 'new@example.com' } as never)).resolves.toBeDefined();

    expect(mockRepository.update).toHaveBeenCalledTimes(1);
  });

  it('a tenant admin can still edit a user who does not hold it', async () => {
    withContext({ user: { id: 'u-1', roles: ['TENANT_ADMIN'] }, tenantId: TENANT });
    hasEnabledSuperAdminAssignmentUnscoped.mockResolvedValue(false);

    await expect(service.upsertByUserId(TARGET, { email: 'new@example.com' } as never)).resolves.toBeDefined();
  });

  it('a holder can edit their own profile', async () => {
    withContext({ user: { id: TARGET, roles: ['TENANT_ADMIN'] }, tenantId: TENANT });

    await expect(service.upsertByUserId(TARGET, { email: 'new@example.com' } as never)).resolves.toBeDefined();
  });

  it('the federated-login path, with no principal, is unchanged', async () => {
    withContext({});

    await expect(service.upsertByUserId(TARGET, { email: 'new@example.com' } as never)).resolves.toBeDefined();

    expect(hasEnabledSuperAdminAssignmentUnscoped).not.toHaveBeenCalled();
  });
});

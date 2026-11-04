/**
 * Whoever sets a password or a reset email owns the account everywhere it has a row, so a tenant's
 * admin may not take over a user who administers another tenant.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ForbiddenException } from '@nestjs/common';
import { assertMayChangeUserIdentity } from '../super-admin-target.guard';

const TENANT = 'tenant-a';
const TARGET = 'target-user';
const context = (values: Record<string, unknown>) => ({ get: (key: string) => values[key] ?? null }) as never;
const repository = {
  hasEnabledSuperAdminAssignmentUnscoped: vi.fn(),
  hasEnabledAdminAssignmentOutsideTenantUnscoped: vi.fn(),
};

describe('assertMayChangeUserIdentity on an admin of another tenant', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    repository.hasEnabledSuperAdminAssignmentUnscoped.mockResolvedValue(false);
    repository.hasEnabledAdminAssignmentOutsideTenantUnscoped.mockResolvedValue(true);
  });

  it.each([
    ['a tenant admin', { user: { id: 'admin-a', roles: ['TENANT_ADMIN'] }, tenantId: TENANT }],
    ['a service account', { serviceAccount: { id: 'svc' }, tenantId: TENANT }],
    ['an API key', { apiKey: { id: 'key' }, tenantId: TENANT }],
  ])('refuses %s', async (_name, values) => {
    await expect(assertMayChangeUserIdentity(context(values), repository, TARGET)).rejects.toBeInstanceOf(ForbiddenException);
    expect(repository.hasEnabledAdminAssignmentOutsideTenantUnscoped).toHaveBeenCalledWith(TARGET, TENANT);
  });

  it('allows the change when the target administers no other tenant', async () => {
    repository.hasEnabledAdminAssignmentOutsideTenantUnscoped.mockResolvedValue(false);
    await expect(
      assertMayChangeUserIdentity(context({ user: { id: 'admin-a', roles: ['TENANT_ADMIN'] }, tenantId: TENANT }), repository, TARGET),
    ).resolves.toBeUndefined();
  });

  it.each([
    ['a human SUPER_ADMIN', { user: { id: 'root', roles: ['SUPER_ADMIN'] }, tenantId: TENANT }],
    ['the user themself', { user: { id: TARGET, roles: ['TENANT_ADMIN'] }, tenantId: TENANT }],
    ['a path with no principal', {}],
  ])('does not refuse %s', async (_name, values) => {
    await expect(assertMayChangeUserIdentity(context(values), repository, TARGET)).resolves.toBeUndefined();
  });
});

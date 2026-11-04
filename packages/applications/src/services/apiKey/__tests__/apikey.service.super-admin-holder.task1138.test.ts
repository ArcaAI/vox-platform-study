/**
 * TASK-1138 D1 — a SUPER_ADMIN holder's API key.
 *
 * Rotation returns a raw key bound to the OLD key's user, and `manage:ApiKey` passes
 * `assertKeyAccess` for any key in the tenant, so a tenant admin could get a usable
 * credential for a holder who has a row in their tenant. `update` hands out nothing, but
 * it can widen what the holder's key reaches, or bring a disabled one back.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ForbiddenException } from '@nestjs/common';
import { ApiKeyStatus, ApiKeyType } from '@arcaai/domains';
import { ApiKeyService } from '../apikey.service';

const HOLDER = 'holder-user';
const TENANT = 'tenant-1';
const TENANT_ADMIN = { user: { id: 'admin-1', roles: ['TENANT_ADMIN'] }, tenantId: TENANT, userAbility: { can: () => true } };
const HUMAN_SUPER_ADMIN = { user: { id: 'sa-human', roles: ['SUPER_ADMIN'] }, tenantId: TENANT };
const OWNER = { user: { id: HOLDER, roles: ['TENANT_ADMIN'] }, tenantId: TENANT, userAbility: { can: () => true } };

const mockClsService = { get: vi.fn(), set: vi.fn() };
const mockApiKeyRepository = { findById: vi.fn(), create: vi.fn(), update: vi.fn(), softDelete: vi.fn() };
const hasEnabledSuperAdminAssignmentUnscoped = vi.fn();

function withContext(context: Record<string, unknown>) {
  mockClsService.get.mockImplementation((key: string) => context[key] ?? null);
}

const storedKey = (over: Record<string, unknown> = {}) => ({
  id: 'key-1',
  tenantId: TENANT,
  userId: HOLDER,
  keyName: 'Holder key',
  keyStatus: ApiKeyStatus.ACTIVE,
  keyType: ApiKeyType.SDK,
  scopes: ['stt:transcription:read'],
  allowedIps: ['10.0.0.1'],
  rateLimit: 10,
  description: null,
  environment: null,
  hasChanges: true,
  changes: { keyName: 'x' },
  setProperty: vi.fn(),
  ...over,
});

describe('TASK-1138 API key of a SUPER_ADMIN holder', () => {
  let service: ApiKeyService;

  beforeEach(() => {
    vi.clearAllMocks();
    withContext(TENANT_ADMIN);
    hasEnabledSuperAdminAssignmentUnscoped.mockResolvedValue(true);
    mockApiKeyRepository.findById.mockResolvedValue(storedKey());
    mockApiKeyRepository.create.mockImplementation(async (entity: unknown) => ({ ...(entity as object), id: 'key-2' }));
    mockApiKeyRepository.update.mockImplementation(async (_id: string, entity: unknown) => entity);
    service = new ApiKeyService(
      mockApiKeyRepository as never,
      { hasEnabledAdminAssignmentOutsideTenantUnscoped: vi.fn(async () => false), hasEnabledSuperAdminAssignmentUnscoped } as never,
      {} as never,
      {} as never,
      { emit: vi.fn() } as never,
      mockClsService as never,
    );
  });

  describe('rotateKey', () => {
    it('a tenant admin holding manage:ApiKey gets 403, and no new key exists', async () => {
      await expect(service.rotateKey('key-1')).rejects.toBeInstanceOf(ForbiddenException);

      expect(mockApiKeyRepository.create).not.toHaveBeenCalled();
      expect(mockApiKeyRepository.update).not.toHaveBeenCalled();
    });

    it('a foreign key stays 404: tenant scope answers before the holder check', async () => {
      mockApiKeyRepository.findById.mockResolvedValue(storedKey({ tenantId: 'tenant-2' }));

      await expect(service.rotateKey('key-1')).rejects.not.toBeInstanceOf(ForbiddenException);

      expect(hasEnabledSuperAdminAssignmentUnscoped).not.toHaveBeenCalled();
      expect(mockApiKeyRepository.create).not.toHaveBeenCalled();
    });

    it('a human SUPER_ADMIN can still rotate it, with no guard read', async () => {
      withContext(HUMAN_SUPER_ADMIN);

      await expect(service.rotateKey('key-1')).resolves.toHaveProperty('newRawKey');

      expect(hasEnabledSuperAdminAssignmentUnscoped).not.toHaveBeenCalled();
    });

    it('the owner can still rotate their own key', async () => {
      withContext(OWNER);

      await expect(service.rotateKey('key-1')).resolves.toHaveProperty('newRawKey');
    });

    it('a tenant admin can still rotate the key of a user who does not hold it', async () => {
      hasEnabledSuperAdminAssignmentUnscoped.mockResolvedValue(false);

      await expect(service.rotateKey('key-1')).resolves.toHaveProperty('newRawKey');
    });

    it('a tenant admin can still rotate an unbound key: it has no holder to ask about', async () => {
      mockApiKeyRepository.findById.mockResolvedValue(storedKey({ userId: null }));

      await expect(service.rotateKey('key-1')).resolves.toHaveProperty('newRawKey');

      expect(hasEnabledSuperAdminAssignmentUnscoped).not.toHaveBeenCalled();
    });
  });

  describe('update', () => {
    it.each([
      ['an added scope', { scopes: ['stt:transcription:read', 'tts:voice:read'] }],
      ['the wildcard', { scopes: ['*'] }],
      ['allowedIps', { allowedIps: [] }],
      ['rateLimit', { rateLimit: 0 }],
      ['expiresAt', { expiresAt: '2099-01-01T00:00:00.000Z' }],
      ['environment', { environment: 'production' }],
      ['re-activation', { keyStatus: ApiKeyStatus.ACTIVE }],
    ])('a tenant admin gets 403 for %s, and nothing is written', async (name, request) => {
      if (name === 're-activation') mockApiKeyRepository.findById.mockResolvedValue(storedKey({ keyStatus: ApiKeyStatus.INACTIVE }));

      await expect(service.update('key-1', request as never)).rejects.toBeInstanceOf(ForbiddenException);

      expect(mockApiKeyRepository.update).not.toHaveBeenCalled();
    });

    it.each([
      ['a rename', { keyName: 'Renamed' }],
      ['a description', { description: 'note' }],
      ['removing a scope', { scopes: [] }],
      ['disabling', { keyStatus: ApiKeyStatus.INACTIVE }],
      ['revoking through status', { keyStatus: ApiKeyStatus.REVOKED }],
    ])('a tenant admin may still apply %s: it widens nothing', async (_name, request) => {
      await expect(service.update('key-1', request as never)).resolves.toBeDefined();

      expect(hasEnabledSuperAdminAssignmentUnscoped).not.toHaveBeenCalled();
    });

    it('a human SUPER_ADMIN can still widen it', async () => {
      withContext(HUMAN_SUPER_ADMIN);

      await expect(service.update('key-1', { rateLimit: 0 } as never)).resolves.toBeDefined();
    });

    it('the owner can still widen their own key, up to the ceiling', async () => {
      withContext(OWNER);

      await expect(service.update('key-1', { rateLimit: 0 } as never)).resolves.toBeDefined();
    });

    it('a tenant admin can still widen the key of a user who does not hold it', async () => {
      hasEnabledSuperAdminAssignmentUnscoped.mockResolvedValue(false);

      await expect(service.update('key-1', { rateLimit: 0 } as never)).resolves.toBeDefined();
    });
  });

  it('revoke and delete are not refused: taking a credential away is not a takeover', async () => {
    mockApiKeyRepository.softDelete.mockResolvedValue(storedKey());

    await expect(service.revokeKey('key-1')).resolves.toBeDefined();
    await expect(service.deleteById('key-1')).resolves.toBeDefined();

    expect(hasEnabledSuperAdminAssignmentUnscoped).not.toHaveBeenCalled();
  });
});

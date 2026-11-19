/**
 * TASK-1182 review S1 (OD-12, owner 2026-11-18) — the cascade moves a lineage only when the actor
 * that approved / activated may manage it. The worker RE-RESOLVES that from the actor's id and the
 * trigger tenant; nothing in the job payload grants anything.
 *
 * | Actor | Allowed when |
 * |---|---|
 * | user | the policy engine's ability for (user, tenant) can `manage` the subject |
 * | API key | the key is ACTIVE, unexpired, of this tenant, holds the admin scope for the subject, AND its bound human may manage it (a credential never exceeds its human) |
 * | service account | the account is ENABLED, may act on this tenant (own tenant, or a platform account's allow-list), and its `svc:*` scopes imply `manage` on the subject |
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiKeyStatus, ResourceStatusType } from '@arcaai/domains';
import { VersionCascadeActorAuthorizer } from '../version-cascade-actor.authorizer';

const T = 'tenant-a';
const policyEngine = {
  buildAbility: vi.fn(),
  buildAbilityFromRules: vi.fn((rules: Array<{ action: string; subject: string }>) => ({
    can: (action: string, subject: string) =>
      rules.some((rule) => (rule.action === action || rule.action === 'manage') && (rule.subject === subject || rule.subject === 'all')),
  })),
};
const apiKeys = { findByIdOrNull: vi.fn() };
const serviceAccounts = { findByIdOrNull: vi.fn() };
const ability = (subjects: string[]) => ({ can: (action: string, subject: string) => action === 'manage' && subjects.includes(subject) });

const make = () => new VersionCascadeActorAuthorizer(policyEngine as never, apiKeys as never, serviceAccounts as never);

beforeEach(() => {
  vi.clearAllMocks();
  policyEngine.buildAbility.mockResolvedValue(ability(['Agent']));
});

describe('user actor', () => {
  it('asks the policy engine for the user IN THE TRIGGER TENANT', async () => {
    expect(await make().canManage({ type: 'user', id: 'u-1' }, T, 'Agent')).toBe(true);
    expect(policyEngine.buildAbility).toHaveBeenCalledWith({ userId: 'u-1', tenantId: T });
    expect(await make().canManage({ type: 'user', id: 'u-1' }, T, 'WorkflowDefinition')).toBe(false);
  });
});

describe('API key actor', () => {
  const key = (over: Record<string, unknown> = {}) => ({
    id: 'k-1',
    tenantId: T,
    keyStatus: ApiKeyStatus.ACTIVE,
    expiresAt: null,
    scopes: ['admin:agent:manage'],
    userId: 'u-1',
    ...over,
  });

  it('needs the scope AND a bound human who may manage the subject', async () => {
    apiKeys.findByIdOrNull.mockResolvedValue(key());
    expect(await make().canManage({ type: 'apiKey', id: 'k-1' }, T, 'Agent')).toBe(true);
    expect(policyEngine.buildAbility).toHaveBeenCalledWith({ userId: 'u-1', tenantId: T });
  });

  it.each([
    ['revoked', { keyStatus: ApiKeyStatus.REVOKED }],
    ['expired', { expiresAt: new Date('2020-01-01T00:00:00Z') }],
    ['another tenant', { tenantId: 'tenant-b' }],
    ['no scope for the subject', { scopes: ['admin:workflow-definition:manage'] }],
    ['no bound human', { userId: null }],
  ])('refuses a key that is %s', async (_label, over) => {
    apiKeys.findByIdOrNull.mockResolvedValue(key(over));
    expect(await make().canManage({ type: 'apiKey', id: 'k-1' }, T, 'Agent')).toBe(false);
  });

  it('refuses when the bound human lost the permission (the key never exceeds its human)', async () => {
    apiKeys.findByIdOrNull.mockResolvedValue(key({ scopes: ['*'] }));
    policyEngine.buildAbility.mockResolvedValue(ability([]));
    expect(await make().canManage({ type: 'apiKey', id: 'k-1' }, T, 'Agent')).toBe(false);
  });

  it('refuses an unknown key', async () => {
    apiKeys.findByIdOrNull.mockResolvedValue(null);
    expect(await make().canManage({ type: 'apiKey', id: 'gone' }, T, 'Agent')).toBe(false);
  });
});

describe('service account actor', () => {
  const account = (over: Record<string, unknown> = {}) => ({
    id: 'sa-1',
    tenantId: T,
    isPlatformAccount: false,
    allowedTenantIds: null,
    resourceStatus: ResourceStatusType.ENABLED,
    scopes: ['svc:admin:agent:manage'],
    ...over,
  });

  it('is allowed by its own scopes, in its own tenant', async () => {
    serviceAccounts.findByIdOrNull.mockResolvedValue(account());
    expect(await make().canManage({ type: 'serviceAccount', id: 'sa-1' }, T, 'Agent')).toBe(true);
    expect(await make().canManage({ type: 'serviceAccount', id: 'sa-1' }, T, 'WorkflowDefinition')).toBe(false);
  });

  it('a platform account only in a tenant on its allow-list', async () => {
    serviceAccounts.findByIdOrNull.mockResolvedValue(
      account({ tenantId: '00000000-0000-0000-0000-000000000000', isPlatformAccount: true, allowedTenantIds: [T] }),
    );
    expect(await make().canManage({ type: 'serviceAccount', id: 'sa-1' }, T, 'Agent')).toBe(true);
    expect(await make().canManage({ type: 'serviceAccount', id: 'sa-1' }, 'tenant-b', 'Agent')).toBe(false);
  });

  it.each([
    ['disabled', { resourceStatus: ResourceStatusType.DISABLED }],
    ['bound to another tenant', { tenantId: 'tenant-b' }],
  ])('refuses an account that is %s', async (_label, over) => {
    serviceAccounts.findByIdOrNull.mockResolvedValue(account(over));
    expect(await make().canManage({ type: 'serviceAccount', id: 'sa-1' }, T, 'Agent')).toBe(false);
  });
});

it('fails closed without a policy engine', async () => {
  expect(
    await new VersionCascadeActorAuthorizer(undefined, apiKeys as never, serviceAccounts as never).canManage({ type: 'user', id: 'u-1' }, T, 'Agent'),
  ).toBe(false);
});

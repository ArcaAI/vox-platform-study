/**
 * TASK-1166 W0 — domain shape of the AI Platform redesign schema:
 *   - TenantAiOptOut: exactly one target (model OR provider), opted out by default.
 *   - AiProviderConnectionAction: every field required, reason 10..500 chars (D-2).
 *   - AiProviderConnection: a new row is NOT_TESTED; providerType carried; health tracked as changes.
 *   - AiModel.limitedToPlans: empty by default (every tenant), de-duplicated.
 */
import { describe, expect, it } from 'vitest';
import { TenantAiOptOutFactory } from '../../factories/generated/core/TenantAiOptOutFactory';
import { AiProviderConnectionActionFactory } from '../../factories/generated/core/AiProviderConnectionActionFactory';
import { AiProviderConnectionFactory } from '../../factories/generated/core/AiProviderConnectionFactory';
import { AiProviderConnectionEntityMapper } from '../../mappers/generated/core/AiProviderConnectionEntityMapper';
import { TenantAiOptOutEntityMapper } from '../../mappers/generated/core/TenantAiOptOutEntityMapper';
import { TenantPlan } from '../../enums';
import { AiModelEntity } from '../generated/core/AiModelEntity';

const TENANT = '11111111-1111-1111-1111-111111111111';

describe('TASK-1166 TenantAiOptOut', () => {
  it('opts out of one built-in model by default', () => {
    const row = TenantAiOptOutFactory.CreateTenantAiOptOut({ tenantId: TENANT, modelId: 'm-1' });
    expect(row.optedOut).toBe(true);
    expect(row.modelId).toBe('m-1');
    expect(row.connectionId).toBeNull();
  });

  it('refuses a row with no target or with both targets', () => {
    expect(() => TenantAiOptOutFactory.CreateTenantAiOptOut({ tenantId: TENANT })).toThrow(/Exactly one/);
    expect(() => TenantAiOptOutFactory.CreateTenantAiOptOut({ tenantId: TENANT, modelId: 'm-1', connectionId: 'c-1' })).toThrow(/Exactly one/);
  });

  it('switching back on is a tracked change, and the mapper never writes _version', () => {
    const row = TenantAiOptOutFactory.CreateTenantAiOptOut({ tenantId: TENANT, connectionId: 'c-1' });
    row.optedOut = false;
    const changes = TenantAiOptOutEntityMapper.getInstance().toPersistenceChanges(row);
    expect(changes).toMatchObject({ optedOut: false });
    expect(changes).not.toHaveProperty('version');
  });
});

describe('TASK-1166 AiProviderConnectionAction', () => {
  const base = {
    tenantId: TENANT,
    connectionId: 'c-1',
    connectionSlug: 'nilavu-gpu',
    service: 'llm',
    action: 'SUSPEND',
    reason: '  Endpoint returns 5xx for every request since 09:00  ',
    actorUserId: 'u-1',
    actorName: 'Meera Iyer',
  };

  it('records the action with a trimmed reason and the actor as creator', () => {
    const row = AiProviderConnectionActionFactory.CreateAiProviderConnectionAction({ ...base, changedFields: ['baseUrl', 'baseUrl'] });
    expect(row.reason).toBe('Endpoint returns 5xx for every request since 09:00');
    expect(row.createdBy).toBe('u-1');
    expect(row.changedFields).toEqual(['baseUrl']);
  });

  it('refuses a reason shorter than 10 or longer than 500 characters', () => {
    expect(() => AiProviderConnectionActionFactory.CreateAiProviderConnectionAction({ ...base, reason: 'too short' })).toThrow(/10 to 500/);
    expect(() => AiProviderConnectionActionFactory.CreateAiProviderConnectionAction({ ...base, reason: 'x'.repeat(501) })).toThrow(/10 to 500/);
  });

  it('refuses a missing actor', () => {
    expect(() => AiProviderConnectionActionFactory.CreateAiProviderConnectionAction({ ...base, actorName: '' })).toThrow(/actorName/);
  });
});

describe('TASK-1166 AiProviderConnection health + type', () => {
  it('a new connection is NOT_TESTED and carries its provider type', () => {
    const conn = AiProviderConnectionFactory.CreateAiProviderConnection({
      tenantId: '00000000-0000-0000-0000-000000000000',
      provider: 'openai-compatible',
      slug: 'speech-pool',
      providerType: 'custom',
    });
    expect(conn.healthStatus).toBe('NOT_TESTED');
    expect(conn.healthCheckedAt).toBeNull();
    expect(conn.providerType).toBe('custom');
  });

  it('a probe result is a tracked change that reaches persistence', () => {
    const conn = AiProviderConnectionFactory.CreateAiProviderConnection({ tenantId: TENANT, provider: 'openai-compatible', slug: 'gpu' });
    const at = new Date('2026-11-08T09:00:00Z');
    conn.healthStatus = 'UNREACHABLE';
    conn.healthCheckedAt = at;
    conn.healthDetail = { errorClass: 'ConnectTimeout' };
    const changes = AiProviderConnectionEntityMapper.getInstance().toPersistenceChanges(conn);
    expect(changes).toMatchObject({ healthStatus: 'UNREACHABLE', healthCheckedAt: at, healthDetail: { errorClass: 'ConnectTimeout' } });
  });
});

describe('TASK-1166 AiModel.limitedToPlans', () => {
  it('defaults to every tenant and de-duplicates on write', () => {
    const entity = new AiModelEntity({ isPlatformDefaultFor: [] } as unknown as ConstructorParameters<typeof AiModelEntity>[0]);
    expect(entity.limitedToPlans).toEqual([]);
    entity.limitedToPlans = [TenantPlan.PRO, TenantPlan.ENTERPRISE, TenantPlan.PRO];
    expect(entity.limitedToPlans).toEqual([TenantPlan.PRO, TenantPlan.ENTERPRISE]);
  });
});

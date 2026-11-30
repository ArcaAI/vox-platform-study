/**
 * TASK-1188 C-3 — publish scope on the domain trio: `limitedToTenants` on `AiModel` and on
 * `AiProviderConnection`. Empty means every tenant; writes de-duplicate; a change is tracked and
 * reaches persistence, and a stored list maps back onto the entity.
 */
import { describe, expect, it } from 'vitest';
import { AiModelFactory } from '../../factories/generated/core/AiModelFactory';
import { AiProviderConnectionFactory } from '../../factories/generated/core/AiProviderConnectionFactory';
import { AiModelEntityMapper } from '../../mappers/generated/core/AiModelEntityMapper';
import { AiProviderConnectionEntityMapper } from '../../mappers/generated/core/AiProviderConnectionEntityMapper';
import { AiModelEntity } from '../generated/core/AiModelEntity';
import { AiProviderConnectionEntity } from '../generated/core/AiProviderConnectionEntity';

const T1 = '11111111-1111-1111-1111-111111111111';
const T2 = '22222222-2222-2222-2222-222222222222';

describe('TASK-1188 C-3 AiModel.limitedToTenants', () => {
  it('defaults to every tenant and de-duplicates on write', () => {
    const entity = new AiModelEntity({} as unknown as ConstructorParameters<typeof AiModelEntity>[0]);
    expect(entity.limitedToTenants).toEqual([]);
    entity.limitedToTenants = [T1, T2, T1];
    expect(entity.limitedToTenants).toEqual([T1, T2]);
  });

  it('the factory de-duplicates, and a change reaches persistence', () => {
    const model = AiModelFactory.CreateAiModel({ tenantId: T1, slug: 'm', name: 'M', limitedToTenants: [T1, T1] } as never);
    expect(model.limitedToTenants).toEqual([T1]);
    model.limitedToTenants = [T2];
    expect(AiModelEntityMapper.getInstance().toPersistenceChanges(model)).toMatchObject({ limitedToTenants: [T2] });
  });

  it('a stored list maps back onto the entity', () => {
    const entity = AiModelEntityMapper.getInstance().toDomainEntity({ id: 'm-1', limitedToTenants: [T1] } as never);
    expect(entity.limitedToTenants).toEqual([T1]);
  });
});

describe('TASK-1188 C-3 AiProviderConnection.limitedToTenants', () => {
  it('defaults to every tenant and de-duplicates on write', () => {
    const conn = AiProviderConnectionFactory.CreateAiProviderConnection({ tenantId: T1, provider: 'openai-compatible', slug: 'gpu' });
    expect(conn.limitedToTenants).toEqual([]);
    conn.limitedToTenants = [T2, T2, T1];
    expect(conn.limitedToTenants).toEqual([T2, T1]);
    expect(AiProviderConnectionEntityMapper.getInstance().toPersistenceChanges(conn)).toMatchObject({ limitedToTenants: [T2, T1] });
  });

  it('a stored list maps back onto the entity; an absent one is every tenant', () => {
    const mapper = AiProviderConnectionEntityMapper.getInstance();
    expect(mapper.toDomainEntity({ id: 'c-1', limitedToTenants: [T1] } as never).limitedToTenants).toEqual([T1]);
    expect(new AiProviderConnectionEntity({} as never).limitedToTenants).toEqual([]);
  });
});

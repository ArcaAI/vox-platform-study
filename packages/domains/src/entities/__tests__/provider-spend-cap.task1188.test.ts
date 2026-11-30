/**
 * TASK-1188 C-4 — the `ProviderSpendCap` domain trio: a monthly money cap on one tenant's
 * platform-funded spend at one provider (or one SYSTEM connection of it).
 */
import { describe, expect, it } from 'vitest';
import { ProviderSpendCapFactory } from '../../factories/generated/core/ProviderSpendCapFactory';
import { ProviderSpendCapEntityMapper } from '../../mappers/generated/core/ProviderSpendCapEntityMapper';

const T1 = '11111111-1111-1111-1111-111111111111';

describe('TASK-1188 C-4 ProviderSpendCap entity', () => {
  it('the factory defaults the thresholds to 80/100 and a provider-wide scope', () => {
    const cap = ProviderSpendCapFactory.CreateProviderSpendCap({ tenantId: T1, service: 'llm', provider: 'azure', monthlyCapMicros: 5_000_000n });
    expect(cap.id).toBeTruthy();
    expect(cap.notifyAtPct).toEqual([80, 100]);
    expect(cap.connectionId).toBeNull();
    expect(cap.lastNotifiedPct).toBeNull();
    expect(cap.lastNotifiedPeriod).toBeNull();
  });

  it('thresholds are sorted and de-duplicated', () => {
    const cap = ProviderSpendCapFactory.CreateProviderSpendCap({
      tenantId: T1,
      service: 'llm',
      provider: 'azure',
      monthlyCapMicros: 1n,
      notifyAtPct: [100, 50, 100],
    });
    expect(cap.notifyAtPct).toEqual([50, 100]);
  });

  it.each([
    ['a zero cap', { monthlyCapMicros: 0n }],
    ['a negative cap', { monthlyCapMicros: -1n }],
    ['a threshold above 100', { notifyAtPct: [80, 120] }],
    ['a threshold of 0', { notifyAtPct: [0] }],
    ['a fractional threshold', { notifyAtPct: [80.5] }],
    ['no service', { service: '' }],
    ['no provider', { provider: '' }],
  ])('refuses %s', (_label, over) => {
    expect(() =>
      ProviderSpendCapFactory.CreateProviderSpendCap({ tenantId: T1, service: 'llm', provider: 'azure', monthlyCapMicros: 1n, ...over } as never),
    ).toThrow();
  });

  it('a cap or threshold change is tracked and reaches persistence; the version never does', () => {
    const cap = ProviderSpendCapEntityMapper.getInstance().toDomainEntity({
      id: 'c-1',
      tenantId: T1,
      service: 'llm',
      provider: 'azure',
      connectionId: null,
      monthlyCapMicros: 10n,
      notifyAtPct: [80, 100],
      version: 3,
    } as never);
    expect(cap.version).toBe(3);
    cap.monthlyCapMicros = 20n;
    cap.notifyAtPct = [90];
    const changes = ProviderSpendCapEntityMapper.getInstance().toPersistenceChanges(cap);
    expect(changes).toMatchObject({ monthlyCapMicros: 20n, notifyAtPct: [90] });
    expect(changes).not.toHaveProperty('version');
  });

  it('a stored row maps back with its notice bookkeeping', () => {
    const cap = ProviderSpendCapEntityMapper.getInstance().toDomainEntity({
      id: 'c-1',
      tenantId: T1,
      service: 'llm',
      provider: 'azure',
      connectionId: 'conn-1',
      monthlyCapMicros: 10n,
      notifyAtPct: [80, 100],
      lastNotifiedPct: 80,
      lastNotifiedPeriod: '2026-11',
    } as never);
    expect(cap.connectionId).toBe('conn-1');
    expect(cap.lastNotifiedPct).toBe(80);
    expect(cap.lastNotifiedPeriod).toBe('2026-11');
  });
});

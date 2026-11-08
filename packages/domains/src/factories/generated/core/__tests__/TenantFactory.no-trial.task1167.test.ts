/**
 * TASK-1167 (OD-3) — the trial clock is gone. `TenantFactory` stamps no
 * `trialEndsAt` for any plan, and the entity carries no such property.
 */
import { describe, expect, it } from 'vitest';
import { TenantPlan } from '../../../../enums';
import { TenantFactory } from '../TenantFactory';

describe('TenantFactory — no trial clock (TASK-1167)', () => {
  it.each([TenantPlan.STARTER, TenantPlan.PRO, TenantPlan.ENTERPRISE, undefined])('builds a %s tenant with no trialEndsAt', (plan) => {
    const tenant = TenantFactory.CreateTenant({ name: 'Acme', key: 'ACME', plan });
    expect('trialEndsAt' in tenant).toBe(false);
    expect((tenant as unknown as Record<string, unknown>).trialEndsAt).toBeUndefined();
  });

  it('offers exactly the three plans', () => {
    expect(Object.values(TenantPlan).sort()).toEqual(['ENTERPRISE', 'PRO', 'STARTER']);
  });
});

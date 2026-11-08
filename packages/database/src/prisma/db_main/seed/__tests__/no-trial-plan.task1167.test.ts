/**
 * TASK-1167 (OD-1..OD-4) — the TRIAL plan is gone. Plans are STARTER / PRO /
 * ENTERPRISE, so the seed carries no TRIAL plan-entitlement row and no TRIAL
 * plan-fee row in the price book.
 */
import { describe, expect, it } from 'vitest';
import { SEED_PLAN_ENTITLEMENT_IDS } from '../00-constants';
import { PLAN_ENTITLEMENTS } from '../15-entitlements';
import { PRICE_BOOK_SEED_ROWS } from '../20-ai-price-book';

describe('TASK-1167 — no TRIAL plan in the seed', () => {
  it('names a plan-entitlement id for exactly STARTER, PRO and ENTERPRISE', () => {
    expect(Object.keys(SEED_PLAN_ENTITLEMENT_IDS).sort()).toEqual(['ENTERPRISE', 'PRO', 'STARTER']);
  });

  it('seeds no TRIAL plan-entitlement row', () => {
    expect(PLAN_ENTITLEMENTS.map((row) => String(row.plan))).not.toContain('TRIAL');
  });

  it('seeds exactly one plan-fee row per plan, none for TRIAL', () => {
    const feeTiers = PRICE_BOOK_SEED_ROWS.filter((row) => String(row.rowKind) === 'PLAN_FEE').map((row) => String(row.planTier));
    expect(feeTiers.sort()).toEqual(['ENTERPRISE', 'PRO', 'STARTER']);
    expect(PRICE_BOOK_SEED_ROWS.some((row) => String(row.planTier) === 'TRIAL')).toBe(false);
  });
});

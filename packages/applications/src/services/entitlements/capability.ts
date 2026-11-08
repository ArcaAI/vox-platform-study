/**
 * Pure helpers for composing the read-only
 * capability/usage snapshot. Kept free of NestJS/DB so the near-limit maths is
 * exhaustively unit-testable.
 */

import { CapabilityUsageRow } from './dto';

/** Usage at/above this fraction of the limit flips `nearLimit`. */
export const NEAR_LIMIT_FRACTION = 0.8;

/**
 * Build one capability row from a resolved `limit` (null = unlimited) and the
 * live `used` count (null = not metered for this capability).
 */
export function buildCapabilityRow(key: string, limit: number | null, used: number | null): CapabilityUsageRow {
  const unlimited = limit === null;

  if (used === null || used === undefined) {
    return { key, limit: limit ?? null, used: null, remaining: null, unlimited, nearLimit: false, exceeded: false };
  }

  const remaining = unlimited ? null : Math.max(0, (limit as number) - used);
  const nearLimit = !unlimited && (limit as number) > 0 && used / (limit as number) >= NEAR_LIMIT_FRACTION;
  const exceeded = !unlimited && used > (limit as number);

  return { key, limit: limit ?? null, used, remaining, unlimited, nearLimit, exceeded };
}

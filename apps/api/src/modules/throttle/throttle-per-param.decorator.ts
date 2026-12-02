import { SetMetadata } from '@nestjs/common';
import type { RateLimitTierName } from '@arcaai/applications';

export const THROTTLE_PER_PARAM_KEY = 'hope:throttle-per-param';

export interface ThrottlePerParamMeta {
  tier: Exclude<RateLimitTierName, 'default'>;
  param: string;
}

/**
 * TASK-1184 W2d (E-4 §6.3) — opt a route into a non-default tier counted per value of a ROUTE
 * PARAM (one bucket per `:sessionId`, say) instead of per client IP. The limit is the tier's
 * governed value (`rate-limit.tier.<tier>.*`): no number on the route. Pair it with
 * `@SkipThrottle()` when the route must also leave the tenant's `default` budget.
 */
export const ThrottlePerParam = (tier: ThrottlePerParamMeta['tier'], param: string) =>
  SetMetadata(THROTTLE_PER_PARAM_KEY, { tier, param } satisfies ThrottlePerParamMeta);

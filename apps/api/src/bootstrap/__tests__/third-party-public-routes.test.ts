/**
 * Verifies the side-effect module applies `SKIP_AUTH_KEY=true` to
 * third-party controllers we don't own.
 *
 * Each route here is legitimately public: there's no scenario in which
 * it should require an authenticated caller. The test pins the metadata
 * so the boot-time route audit and the runtime guard keep agreeing.
 */

import { describe, it, expect } from 'vitest';
import { PrometheusController } from '@willsoto/nestjs-prometheus';
import { SKIP_AUTH_KEY } from '@arcaai/applications';
import { Reflector } from '@nestjs/core';

import '../third-party-public-routes';

describe('third-party-public-routes side-effect module', () => {
  it('marks PrometheusController.index as @Public() (SKIP_AUTH_KEY=true)', () => {
    const value = Reflect.getMetadata(SKIP_AUTH_KEY, PrometheusController.prototype.index);
    expect(value).toBe(true);
  });

  // TASK-1184 E-9 r2 (2026-11-24): the gateway answered Prometheus 429 (`default` tier, 150/60 s) for
  // 16 min under load, so KEDA lost the session signal. A scrape reports on THIS process and must
  // never be refused by shared, remotely-exhaustible throttle state — the health probes' rule.
  it('exempts PrometheusController.index from the default throttler tier (@SkipThrottle())', () => {
    const skip = new Reflector().getAllAndOverride<boolean | undefined>('THROTTLER:SKIPdefault', [
      PrometheusController.prototype.index,
      PrometheusController,
    ]);
    expect(skip).toBe(true);
  });
});

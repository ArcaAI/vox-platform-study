/**
 * Side-effect module that applies `@Public()` (`SKIP_AUTH_KEY=true`)
 * metadata to third-party controllers we don't own. Each entry maps a
 * route on a vendored controller class that is legitimately
 * unauthenticated (Prometheus scrape, OIDC well-known, etc.). The runtime
 * `AuthorizationGuard` reads metadata via
 * `Reflector.getAllAndOverride([method, class])`, so applying the key
 * here is functionally identical to writing `@Public()` at the source
 * declaration.
 *
 * Why a side-effect module — `apps/api` cannot edit
 * `@willsoto/nestjs-prometheus` (vendored) and cannot modify
 * `packages/applications/src/services/baseServices/observability/
 * observability.module.ts` (owned by another package). Patching at
 * module-load time keeps the decoration co-located with `apps/api`'s
 * policy without forking the vendor or re-registering the upstream
 * module.
 *
 * Importing this module from any code path that walks routes
 * (production `auditAdminRoutePermissions` + the
 * `auth-coverage.spec.ts` integration test) ensures the metadata is
 * present before the walk runs.
 */

import { SkipThrottle } from '@nestjs/throttler';
import { PrometheusController } from '@willsoto/nestjs-prometheus';
import { SKIP_AUTH_KEY } from '@arcaai/applications';

// Prometheus `/metrics` — set as global prefix exclusion in `main.ts`
// (`app.setGlobalPrefix('api/v1', { exclude: ['/metrics'] })`) and
// scraped by Prometheus without auth. `UnifiedAuthGuard` runs as
// `APP_GUARD`, so this metadata is what exempts the route from the auth
// requirement, mirroring `@Public()` at the source.
Reflect.defineMetadata(SKIP_AUTH_KEY, true, PrometheusController.prototype.index);

// TASK-1184 E-9 r2 (2026-11-24) — and from the `default` throttler tier, like the kubelet probes in
// `health.controller.ts`. Under load the gateway answered its own scrapes 429 (150/60 s) for 16 min,
// so Prometheus marked every pod down and KEDA lost the session trigger. A scrape reports on THIS
// process; it must never be refused by shared, remotely-exhaustible throttle state.
SkipThrottle()(
  PrometheusController.prototype,
  'index',
  Object.getOwnPropertyDescriptor(PrometheusController.prototype, 'index') as PropertyDescriptor,
);

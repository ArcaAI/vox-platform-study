import { Module } from '@nestjs/common';
import { ThrottlerModule, ThrottlerStorageService, type ThrottlerModuleOptions, type ThrottlerStorage } from '@nestjs/throttler';
import { ThrottlerStorageRedisService } from '@nest-lab/throttler-storage-redis';
import { createRedisClient, IConfigService } from '@arcaai/applications';
import { RateLimitConfigService } from './rate-limit-config.service';
import { TieredThrottlerGuard } from './tiered-throttler.guard';
import { WindowOnlyThrottlerStorage } from './window-only-storage';

/**
 * Configures global rate limiting for the API gateway.
 *
 * Storage (both wrapped in `WindowOnlyThrottlerStorage`, which removes the
 * library's fixed 60s post-breach lockout — TASK-993 D-2):
 *   - Redis-backed (`@nest-lab/throttler-storage-redis`) when Redis is
 *     configured AND the process is not running under tests — distributes the
 *     counters across API replicas. TASK-1184 W2b: the client is the W1
 *     factory's `command` role built from the ONE connection spec, so it follows
 *     standalone / Sentinel / Cluster like every other gateway client.
 *   - In-memory fallback otherwise (no `storage` passed) — keeps unit /
 *     integration tests hermetic with no external Redis dependency.
 *
 * Named throttlers (see RateLimitConfigService.getThrottlers):
 *   - default  : 100 req / 60s (general API usage)
 *   - strict   : 10 req / 60s  (auth endpoints, brute-force protection)
 *   - heavy    : 20 req / 60s  (summary generation, AI processing)
 *   - relaxed  : 300 req / 60s (health probes, monitoring)
 *
 * The non-default tiers are OPT-IN: TieredThrottlerGuard only enforces
 * strict/heavy/relaxed on routes that explicitly select them via
 * @Throttle({ strict|heavy|relaxed: {...} }). The default tier always applies
 * (with per-route @Throttle({ default: {...} }) overrides). @SkipThrottle()
 * disables the relevant tier(s) for a route.
 *
 * Env overrides: RATE_LIMIT_ENABLED, RATE_LIMIT_MAX_REQUESTS, RATE_LIMIT_WINDOW_MS.
 */

function isTestEnv(): boolean {
  const vitest = process.env.VITEST;
  const nodeEnv = process.env.NODE_ENV;
  return Boolean(vitest) || nodeEnv === 'test';
}

/**
 * TASK-1184 W2b — the throttler's storage backend. Redis when the connection spec is configured:
 * the `command`-role client from the W1 factory (finite retries, READONLY reconnect, Sentinel /
 * Cluster per the spec), handed to the library as a CLIENT. The library's Lua keys are already
 * hash-tagged (`{<key>:<throttler>}:hits|blocked`), so they are Cluster-safe. Otherwise the
 * library's in-memory storage.
 */
export function createThrottlerBackend(config: IConfigService | undefined): ThrottlerStorage {
  if (!config?.isRedisConfigured()) return new ThrottlerStorageService();
  const client = createRedisClient(config.getRedisConnectionSpec(), 'command', { connectionName: 'hope-throttler' });
  return new ThrottlerStorageRedisService(client);
}

@Module({
  imports: [
    ThrottlerModule.forRootAsync({
      inject: [{ token: IConfigService, optional: true }],
      useFactory: (config?: IConfigService): ThrottlerModuleOptions => {
        const cfg = new RateLimitConfigService();

        // Redis only outside tests and only when Redis is configured;
        // otherwise the library's own in-memory storage. It is constructed
        // here rather than left to the library's default provider because
        // BOTH are wrapped below and the wrapper needs the instance.
        const backend = createThrottlerBackend(isTestEnv() ? undefined : config);

        return {
          throttlers: cfg.getThrottlers(),
          skipIf: () => !cfg.isEnabled(),
          // TASK-993 D-2. The wrapper is what makes `blockDuration: 0` mean
          // "no lockout beyond this window" on EITHER backend; without it the
          // same zero is "no limit at all" in memory and a 500 on Redis. See
          // `window-only-storage.ts` for the measurements.
          storage: new WindowOnlyThrottlerStorage(backend),
        };
      },
    }),
  ],
  providers: [RateLimitConfigService, TieredThrottlerGuard],
  exports: [ThrottlerModule, RateLimitConfigService, TieredThrottlerGuard],
})
export class ThrottleConfigModule {}

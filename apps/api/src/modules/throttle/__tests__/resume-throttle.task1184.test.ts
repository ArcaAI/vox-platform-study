/**
 * TASK-1184 W2d (E-4 §6.3) — the STT resume call is not throttled with the tenant's ordinary traffic.
 *
 * E-4: `POST …/stream/session/:sessionId/refresh-ticket` (every reconnect mints a fresh ticket
 * there) fell under the always-on `default` tier, counted per TENANT. A tenant with N live sessions
 * needs ~2N of them within seconds of any Redis/gateway blip; the lab's 150/min tier answered 223 ×
 * 429, sessions outlived their grace window, and died.
 *
 * Now the route skips `default` and rides the opt-in `relaxed` tier counted PER SESSION (the
 * `sessionId` route param), so a mass resume of many sessions never shares one bucket, and one
 * session still cannot mint tickets without bound. The limit is the governed tier value
 * (`rate-limit.tier.relaxed.*`), never a literal on the route.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Controller, HttpCode, Param, Post, type INestApplication } from '@nestjs/common';
import { APP_GUARD, Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { IRateLimitSettingsService, RATE_LIMIT_PRINCIPAL_DEFAULTS } from '@arcaai/applications';
import { ThrottleConfigModule } from '../throttle.module';
import { TieredThrottlerGuard } from '../tiered-throttler.guard';
import { THROTTLE_PER_PARAM_KEY } from '../throttle-per-param.decorator';
import { TranscriptionJobController } from '../../streaming/transcription-job.controller';

const RELAXED = { limit: 4, ttl: 60_000 };
const DEFAULT = { limit: 2, ttl: 60_000 };

// Mirrors the real route's decorators (asserted against the real controller below).
import { SkipThrottle } from '@nestjs/throttler';
import { ThrottlePerParam } from '../throttle-per-param.decorator';

@Controller('stream/session')
class ResumeController {
  @Post(':sessionId/refresh-ticket')
  @HttpCode(200)
  @SkipThrottle()
  @ThrottlePerParam('relaxed', 'sessionId')
  refresh(@Param('sessionId') sessionId: string) {
    return { sessionId };
  }

  @Post(':sessionId/other')
  @HttpCode(200)
  other(@Param('sessionId') sessionId: string) {
    return { sessionId };
  }
}

describe('STT resume throttling (E-4 §6.3)', () => {
  let app: INestApplication;
  const prevEnabled = process.env.RATE_LIMIT_ENABLED;
  const settings: IRateLimitSettingsService = {
    isEnabled: () => true,
    getTier: (name: string) => (name === 'relaxed' ? RELAXED : DEFAULT),
    getRouteOverride: () => undefined,
    isEnabledForTenant: () => true,
    getTierForTenant: (name: string) => ({ ...(name === 'relaxed' ? RELAXED : DEFAULT), limitSource: 'system', ttlSource: 'system' }),
    getPrincipalPolicy: () => ({ enabled: true, ...RATE_LIMIT_PRINCIPAL_DEFAULTS }),
    isLockoutEnabled: () => false,
  } as unknown as IRateLimitSettingsService;

  const post = (path: string) => request(app.getHttpServer()).post(path);

  beforeAll(async () => {
    process.env.RATE_LIMIT_ENABLED = 'true';
    const moduleRef = await Test.createTestingModule({
      imports: [ThrottleConfigModule],
      controllers: [ResumeController],
      providers: [
        { provide: APP_GUARD, useClass: TieredThrottlerGuard },
        { provide: IRateLimitSettingsService, useValue: settings },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.listen(0, '127.0.0.1');
  });

  afterAll(async () => {
    if (app) await app.close();
    if (prevEnabled === undefined) delete process.env.RATE_LIMIT_ENABLED;
    else process.env.RATE_LIMIT_ENABLED = prevEnabled;
  });

  it('a mass resume of many sessions is never refused by a shared bucket', async () => {
    // 20 sessions × 3 resumes = 60 calls, far past the ordinary tier's 2.
    for (let s = 0; s < 20; s++) {
      for (let r = 0; r < 3; r++) expect((await post(`/stream/session/mass-${s}/refresh-ticket`)).status).toBe(200);
    }
  });

  it('one session is still bounded, at the governed relaxed limit', async () => {
    for (let i = 0; i < RELAXED.limit; i++) expect((await post('/stream/session/loop/refresh-ticket')).status).toBe(200);
    expect((await post('/stream/session/loop/refresh-ticket')).status).toBe(429);
    // Another session is unaffected.
    expect((await post('/stream/session/other-session/refresh-ticket')).status).toBe(200);
  });

  it('other routes keep the ordinary tier', async () => {
    expect((await post('/stream/session/x/other')).status).toBe(200);
    expect((await post('/stream/session/y/other')).status).toBe(200);
    expect((await post('/stream/session/z/other')).status).toBe(429);
  });

  it('the real refresh-ticket route carries exactly this posture', () => {
    const handler = TranscriptionJobController.prototype.refreshStreamTicket;
    expect(Reflect.getMetadata('THROTTLER:SKIPdefault', handler)).toBe(true);
    expect(new Reflector().get(THROTTLE_PER_PARAM_KEY, handler)).toEqual({ tier: 'relaxed', param: 'sessionId' });
  });
});

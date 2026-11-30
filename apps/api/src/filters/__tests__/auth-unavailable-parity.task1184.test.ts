/**
 * TASK-1184 W11b (F-E14-2) — through a real Nest pipeline: the REAL `UnifiedAuthGuard`, the CLS
 * request-id middleware and the global filters.
 *
 *  - An API-key lookup that cannot reach the database answers 503 + `Retry-After` in the gateway's
 *    downstream-unavailable shape (`code: GATEWAY.DOWNSTREAM_UNAVAILABLE`, `correlationId` =
 *    `X-Request-Id`), not `401 Invalid API key` (lab E-14: 160/160 session creates got 401 while the
 *    DB pool was stuck).
 *  - A key the lookup really did not find stays 401, with no `Retry-After`.
 *  - The guard (in `@arcaai/applications`, which cannot import the gateway) mirrors the gateway's
 *    code, seconds and body; this file holds the two equal.
 */
/* eslint-disable @typescript-eslint/no-explicit-any -- test doubles stand in for framework types */
import {
  AUTH_UNAVAILABLE_RETRY_AFTER_SECONDS,
  authenticationUnavailableException,
  DOWNSTREAM_UNAVAILABLE_CODE,
  UnifiedAuthGuard,
} from '@arcaai/applications';
import { Controller, Get, type INestApplication, UnauthorizedException } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ClsModule, ClsService } from 'nestjs-cls';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { CLS_MODULE_OPTIONS } from '../../request-id';
import { DOWNSTREAM_ERROR_CODE, DOWNSTREAM_RETRY_AFTER_SECONDS, buildDownstreamErrorBody } from '../downstream-error';
import { GLOBAL_EXCEPTION_FILTERS } from '../global-filters';

@Controller('probe')
class ProbeController {
  @Get()
  get() {
    return { ok: true };
  }
}

describe('auth lookup unavailable — parity with the gateway downstream contract', () => {
  it('mirrors the gateway code, Retry-After seconds and body', () => {
    expect(DOWNSTREAM_UNAVAILABLE_CODE).toBe(DOWNSTREAM_ERROR_CODE);
    expect(AUTH_UNAVAILABLE_RETRY_AFTER_SECONDS).toBe(DOWNSTREAM_RETRY_AFTER_SECONDS);

    const { correlationId: _omitted, ...gatewayBody } = buildDownstreamErrorBody({ status: 503, capability: 'Authentication', correlationId: undefined });
    expect(authenticationUnavailableException().getResponse()).toEqual(gatewayBody);
    expect(authenticationUnavailableException().getStatus()).toBe(503);
  });
});

describe('auth lookup unavailable — through the real guard and filters', () => {
  let app: INestApplication;
  const apiKeyService = {
    extractApiKeyFromRequest: vi.fn((req: any) => req.headers['x-api-key'] ?? null),
    authenticateByRawKey: vi.fn(),
    hasScope: vi.fn().mockReturnValue(true),
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [ClsModule.forRoot(CLS_MODULE_OPTIONS)],
      controllers: [ProbeController],
      providers: [
        ...GLOBAL_EXCEPTION_FILTERS.map((useClass) => ({ provide: APP_FILTER, useClass })),
        {
          provide: APP_GUARD,
          inject: [Reflector, ClsService],
          useFactory: (reflector: Reflector, cls: ClsService) =>
            new UnifiedAuthGuard(reflector, apiKeyService as any, { buildAbility: vi.fn() } as any, cls as any, undefined, undefined),
        },
      ],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => {
    apiKeyService.authenticateByRawKey.mockReset();
  });

  it('a stuck DB pool during the key lookup is 503 + Retry-After with the downstream body', async () => {
    apiKeyService.authenticateByRawKey.mockRejectedValue(new Error('timeout exceeded when trying to connect'));

    const res = await request(app.getHttpServer()).get('/probe').set('X-API-Key', 'hope_sk_live_abcdef123456');

    expect(res.status).toBe(503);
    expect(res.headers['retry-after']).toBe(String(DOWNSTREAM_RETRY_AFTER_SECONDS));
    expect(res.body).toMatchObject({
      statusCode: 503,
      code: DOWNSTREAM_ERROR_CODE,
      message: 'Authentication is temporarily unavailable. Please retry.',
      correlationId: res.headers['x-request-id'],
    });
    expect(JSON.stringify(res.body)).not.toMatch(/timeout exceeded|hope_sk/);
  });

  it('a key the lookup did not find stays 401 "Invalid API key", with no Retry-After', async () => {
    apiKeyService.authenticateByRawKey.mockRejectedValue(new UnauthorizedException('Invalid API key'));

    const res = await request(app.getHttpServer()).get('/probe').set('X-API-Key', 'hope_sk_live_unknown00000');

    expect(res.status).toBe(401);
    expect(res.body.message).toBe('Invalid API key');
    expect(res.headers['retry-after']).toBeUndefined();
  });
});

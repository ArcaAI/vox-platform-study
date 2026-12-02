/**
 * TASK-1184 W8 F8 (OD-W7-46) — ticket auth on SSE/HTTP (`JwtAuthGuard.handleTicketAuth`) reads a
 * ticket-store outage as retryable: HTTP 503 with `Retry-After`, not 401.
 *
 * Guards run BEFORE interceptors, so `ExceptionInterceptor`'s 503 → `Retry-After` never sees a guard
 * rejection. The guard therefore writes the header itself, and this suite proves it reaches the wire
 * through a real Nest app with the production global filters. Store up + unknown ticket stays the
 * generic 401 (no enumeration oracle).
 */
import { Controller, Get, type INestApplication, ServiceUnavailableException, UseGuards } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR, Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ClsModule, ClsService } from 'nestjs-cls';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { GLOBAL_EXCEPTION_FILTERS } from '../../filters/global-filters';
import { ContextInterceptor } from '../../interceptors/context.interceptor';
import { ExceptionInterceptor } from '../../interceptors/exception.interceptor';
import { StreamScope } from '../../modules/auth/decorators/stream-scope.decorator';
import { StreamTicketService } from '../../modules/auth/stream-ticket.service';
import { CLS_MODULE_OPTIONS } from '../../request-id';
import { JwtAuthGuard } from '../jwtauth.guard';

vi.mock('@nestjs/passport', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@nestjs/passport')>();
  return { ...actual, AuthGuard: () => class {} };
});

const ticketService = {
  consumeTicket: vi.fn(),
  isStoreAvailable: vi.fn(() => true),
  storeRetryAfterSeconds: vi.fn(() => 2),
};

@Controller('t')
class StreamController {
  @Get('jobs/:jobId/stream')
  @StreamScope({ namespace: 'consultation_job', param: 'jobId' })
  @UseGuards(JwtAuthGuard)
  stream() {
    return { ok: true };
  }
}

// The suite runs without emitDecoratorMetadata; declare the guard's constructor types the way tsc would.
Reflect.defineMetadata('design:paramtypes', [Reflector, StreamTicketService, ClsService], JwtAuthGuard);

const silent = { log: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn(), verbose: vi.fn(), fatal: vi.fn() };

describe('TASK-1184 W8 F8 — JwtAuthGuard ticket auth during a ticket-store outage', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [ClsModule.forRoot(CLS_MODULE_OPTIONS)],
      controllers: [StreamController],
      providers: [
        Reflector,
        JwtAuthGuard,
        { provide: StreamTicketService, useValue: ticketService },
        ...GLOBAL_EXCEPTION_FILTERS.map((useClass) => ({ provide: APP_FILTER, useClass })),
        { provide: APP_INTERCEPTOR, useClass: ContextInterceptor },
        { provide: APP_INTERCEPTOR, useClass: ExceptionInterceptor },
      ],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.useLogger(silent);
    await app.init();
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  beforeEach(() => {
    ticketService.consumeTicket.mockReset();
    ticketService.isStoreAvailable.mockReset().mockReturnValue(true);
    ticketService.storeRetryAfterSeconds.mockReset().mockReturnValue(2);
  });

  it('store down: 503 with Retry-After on the wire, and the ticket is NOT consumed', async () => {
    ticketService.isStoreAvailable.mockReturnValue(false);

    const res = await request(app.getHttpServer()).get('/t/jobs/job-1/stream?ticket=tkt').expect(503);

    expect(res.headers['retry-after']).toBe('2');
    expect(res.body).toMatchObject({ statusCode: 503, retryAfterSeconds: 2 });
    expect(ticketService.consumeTicket).not.toHaveBeenCalled();
  });

  it('the store dies DURING the consume (null, then disconnected): 503 + Retry-After, never 401', async () => {
    ticketService.isStoreAvailable.mockReturnValueOnce(true).mockReturnValue(false);
    ticketService.consumeTicket.mockResolvedValue(null);

    const res = await request(app.getHttpServer()).get('/t/jobs/job-1/stream?ticket=tkt').expect(503);

    expect(res.headers['retry-after']).toBe('2');
  });

  it('store UP and an unknown ticket: still the generic 401, no Retry-After', async () => {
    ticketService.consumeTicket.mockResolvedValue(null);

    const res = await request(app.getHttpServer()).get('/t/jobs/job-1/stream?ticket=tkt').expect(401);

    expect(res.headers['retry-after']).toBeUndefined();
    expect(res.body.code).toBe('HTTP.UNAUTHORIZED');
  });

  it('a valid ticket still authenticates', async () => {
    ticketService.consumeTicket.mockResolvedValue({
      userId: 'u',
      tenantId: 't',
      scope: 'consultation_job:job-1',
      exp: Date.now() + 30_000,
      impersonatedBy: null,
    });

    await request(app.getHttpServer()).get('/t/jobs/job-1/stream?ticket=tkt').expect(200);
  });

  it('unit: the guard throws a ServiceUnavailableException carrying the hint (no response object needed)', async () => {
    ticketService.isStoreAvailable.mockReturnValue(false);
    const guard = new JwtAuthGuard(
      { getAllAndOverride: vi.fn(() => undefined) } as unknown as Reflector,
      ticketService as never,
      { set: vi.fn() } as never,
    );
    const ctx = {
      getHandler: vi.fn(),
      getClass: vi.fn(),
      switchToHttp: () => ({ getRequest: () => ({ query: { ticket: 'tkt' }, params: {} }) }),
    } as never;

    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});

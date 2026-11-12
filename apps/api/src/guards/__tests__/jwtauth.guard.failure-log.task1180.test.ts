/**
 * TASK-1180 TS-7 — the stream-ticket path attaches its reason to the 401 it
 * throws and writes no line of its own (one failure line per request, from
 * the terminal filter).
 */
import { ExecutionContext, Logger, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { SKIP_AUTH_KEY } from '@arcaai/applications';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { readFailureLogContext } from '../../filters/failure-log';
import { STREAM_SCOPE_METADATA } from '../../modules/auth/decorators/stream-scope.decorator';
import { JwtAuthGuard } from '../jwtauth.guard';

vi.mock('@nestjs/passport', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@nestjs/passport')>();
  return { ...actual, AuthGuard: () => class {} };
});

function ctx(params: Record<string, string> = {}): ExecutionContext {
  const request = { query: { ticket: 'tkt' }, params };
  return { getHandler: vi.fn(), getClass: vi.fn(), switchToHttp: () => ({ getRequest: () => request }) } as unknown as ExecutionContext;
}

function guardWith(scope: unknown, stored: unknown): JwtAuthGuard {
  const reflector = {
    getAllAndOverride: vi.fn((key: unknown) => (key === SKIP_AUTH_KEY ? false : key === STREAM_SCOPE_METADATA ? scope : undefined)),
  } as unknown as Reflector;
  return new JwtAuthGuard(reflector, { consumeTicket: vi.fn().mockResolvedValue(stored) } as never, { set: vi.fn() } as never);
}

async function rejection(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (e) {
    return e;
  }
  throw new Error('expected a rejection');
}

describe('JwtAuthGuard ticket failures (TASK-1180)', () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  it.each([
    ['an unknown or spent ticket', undefined, null, { reason: 'stream_ticket_invalid' }],
    ['a route with no @StreamScope', undefined, { userId: 'u', tenantId: 't', scope: 'a:b' }, { reason: 'stream_scope_undeclared' }],
    [
      'a missing path param',
      { namespace: 'consultation_job', param: 'jobId' },
      { userId: 'u', tenantId: 't', scope: 'a:b' },
      { reason: 'stream_scope_param_missing', param: 'jobId' },
    ],
  ])('%s: attaches the reason, logs nothing', async (_label, scope, stored, expected) => {
    const err = await rejection(guardWith(scope, stored).canActivate(ctx()));
    expect(err).toBeInstanceOf(UnauthorizedException);
    expect(readFailureLogContext(err)).toMatchObject(expected);
    expect(warn).not.toHaveBeenCalled();
  });

  it('a scope mismatch names expected and actual', async () => {
    const err = await rejection(
      guardWith({ namespace: 'consultation_job', param: 'jobId' }, { userId: 'u', tenantId: 't', scope: 'consultation_job:other' }).canActivate(
        ctx({ jobId: 'job-1' }),
      ),
    );
    expect(readFailureLogContext(err)).toMatchObject({
      reason: 'stream_scope_mismatch',
      expected: 'consultation_job:job-1',
      actual: 'consultation_job:other',
    });
    expect(warn).not.toHaveBeenCalled();
  });
});

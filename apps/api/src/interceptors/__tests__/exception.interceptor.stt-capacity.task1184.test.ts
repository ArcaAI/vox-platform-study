/**
 * TASK-1184 W4 (AC-5, OD-5/OD-19) — a session create over STT capacity leaves the gateway as
 * 429 with `Retry-After` set from the refusal's own retry hint (STT's heartbeat cadence), and the
 * typed body (`code`, `scope`, `retryAfterSeconds`) untouched.
 */
/* eslint-disable @typescript-eslint/no-explicit-any -- test doubles stand in for framework types */
import { SttCapacityExceededException } from '@arcaai/applications';
import { CallHandler, ExecutionContext, HttpException, HttpStatus } from '@nestjs/common';
import { firstValueFrom, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { ExceptionInterceptor } from '../exception.interceptor';

function run(err: unknown): Promise<{ caught: any; headers: Record<string, string> }> {
  const headers: Record<string, string> = {};
  const context = {
    switchToHttp: () => ({
      getRequest: () => ({ method: 'POST', url: '/api/v1/audio/transcription-jobs/stream/session' }),
      getResponse: () => ({ setHeader: vi.fn((k: string, v: string) => (headers[k] = v)), getHeader: (k: string) => headers[k] }),
    }),
  } as unknown as ExecutionContext;
  const interceptor = new ExceptionInterceptor({ getId: () => 'corr-c', get: () => undefined } as any);
  const next: CallHandler = { handle: () => throwError(() => err) };
  return firstValueFrom(interceptor.intercept(context, next)).then(
    () => {
      throw new Error('expected a throw');
    },
    (caught) => ({ caught, headers }),
  );
}

describe('ExceptionInterceptor — STT over capacity', () => {
  it('answers 429 with Retry-After from the refusal and keeps the typed body', async () => {
    const { caught, headers } = await run(new SttCapacityExceededException({ scope: 'fleet', used: 40, limit: 40, retryAfterSeconds: 12 }));

    expect(caught).toBeInstanceOf(HttpException);
    expect(caught.getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
    expect(headers['Retry-After']).toBe('12');
    expect(caught.getResponse()).toMatchObject({ code: 'STT_CAPACITY_EXCEEDED', scope: 'fleet', retryAfterSeconds: 12 });
  });

  it('a 429 without a retry hint gets no invented Retry-After here', async () => {
    const { headers } = await run(new HttpException({ statusCode: 429, message: 'x' }, HttpStatus.TOO_MANY_REQUESTS));
    expect(headers['Retry-After']).toBeUndefined();
  });
});

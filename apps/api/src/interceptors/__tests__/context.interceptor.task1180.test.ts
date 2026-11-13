/**
 * TASK-1180 — the access line.
 *
 *  - N-1 / TS-13: no access line for probes and scrapes (health, live, ready,
 *    startup, metrics) — on the dev cluster they were a large share of the
 *    gateway's `Request completed` lines and answered no operator question.
 *  - OD-6: `clientIp` is hashed with the shared `redactId`, never raw.
 *  - TS-8: the line names the route TEMPLATE, never `request.url`.
 *  - TS-7: a rejected `x-tenant-id` attaches context to the 400 it throws; the
 *    terminal filter writes the one line.
 */
import { redactId } from '@arcaai/applications';
import { BadRequestException, ExecutionContext } from '@nestjs/common';
import { firstValueFrom, of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { readFailureLogContext } from '../../filters/failure-log';
import { ContextInterceptor } from '../context.interceptor';

function context(url: string, routePath: string | undefined, extra: Record<string, unknown> = {}): ExecutionContext {
  const request = { url, method: 'GET', ip: '203.0.113.7', headers: {}, ...(routePath ? { route: { path: routePath } } : {}), ...extra };
  return {
    switchToHttp: () => ({ getRequest: () => request, getResponse: () => ({ statusCode: 200 }) }),
  } as unknown as ExecutionContext;
}

function cls(user?: unknown) {
  return { get: vi.fn((key: string) => (key === 'user' ? user : undefined)), set: vi.fn(), getId: vi.fn(() => 'req-1') };
}

async function run(interceptor: ContextInterceptor, ctx: ExecutionContext): Promise<void> {
  await firstValueFrom(interceptor.intercept(ctx, { handle: () => of('ok') }));
}

describe('ContextInterceptor access line (TASK-1180)', () => {
  it.each([
    ['/api/v1/health', '/api/v1/health'],
    ['/api/v1/health/live', '/api/v1/health/live'],
    ['/api/v1/health/ready', '/api/v1/health/ready'],
    ['/api/v1/health/startup', '/api/v1/health/startup'],
    ['/metrics', '/metrics'],
  ])('writes no access line for the probe %s', async (url, route) => {
    const interceptor = new ContextInterceptor(cls() as never);
    const log = vi.spyOn((interceptor as unknown as { logger: { log: () => void } }).logger, 'log');

    await run(interceptor, context(url, route));

    expect(log).not.toHaveBeenCalled();
  });

  // OD-14 (owner, 2026-11-13), the gateway half: internal services poll these routes (the
  // readiness-triggered effective-config refresh, the harness live-handoff wait). A completed
  // poll writes no line; a failed one is still written once by the terminal filter.
  it.each([
    ['/api/v1/internal/effective-config?service=stt', '/api/v1/internal/effective-config'],
    ['/api/v1/internal/harness/consultations/c1/live-handoff', '/api/v1/internal/harness/consultations/:id/live-handoff'],
  ])('writes no access line for the completed internal poll %s', async (url, route) => {
    const interceptor = new ContextInterceptor(cls() as never);
    const log = vi.spyOn((interceptor as unknown as { logger: { log: () => void } }).logger, 'log');

    await run(interceptor, context(url, route));

    expect(log).not.toHaveBeenCalled();
  });

  it('still logs a route that merely contains the word health', async () => {
    const interceptor = new ContextInterceptor(cls() as never);
    const log = vi.spyOn((interceptor as unknown as { logger: { log: () => void } }).logger, 'log');

    await run(interceptor, context('/api/v1/admin/guardrail/metrics/health', '/api/v1/admin/guardrail/metrics/health'));

    expect(log).toHaveBeenCalledTimes(1);
  });

  it('logs the route template and a hashed client address', async () => {
    const interceptor = new ContextInterceptor(cls() as never);
    const log = vi.spyOn((interceptor as unknown as { logger: { log: (m: unknown) => void } }).logger, 'log');

    await run(interceptor, context('/api/v1/consultations/abc?patient=jane', '/api/v1/consultations/:id'));

    const line = log.mock.calls[0][0] as Record<string, unknown>;
    expect(line.route).toBe('/api/v1/consultations/:id');
    expect(JSON.stringify(line)).not.toContain('jane');
    expect(line.clientIp).toBe(redactId('203.0.113.7'));
  });

  it('a rejected x-tenant-id attaches its reason to the 400 and writes no line of its own', () => {
    const interceptor = new ContextInterceptor(cls({ tenantId: 'tenant-A' }) as never);
    const warn = vi.spyOn((interceptor as unknown as { logger: { warn: () => void } }).logger, 'warn');

    let thrown: unknown;
    try {
      interceptor.intercept(context('/api/v1/x', '/api/v1/x', { headers: { 'x-tenant-id': 'tenant-B' } }), { handle: () => of('ok') });
    } catch (e) {
      thrown = e;
    }

    expect(thrown).toBeInstanceOf(BadRequestException);
    expect(warn).not.toHaveBeenCalled();
    expect(readFailureLogContext(thrown)).toMatchObject({ reason: 'tenant_header_mismatch', tenantIdHeader: 'tenant-B', jwtTenantId: 'tenant-A' });
  });
});

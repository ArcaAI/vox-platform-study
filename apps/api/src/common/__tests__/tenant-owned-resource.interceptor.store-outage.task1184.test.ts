/**
 * TASK-1184 W8 E6 — a StreamSession ownership check whose binding store is DOWN answers a retryable
 * 503 + `Retry-After`, never the 404 it used to (lab E-18 §17 test ii: a live session's
 * `refresh-ticket` answered 404 twice during a Valkey restart, and vox treats a refresh 404 as fatal).
 *
 * Three outcomes, kept apart:
 *  (a) read, and absent / another tenant / another user → 404 (unchanged, 404-over-403);
 *  (b) the store could not answer → 503 + Retry-After, whatever the session is (no existence oracle);
 *  (c) read, and owned → the handler runs.
 */
import 'reflect-metadata';
import { describe, it, expect, vi } from 'vitest';
import { HttpStatus, NotFoundException, ServiceUnavailableException, type CallHandler, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { of, firstValueFrom } from 'rxjs';
import { CacheStoreUnavailableError } from '@arcaai/applications';
import { TenantOwnedResourceInterceptor } from '../tenant-owned-resource.interceptor';
import { DOWNSTREAM_RETRY_AFTER_SECONDS } from '../../filters/downstream-error';

const TENANT = 'tenant-A';
const OWNER = 'user-owner';
const REFRESH_ROUTE = { modelName: 'StreamSession', paramName: 'sessionId', lookup: 'session' };
const DELETE_ROUTE = { ...REFRESH_ROUTE, allowFinalized: true };

function harness(opts: {
  route?: Record<string, unknown>;
  tenantId?: string;
  userId?: string;
  lookupBinding: ReturnType<typeof vi.fn>;
  lookupFinalized?: ReturnType<typeof vi.fn>;
}) {
  const reflector = { getAllAndOverride: vi.fn().mockReturnValue(opts.route ?? REFRESH_ROUTE) } as unknown as Reflector;
  const clsState: Record<string, unknown> = { tenantId: opts.tenantId ?? TENANT, user: { id: opts.userId ?? OWNER } };
  const cls = { get: vi.fn((key: string) => clsState[key]) };
  const binding = { lookupBinding: opts.lookupBinding, lookupFinalized: opts.lookupFinalized ?? vi.fn().mockResolvedValue(null) };
  const interceptor = new TenantOwnedResourceInterceptor(
    reflector,
    cls as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    binding as never,
  );
  const headers = new Map<string, string>();
  const response = {
    setHeader: vi.fn((name: string, value: string) => headers.set(name, value)),
    getHeader: vi.fn((name: string) => headers.get(name)),
  };
  const ctx = {
    getHandler: () => () => undefined,
    getClass: () => class {},
    switchToHttp: () => ({ getRequest: () => ({ params: { sessionId: 'sess-1' } }), getResponse: () => response }),
  } as unknown as ExecutionContext;
  const next: CallHandler = { handle: vi.fn().mockReturnValue(of('handled')) };
  return { interceptor, ctx, next, headers, binding };
}

const outage = () => vi.fn().mockRejectedValue(new CacheStoreUnavailableError('not_connected'));

describe('TenantOwnedResourceInterceptor — StreamSession store outage (TASK-1184 W8 E6)', () => {
  it('(b) answers 503 with Retry-After when the live-binding read reports the store unavailable', async () => {
    const h = harness({ lookupBinding: outage() });
    const error = await h.interceptor.intercept(h.ctx, h.next).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect((error as ServiceUnavailableException).getStatus()).toBe(HttpStatus.SERVICE_UNAVAILABLE);
    expect(h.headers.get('Retry-After')).toBe(String(DOWNSTREAM_RETRY_AFTER_SECONDS));
    expect(h.next.handle).not.toHaveBeenCalled();
  });

  it('(b) a LOADING / failed-command outage is the same 503', async () => {
    const h = harness({ lookupBinding: vi.fn().mockRejectedValue(new CacheStoreUnavailableError('command_failed')) });
    await expect(h.interceptor.intercept(h.ctx, h.next)).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('(b) TASK-1184 W8 F7 — a TIMED-OUT read (dead link, lab E-8) is the same 503 + Retry-After, not a 500', async () => {
    const h = harness({ lookupBinding: vi.fn().mockRejectedValue(new CacheStoreUnavailableError('command_timeout')) });
    const error = await h.interceptor.intercept(h.ctx, h.next).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect(h.headers.get('Retry-After')).toBe(String(DOWNSTREAM_RETRY_AFTER_SECONDS));
  });

  it('(b) the DELETE route: an outage on the finalized-marker read is a 503 too, never a 404', async () => {
    const h = harness({ route: DELETE_ROUTE, lookupBinding: vi.fn().mockResolvedValue(null), lookupFinalized: outage() });
    await expect(h.interceptor.intercept(h.ctx, h.next)).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('(b) is no existence oracle: on DELETE both records are read regardless, so a live session and an absent one fail alike', async () => {
    // Live binding present, finalized read fails: still 503 — the answer to an outage never depends on
    // which record exists.
    const live = harness({
      route: DELETE_ROUTE,
      lookupBinding: vi.fn().mockResolvedValue({ tenantId: TENANT, userId: OWNER }),
      lookupFinalized: outage(),
    });
    await expect(live.interceptor.intercept(live.ctx, live.next)).rejects.toBeInstanceOf(ServiceUnavailableException);
    const absent = harness({ route: DELETE_ROUTE, lookupBinding: vi.fn().mockResolvedValue(null), lookupFinalized: outage() });
    await expect(absent.interceptor.intercept(absent.ctx, absent.next)).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('(b) a cross-tenant caller during an outage gets the same 503 — nothing about the session is read', async () => {
    const h = harness({ tenantId: 'tenant-B', lookupBinding: outage() });
    await expect(h.interceptor.intercept(h.ctx, h.next)).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('a non-store error from the lookup is NOT widened into a 503', async () => {
    const h = harness({ lookupBinding: vi.fn().mockRejectedValue(new Error('boom')) });
    const error = await h.interceptor.intercept(h.ctx, h.next).catch((e: unknown) => e);
    expect(error).not.toBeInstanceOf(ServiceUnavailableException);
    expect(h.headers.has('Retry-After')).toBe(false);
  });

  it('(a) store up, binding absent → 404, no Retry-After', async () => {
    const h = harness({ lookupBinding: vi.fn().mockResolvedValue(null) });
    await expect(h.interceptor.intercept(h.ctx, h.next)).rejects.toBeInstanceOf(NotFoundException);
    expect(h.headers.has('Retry-After')).toBe(false);
  });

  it('(a) store up, cross-tenant probe → 404', async () => {
    const h = harness({ tenantId: 'tenant-B', lookupBinding: vi.fn().mockResolvedValue({ tenantId: TENANT, userId: OWNER }) });
    await expect(h.interceptor.intercept(h.ctx, h.next)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('(a) store up, same tenant different user → 404', async () => {
    const h = harness({ userId: 'user-attacker', lookupBinding: vi.fn().mockResolvedValue({ tenantId: TENANT, userId: OWNER }) });
    await expect(h.interceptor.intercept(h.ctx, h.next)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('(c) store up, owned → the handler runs', async () => {
    const h = harness({ lookupBinding: vi.fn().mockResolvedValue({ tenantId: TENANT, userId: OWNER }) });
    await expect(firstValueFrom(await h.interceptor.intercept(h.ctx, h.next))).resolves.toBe('handled');
  });
});

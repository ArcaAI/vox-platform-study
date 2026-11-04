/** TASK-1143 AC-1 to AC-5, OD-4 — the live monitor's routes and their pre-stream gate. */
import 'reflect-metadata';
import { BadRequestException, ForbiddenException, NotFoundException, type ExecutionContext } from '@nestjs/common';
import { GUARDS_METADATA, MODULE_METADATA, PATH_METADATA, SSE_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { ModulesContainer } from '@nestjs/core/injector/modules-container';
import {
  API_KEY_FORBIDDEN,
  CONSULTATION_LIVE_TICKET_NAMESPACE,
  CONSULTATION_LIVE_TRANSCRIPT_TICKET_NAMESPACE,
  REQUIRED_PERMISSIONS_KEY,
  SERVICE_ACCOUNT_FORBIDDEN,
  SERVICE_ACCOUNT_REQUIRED_SCOPES,
  SERVICE_ACCOUNT_TOKEN_HEADER,
  UnifiedAuthGuard,
} from '@arcaai/applications';
import { describe, expect, it, vi } from 'vitest';
import { auditServiceAccountReachableRoutesAreDeclared } from '../../../bootstrap/service-account-surface-audit';
import { TENANT_OWNED_RESOURCE_KEY } from '../../../common/tenant-owned-resource.decorator';
import { STREAM_SCOPE_METADATA } from '../../auth/decorators/stream-scope.decorator';
import { AdminConsultationController } from '../admin-consultation.controller';
import {
  AdminConsultationLiveController,
  ConsultationLiveStreamGuard,
  ConsultationLiveTranscriptStreamGuard,
  parseLiveAfterSeq,
  parseLiveSince,
} from '../admin-consultation-live.controller';
import { ConsultationModule } from '../consultation.module';

const stream = AdminConsultationLiveController.prototype.streamEvents;
const list = AdminConsultationLiveController.prototype.listActive;
const transcript = AdminConsultationLiveController.prototype.streamTranscript;

describe('routes', () => {
  it('lives on the admin plane, closed to both machine credentials (OD-4)', () => {
    expect(Reflect.getMetadata(PATH_METADATA, AdminConsultationLiveController)).toBe('admin/consultations');
    expect(Reflect.getMetadata(API_KEY_FORBIDDEN, AdminConsultationLiveController)).toBe(true);
    expect(Reflect.getMetadata(SERVICE_ACCOUNT_FORBIDDEN, AdminConsultationLiveController)).toBe(true);
    // Declaring a scope too would be a same-level contradiction, which assertion G refuses at boot.
    expect(Reflect.getMetadata(SERVICE_ACCOUNT_REQUIRED_SCOPES, AdminConsultationLiveController)).toBeUndefined();
    expect(Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, AdminConsultationLiveController)).toEqual([{ action: 'read', subject: 'Consultation' }]);
    expect(Reflect.getMetadata(PATH_METADATA, list)).toBe('live');
    expect(Reflect.getMetadata(PATH_METADATA, stream)).toBe('live/events');
  });

  it('declares the stream as SSE, with the tenant-bound ticket scope and the pre-stream gate', () => {
    expect(Reflect.getMetadata(SSE_METADATA, stream)).toBe(true);
    expect(Reflect.getMetadata(STREAM_SCOPE_METADATA, stream)).toEqual({ namespace: CONSULTATION_LIVE_TICKET_NAMESPACE, workingTenant: true });
    expect(Reflect.getMetadata(GUARDS_METADATA, stream)).toContain(ConsultationLiveStreamGuard);
  });

  it('is registered before `GET admin/consultations/:id`, which would capture `live`', () => {
    const controllers = Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, ConsultationModule) as unknown[];
    expect(controllers.indexOf(AdminConsultationLiveController)).toBeGreaterThanOrEqual(0);
    expect(controllers.indexOf(AdminConsultationLiveController)).toBeLessThan(controllers.indexOf(AdminConsultationController));
  });
});

describe('machine credentials (OD-4)', () => {
  const routes = [
    ['GET admin/consultations/live', list],
    ['GET admin/consultations/live/events', stream],
    ['GET admin/consultations/:id/transcript/live', transcript],
  ] as const;

  function guardFor(handler: unknown, headers: Record<string, string>) {
    const apiKeys = {
      extractApiKeyFromRequest: vi.fn((request: { headers: Record<string, string> }) => request.headers['x-api-key'] ?? null),
      authenticateByRawKey: vi.fn(async () => ({ id: 'k-1', tenantId: 'tenant-a', userId: 'u-1', scopes: ['admin:*'] })),
      hasScope: vi.fn(() => true),
    };
    const serviceAccounts = {
      authenticateByToken: vi.fn(async () => ({ id: 'sa-1', tenantId: 'tenant-a', workingTenantId: 'tenant-a', scopes: ['svc:*'], roles: [] })),
      hasScope: vi.fn(() => true),
      serviceAccountRules: vi.fn(() => []),
    };
    const policyEngine = {
      buildAbility: vi.fn(),
      buildAbilityFromRules: vi.fn(() => ({ can: () => true, cannot: () => false, relevantRuleFor: () => undefined })),
    };
    const guard = new UnifiedAuthGuard(
      new Reflector(),
      apiKeys as never,
      policyEngine as never,
      { get: vi.fn(), set: vi.fn() } as never,
      undefined,
      undefined,
      serviceAccounts as never,
    );
    const context = {
      getType: () => 'http',
      getHandler: () => handler,
      getClass: () => AdminConsultationLiveController,
      switchToHttp: () => ({ getRequest: () => ({ headers, method: 'GET', url: '/x', ip: '127.0.0.1', params: {}, query: {} }) }),
    } as unknown as ExecutionContext;
    return { guard, context, serviceAccounts };
  }

  it.each(routes)('%s refuses a service-account token, even one holding svc:*', async (_route, handler) => {
    const { guard, context, serviceAccounts } = guardFor(handler, { [SERVICE_ACCOUNT_TOKEN_HEADER]: 'opaque' });
    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(ForbiddenException);
    expect(serviceAccounts.authenticateByToken).not.toHaveBeenCalled();
  });

  it.each(routes)('%s refuses an API key', async (_route, handler) => {
    const { guard, context } = guardFor(handler, { 'x-api-key': 'raw-key' });
    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('passes the boot audit: every admin route declares a svc scope or forbids machines, not both', () => {
    const controllers = new Map([
      ['0', { metatype: AdminConsultationLiveController, instance: Object.create(AdminConsultationLiveController.prototype) }],
    ]);
    const reflector = new Reflector();
    const app = {
      get: (token: unknown) => {
        if (token === ModulesContainer) return new Map([['m', { controllers }]]);
        if (token === Reflector) return reflector;
        throw new Error('unexpected token');
      },
    };
    expect(() => auditServiceAccountReachableRoutesAreDeclared(app as never)).not.toThrow();
  });
});

describe('the live transcript route', () => {
  it('is an SSE route, ticketed per consultation, gated before the stream opens', () => {
    expect(Reflect.getMetadata(PATH_METADATA, transcript)).toBe(':id/transcript/live');
    expect(Reflect.getMetadata(SSE_METADATA, transcript)).toBe(true);
    expect(CONSULTATION_LIVE_TRANSCRIPT_TICKET_NAMESPACE).toBe('consultation_live_transcript');
    expect(Reflect.getMetadata(STREAM_SCOPE_METADATA, transcript)).toEqual({ namespace: CONSULTATION_LIVE_TRANSCRIPT_TICKET_NAMESPACE, param: 'id' });
    expect(Reflect.getMetadata(GUARDS_METADATA, transcript)).toContain(ConsultationLiveTranscriptStreamGuard);
  });

  it('asserts tenant ownership, letting a super admin with a selected tenant reach the guard that checks it', () => {
    expect(Reflect.getMetadata(TENANT_OWNED_RESOURCE_KEY, transcript)).toEqual({ modelName: 'Consultation', paramName: 'id', scope: 'super-admin' });
  });

  it('opens from `afterSeq`', () => {
    const openStream = vi.fn(() => 'stream');
    const controller = new AdminConsultationLiveController({} as never, { openStream } as never);
    expect(controller.streamTranscript('c-1', '12')).toBe('stream');
    expect(openStream).toHaveBeenCalledWith('c-1', 12);
  });
});

describe('parseLiveAfterSeq', () => {
  it.each([
    [undefined, undefined],
    ['', undefined],
    ['0', 0],
    ['41', 41],
  ])('%s -> %s', (raw, parsed) => {
    expect(parseLiveAfterSeq(raw)).toBe(parsed);
  });

  it.each(['-1', '1.5', 'abc'])('refuses %s', (raw) => {
    expect(() => parseLiveAfterSeq(raw)).toThrow(BadRequestException);
  });
});

describe('ConsultationLiveTranscriptStreamGuard', () => {
  function build(
    options: {
      cls?: Record<string, unknown>;
      headers?: Record<string, string>;
      query?: Record<string, unknown>;
      access?: ReturnType<typeof vi.fn>;
      assertInTenant?: ReturnType<typeof vi.fn>;
    } = {},
  ) {
    const assertCanMonitor = options.access ?? vi.fn(async ({ tenantId }: { tenantId: string }) => tenantId);
    const assertInTenant = options.assertInTenant ?? vi.fn(async () => undefined);
    const cls = { get: (key: string) => options.cls?.[key] };
    const guard = new ConsultationLiveTranscriptStreamGuard({ assertCanMonitor } as never, cls as never, { assertInTenant } as never);
    const context = {
      getType: () => 'http',
      switchToHttp: () => ({ getRequest: () => ({ headers: options.headers ?? {}, query: options.query ?? {}, params: { id: 'c-1' } }) }),
    } as unknown as ExecutionContext;
    return { guard, context, assertCanMonitor, assertInTenant };
  }

  it('checks the role, then that the consultation is the working tenant`s', async () => {
    const user = { id: 'a-1', tenantId: 'tenant-a' };
    const { guard, context, assertCanMonitor, assertInTenant } = build({ cls: { user, tenantId: 'tenant-a' } });
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(assertCanMonitor).toHaveBeenCalledWith({ user, serviceAccount: undefined, tenantId: 'tenant-a' });
    expect(assertInTenant).toHaveBeenCalledWith('c-1', 'tenant-a');
  });

  it('holds a super admin to the tenant the console selected', async () => {
    const user = { id: 'sa-1', tenantId: '', roles: ['SUPER_ADMIN'] };
    const selected = '50000000-0000-0000-0000-000000000000';
    const { guard, context, assertInTenant } = build({ cls: { user }, headers: { 'x-tenant-id': selected } });
    await guard.canActivate(context);
    expect(assertInTenant).toHaveBeenCalledWith('c-1', selected);
  });

  it('refuses another role with 403 before it looks at the consultation', async () => {
    const access = vi.fn(async () => Promise.reject(new ForbiddenException()));
    const { guard, context, assertInTenant } = build({ cls: { user: { id: 'd-1' }, tenantId: 'tenant-a' }, access });
    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(ForbiddenException);
    expect(assertInTenant).not.toHaveBeenCalled();
  });

  it('answers 404 for a cross-tenant id, before the stream opens', async () => {
    const assertInTenant = vi.fn(async () => Promise.reject(new NotFoundException()));
    const { guard, context } = build({ cls: { user: { id: 'a-1' }, tenantId: 'tenant-a' }, assertInTenant });
    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('refuses a malformed `afterSeq` before the stream opens', async () => {
    const { guard, context } = build({ cls: { user: { id: 'a-1' }, tenantId: 'tenant-a' }, query: { afterSeq: 'abc' } });
    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('handlers', () => {
  it('lists through the service', async () => {
    const live = { listActive: vi.fn(async () => ({ sessions: [] })), subscribe: vi.fn() };
    await expect(new AdminConsultationLiveController(live as never, {} as never).listActive()).resolves.toEqual({ sessions: [] });
  });

  it('opens the stream from `since`', () => {
    const live = { listActive: vi.fn(), subscribe: vi.fn(() => 'stream') };
    expect(new AdminConsultationLiveController(live as never, {} as never).streamEvents('12')).toBe('stream');
    expect(live.subscribe).toHaveBeenCalledWith(12);
  });

  it('opens the stream live when `since` is absent', () => {
    const live = { listActive: vi.fn(), subscribe: vi.fn(() => 'stream') };
    new AdminConsultationLiveController(live as never, {} as never).streamEvents(undefined);
    expect(live.subscribe).toHaveBeenCalledWith(undefined);
  });
});

describe('parseLiveSince', () => {
  it.each([
    [undefined, undefined],
    ['', undefined],
    ['0', 0],
    ['41', 41],
  ])('%s -> %s', (raw, parsed) => {
    expect(parseLiveSince(raw)).toBe(parsed);
  });

  it.each(['-1', '1.5', 'abc', '1e3'])('refuses %s', (raw) => {
    expect(() => parseLiveSince(raw)).toThrow(BadRequestException);
  });
});

describe('ConsultationLiveStreamGuard', () => {
  function build(
    options: {
      cls?: Record<string, unknown>;
      headers?: Record<string, string>;
      query?: Record<string, unknown>;
      access?: ReturnType<typeof vi.fn>;
    } = {},
  ) {
    const assertCanMonitor = options.access ?? vi.fn(async ({ tenantId }: { tenantId: string }) => tenantId);
    const cls = { get: (key: string) => options.cls?.[key] };
    const guard = new ConsultationLiveStreamGuard({ assertCanMonitor } as never, cls as never);
    const context = {
      getType: () => 'http',
      switchToHttp: () => ({ getRequest: () => ({ headers: options.headers ?? {}, query: options.query ?? {} }) }),
    } as unknown as ExecutionContext;
    return { guard, context, assertCanMonitor };
  }

  it('checks a tenant admin against the CLS tenant', async () => {
    const user = { id: 'a-1', tenantId: 'tenant-a' };
    const { guard, context, assertCanMonitor } = build({ cls: { user, tenantId: 'tenant-a' } });
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(assertCanMonitor).toHaveBeenCalledWith({ user, serviceAccount: undefined, tenantId: 'tenant-a' });
  });

  it('checks a super admin against the tenant the console selected: guards run before the interceptor elevates it', async () => {
    const user = { id: 'sa-1', tenantId: '', roles: ['SUPER_ADMIN'] };
    const selected = '50000000-0000-0000-0000-000000000000';
    const { guard, context, assertCanMonitor } = build({ cls: { user }, headers: { 'x-tenant-id': selected } });
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(assertCanMonitor).toHaveBeenCalledWith(expect.objectContaining({ tenantId: selected }));
  });

  it('does not let a non-super caller choose a tenant with the header', async () => {
    const user = { id: 'd-1', tenantId: '', roles: ['DOCTOR'] };
    const { guard, context, assertCanMonitor } = build({ cls: { user }, headers: { 'x-tenant-id': '50000000-0000-0000-0000-000000000000' } });
    await guard.canActivate(context);
    expect(assertCanMonitor).toHaveBeenCalledWith(expect.objectContaining({ tenantId: undefined }));
  });

  it('refuses before the stream opens when the gate refuses', async () => {
    const access = vi.fn(async () => Promise.reject(new ForbiddenException()));
    const { guard, context } = build({ cls: { user: { id: 'd-1' }, tenantId: 'tenant-a' }, access });
    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('refuses a malformed `since` before the stream opens', async () => {
    const { guard, context } = build({ cls: { user: { id: 'a-1' }, tenantId: 'tenant-a' }, query: { since: 'abc' } });
    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(BadRequestException);
  });
});

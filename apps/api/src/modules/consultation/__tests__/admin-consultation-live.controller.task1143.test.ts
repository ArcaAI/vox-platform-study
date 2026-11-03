/** TASK-1143 AC-1 to AC-5, OD-4 — the live monitor's routes and their pre-stream gate. */
import 'reflect-metadata';
import { BadRequestException, ForbiddenException, type ExecutionContext } from '@nestjs/common';
import { GUARDS_METADATA, MODULE_METADATA, PATH_METADATA, SSE_METADATA } from '@nestjs/common/constants';
import { CONSULTATION_LIVE_TICKET_NAMESPACE, REQUIRED_PERMISSIONS_KEY } from '@arcaai/applications';
import { describe, expect, it, vi } from 'vitest';
import { STREAM_SCOPE_METADATA } from '../../auth/decorators/stream-scope.decorator';
import { AdminConsultationController } from '../admin-consultation.controller';
import { AdminConsultationLiveController, ConsultationLiveStreamGuard, parseLiveSince } from '../admin-consultation-live.controller';
import { ConsultationModule } from '../consultation.module';

const stream = AdminConsultationLiveController.prototype.streamEvents;
const list = AdminConsultationLiveController.prototype.listActive;

describe('routes', () => {
  it('lives on the admin plane, closed to API keys, open to the admin service-account scope', () => {
    expect(Reflect.getMetadata(PATH_METADATA, AdminConsultationLiveController)).toBe('admin/consultations');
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

describe('handlers', () => {
  it('lists through the service', async () => {
    const live = { listActive: vi.fn(async () => ({ sessions: [] })), subscribe: vi.fn() };
    await expect(new AdminConsultationLiveController(live as never).listActive()).resolves.toEqual({ sessions: [] });
  });

  it('opens the stream from `since`', () => {
    const live = { listActive: vi.fn(), subscribe: vi.fn(() => 'stream') };
    expect(new AdminConsultationLiveController(live as never).streamEvents('12')).toBe('stream');
    expect(live.subscribe).toHaveBeenCalledWith(12);
  });

  it('opens the stream live when `since` is absent', () => {
    const live = { listActive: vi.fn(), subscribe: vi.fn(() => 'stream') };
    new AdminConsultationLiveController(live as never).streamEvents(undefined);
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
  function build(options: { cls?: Record<string, unknown>; headers?: Record<string, string>; query?: Record<string, unknown>; access?: ReturnType<typeof vi.fn> } = {}) {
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

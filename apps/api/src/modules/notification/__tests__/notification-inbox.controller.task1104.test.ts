/**
 * TASK-1104 L3 — `NotificationInboxController` (`notifications`, the clinician inbox).
 *
 * The controller's ONE security job is to say which credential is calling (CLS cannot tell an API
 * key from a human) and to hand the service the `clinicianUserId` exactly as the caller sent it —
 * never a value of its own. Owner resolution (400 CLINICIAN_*, 404 non-member) is the service's
 * and is tested there. The route table, the decorators and the route precedence are pinned here,
 * and every boot audit that can refuse startup is run against the real metadata.
 */
import 'reflect-metadata';
import { ForbiddenException } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { ModulesContainer } from '@nestjs/core/injector/modules-container';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  API_KEY_FORBIDDEN,
  API_KEY_REQUIRED_SCOPES,
  REQUIRED_PERMISSIONS_KEY,
  SERVICE_ACCOUNT_REQUIRED_SCOPES,
} from '@arcaai/applications';
import { auditEveryApiKeyReachableRouteDeclaresScopes } from '../../../bootstrap/api-key-surface-audit';
import { auditBusinessPlaneApiKeyExemptions } from '../../../bootstrap/business-plane-apikey-exemptions-audit';
import { auditServiceAccountReachableRoutesAreDeclared } from '../../../bootstrap/service-account-surface-audit';
import { STREAM_SCOPE_METADATA } from '../../auth/decorators/stream-scope.decorator';
import { NotificationInboxController } from '../notification-inbox.controller';

const service = {
  list: vi.fn(),
  unreadCount: vi.fn(),
  markRead: vi.fn(),
  markAllRead: vi.fn(),
  streamForUser: vi.fn(),
  streamForTenant: vi.fn(),
};
const make = () => new NotificationInboxController(service as never);
const request = (over: Record<string, unknown> = {}) => ({ headers: {}, params: {}, ...over }) as never;

const JWT = request({ user: { id: 'doctor-1', tenantId: 't-1' } });
const KEY = request({ apiKey: { id: 'key-1', tenantId: 't-1', userId: 'doctor-1' }, user: { id: 'doctor-1' } });
const UNBOUND_KEY = request({ apiKey: { id: 'key-2', tenantId: 't-1', userId: null }, user: { id: 'x' } });
const SA = request({ serviceAccount: { id: 'sa-1', tenantId: 't-1' } });

beforeEach(() => {
  vi.clearAllMocks();
  service.list.mockResolvedValue({ data: [], nextCursor: null, hasMore: false });
  service.unreadCount.mockResolvedValue({ unread: 0 });
  service.markRead.mockResolvedValue({ id: 'n-1' });
  service.markAllRead.mockResolvedValue({ updated: 0 });
  service.streamForUser.mockReturnValue('user-stream');
  service.streamForTenant.mockReturnValue('tenant-stream');
});

describe('which credential is calling', () => {
  it('a JWT is identified by the USER id and names nobody unless the query does', async () => {
    await make().list({}, JWT);
    expect(service.list).toHaveBeenCalledWith({ caller: { credentialClass: 'jwt', principalId: 'doctor-1' }, clinicianUserId: undefined }, {});
  });

  it('an API key is identified by the KEY and carries its bound human', async () => {
    await make().unreadCount(undefined, KEY);
    expect(service.unreadCount).toHaveBeenCalledWith({
      caller: { credentialClass: 'api-key', principalId: 'key-1', boundUserId: 'doctor-1' },
      clinicianUserId: undefined,
    });
  });

  it('an unbound API key carries boundUserId null (a value, not a missing field)', async () => {
    await make().unreadCount(undefined, UNBOUND_KEY);
    expect(service.unreadCount.mock.calls[0][0].caller).toEqual({ credentialClass: 'api-key', principalId: 'key-2', boundUserId: null });
  });

  it('a service account is identified by its id and passes the clinician it names, untouched', async () => {
    await make().list({ clinicianUserId: 'doctor-9', read: false }, SA);
    expect(service.list).toHaveBeenCalledWith(
      { caller: { credentialClass: 'service-account', principalId: 'sa-1' }, clinicianUserId: 'doctor-9' },
      { clinicianUserId: 'doctor-9', read: false },
    );
  });

  it('never invents an owner for a JWT: a body/query clinician is forwarded as sent for the service to refuse', async () => {
    await make().markRead('n-1', { read: true, clinicianUserId: 'someone-else' }, JWT);
    expect(service.markRead).toHaveBeenCalledWith(
      { caller: { credentialClass: 'jwt', principalId: 'doctor-1' }, clinicianUserId: 'someone-else' },
      'n-1',
      true,
    );
  });
});

describe('delegation', () => {
  it('PATCH :id passes the read flag', async () => {
    await make().markRead('n-1', { read: false }, SA);
    expect(service.markRead).toHaveBeenCalledWith(expect.objectContaining({ clinicianUserId: undefined }), 'n-1', false);
  });

  it('POST read-all passes the filter body and the named clinician', async () => {
    const body = { category: 'NOTE_READY' as never, clinicianUserId: 'doctor-9' };
    await make().readAll(body, SA);
    expect(service.markAllRead).toHaveBeenCalledWith(
      { caller: { credentialClass: 'service-account', principalId: 'sa-1' }, clinicianUserId: 'doctor-9' },
      body,
    );
  });

  it('GET stream/:userId asks the service for the user stream with the credential class (a ticket restores a JWT)', () => {
    expect(make().streamUser('me', JWT)).toBe('user-stream');
    expect(service.streamForUser).toHaveBeenCalledWith({ credentialClass: 'jwt', principalId: 'doctor-1' }, 'me');
  });

  it('GET stream is tenant-wide for a service account', () => {
    expect(make().streamTenant(SA)).toBe('tenant-stream');
    expect(service.streamForTenant).toHaveBeenCalledWith({ credentialClass: 'service-account', principalId: 'sa-1' });
  });

  it.each([
    ['a JWT', JWT],
    ['an API key', KEY],
  ])('GET stream is 403 for %s, before any subscription is opened', (_label, req) => {
    expect(() => make().streamTenant(req)).toThrow(ForbiddenException);
    expect(service.streamForTenant).not.toHaveBeenCalled();
  });
});

describe('route table', () => {
  const proto = NotificationInboxController.prototype as unknown as Record<string, () => void>;
  const reflector = new Reflector();
  const routes = Object.getOwnPropertyNames(proto)
    .filter((name) => name !== 'constructor' && Reflect.getMetadata(METHOD_METADATA, proto[name]) !== undefined)
    .map((name) => ({
      name,
      method: Reflect.getMetadata(METHOD_METADATA, proto[name]) as number, // RequestMethod enum
      path: Reflect.getMetadata(PATH_METADATA, proto[name]) as string,
    }));

  it('mounts at notifications', () => {
    expect(Reflect.getMetadata(PATH_METADATA, NotificationInboxController)).toBe('notifications');
  });

  it('declares exactly the six inbox routes', () => {
    expect(routes.map((r) => `${r.method} ${r.path}`).sort()).toEqual(
      ['0 /', '0 unread-count', '0 stream', '0 stream/:userId', '1 read-all', '4 :id'].sort(),
    );
  });

  it('declares the static paths before :id (route precedence)', () => {
    const order = routes.map((r) => r.path);
    // GET has no `:id` here, but PATCH :id must never swallow a POST/GET static sibling: pin the
    // order anyway so adding `GET :id` later cannot capture unread-count / stream.
    expect(order.indexOf(':id')).toBe(order.length - 1);
  });

  it.each([
    ['list', 'read', 'notification:inbox:read', 'svc:notification:inbox:read'],
    ['unreadCount', 'read', 'notification:inbox:read', 'svc:notification:inbox:read'],
    ['markRead', 'update', 'notification:inbox:write', 'svc:notification:inbox:write'],
    ['readAll', 'update', 'notification:inbox:write', 'svc:notification:inbox:write'],
    ['streamUser', 'read', 'notification:inbox:read', 'svc:notification:inbox:read'],
  ])('%s carries %s:Notification and both machine scopes', (handler, action, keyScope, svcScope) => {
    const targets = [proto[handler], NotificationInboxController] as [() => void, typeof NotificationInboxController];
    expect(reflector.getAllAndOverride(REQUIRED_PERMISSIONS_KEY, targets)).toEqual([{ action, subject: 'Notification' }]);
    expect(reflector.getAllAndOverride(API_KEY_REQUIRED_SCOPES, targets)).toEqual([keyScope]);
    expect(reflector.getAllAndOverride(SERVICE_ACCOUNT_REQUIRED_SCOPES, targets)).toEqual([svcScope]);
    expect(reflector.getAllAndOverride(API_KEY_FORBIDDEN, targets)).toBeFalsy();
  });

  it('the per-user stream accepts a single-use user_notifications ticket', () => {
    expect(Reflect.getMetadata(STREAM_SCOPE_METADATA, proto.streamUser)).toEqual({ namespace: 'user_notifications', param: 'userId' });
  });

  it('the tenant stream takes no ticket and is refused imperatively to non-service-accounts', () => {
    const targets = [proto.streamTenant, NotificationInboxController] as [() => void, typeof NotificationInboxController];
    expect(reflector.getAllAndOverride(SERVICE_ACCOUNT_REQUIRED_SCOPES, targets)).toEqual(['svc:notification:inbox:read']);
    expect(Reflect.getMetadata(STREAM_SCOPE_METADATA, proto.streamTenant)).toBeUndefined();
  });
});

describe('boot audits that can refuse startup', () => {
  function fakeApp() {
    const wrappers = [{ metatype: NotificationInboxController, instance: Object.create(NotificationInboxController.prototype) }];
    const modulesContainer = new Map([['synthetic', { controllers: new Map(wrappers.map((w, i) => [String(i), w])) }]]);
    const reflector = new Reflector();
    return {
      get(token: unknown) {
        if (token === ModulesContainer) return modulesContainer;
        if (token === Reflector) return reflector;
        throw new Error('unexpected token');
      },
    } as never;
  }

  it('passes the API-key, exemption and service-account surface audits', () => {
    const app = fakeApp();
    expect(() => auditEveryApiKeyReachableRouteDeclaresScopes(app)).not.toThrow();
    expect(() => auditBusinessPlaneApiKeyExemptions(app)).not.toThrow();
    expect(() => auditServiceAccountReachableRoutesAreDeclared(app)).not.toThrow();
  });
});

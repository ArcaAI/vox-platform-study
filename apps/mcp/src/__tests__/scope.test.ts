import { describe, expect, it } from 'vitest';

import { hasApiKeyScope, hasServiceAccountScope } from '../catalog/scope-match.js';
import { actionVisible } from '../catalog/filter.js';
import type { Actor, HopeAction } from '../catalog/types.js';

describe('service-account scope matching', () => {
  it('grants a child of svc:admin:* and withholds other families', () => {
    expect(hasServiceAccountScope(['svc:admin:*'], 'svc:admin:department:manage')).toBe(true);
    expect(hasServiceAccountScope(['svc:admin:*'], 'svc:webhook:event:write')).toBe(false);
    expect(hasServiceAccountScope(['svc:admin:*'], 'svc:agent:invocation:write')).toBe(false);
  });

  it('does not treat a bare star as a universal grant', () => {
    expect(hasServiceAccountScope(['*'], 'svc:admin:department:manage')).toBe(false);
  });

  it('does not let a prefix collide with a longer name', () => {
    expect(hasServiceAccountScope(['svc:admin:department'], 'svc:admin:departmentagent:manage')).toBe(false);
    expect(hasServiceAccountScope(['svc:admin:department'], 'svc:admin:department:manage')).toBe(true);
  });
});

describe('api-key scope matching', () => {
  it('lets a bare star grant any scope', () => {
    expect(hasApiKeyScope(['*'], 'consultation:session:write')).toBe(true);
  });

  it('grants a category wildcard without crossing into a longer name', () => {
    expect(hasApiKeyScope(['consultation:*'], 'consultation:report:write')).toBe(true);
    expect(hasApiKeyScope(['consultation:*'], 'consultationother:read')).toBe(false);
  });

  it('denies a key with no scopes', () => {
    expect(hasApiKeyScope([], 'stt:transcription:write')).toBe(false);
  });
});

function action(overrides: Partial<HopeAction>): HopeAction {
  return {
    id: 'get_admin_departments',
    method: 'GET',
    path: '/api/v1/admin/departments',
    controller: 'DepartmentController',
    handler: 'list',
    area: 'department',
    tier: 'tenant',
    credential: 'service-account',
    svcScopes: ['svc:admin:department:manage'],
    apiKeyScopes: [],
    requiresIfMatch: false,
    permissions: ['manage:Department'],
    permissionMode: 'AND',
    ...overrides,
  };
}

function actor(overrides: Partial<Actor>): Actor {
  return {
    tier: 'platform-admin',
    credential: 'service-account',
    scopes: ['svc:admin:department:manage'],
    tenantId: '00000000-0000-0000-0000-000000000000',
    ...overrides,
  };
}

describe('action visibility', () => {
  it('hides platform-only actions from a tenant admin', () => {
    const platform = action({ id: 'post_admin_queues', tier: 'platform', svcScopes: ['svc:admin:queue:manage'] });
    expect(actionVisible(platform, actor({ tier: 'tenant-admin', scopes: ['svc:admin:queue:manage'] }))).toBe(false);
    expect(actionVisible(platform, actor({ scopes: ['svc:admin:queue:manage'] }))).toBe(true);
  });

  it('hides admin routes from an API key and business routes the key does not hold', () => {
    const admin = action({});
    const business = action({
      id: 'post_consultations_open',
      credential: 'api-key',
      svcScopes: [],
      apiKeyScopes: ['consultation:session:write'],
      path: '/api/v1/consultations/open',
    });
    const key = actor({ credential: 'api-key', tier: 'tenant-admin', scopes: ['consultation:session:write'] });
    expect(actionVisible(admin, key)).toBe(false);
    expect(actionVisible(business, key)).toBe(true);
    expect(actionVisible(business, actor({ credential: 'api-key', scopes: ['stt:transcription:write'] }))).toBe(false);
  });

  it('lets a service account call a route that accepts both credentials when it holds the svc scope', () => {
    const shared = action({
      credential: 'both',
      svcScopes: ['svc:consultation:session:write'],
      apiKeyScopes: ['consultation:session:write'],
    });
    expect(actionVisible(shared, actor({ scopes: ['svc:consultation:session:write'] }))).toBe(true);
    expect(actionVisible(shared, actor({ scopes: ['svc:admin:*'] }))).toBe(false);
  });
});

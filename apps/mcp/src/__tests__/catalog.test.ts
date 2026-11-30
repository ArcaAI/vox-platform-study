import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { HOPE_ACTIONS } from '../catalog/actions.js';
import { actionTier, buildCatalog } from '../catalog/classify.js';
import { serializeActionsModule } from '../catalog/generate.js';
import type { ManifestRoute } from '../catalog/types.js';

const manifestPath = join(dirname(fileURLToPath(import.meta.url)), '../../../../apps/api/route-manifest.json');

describe('action tier', () => {
  it('treats manage:all as platform-only', () => {
    expect(actionTier({ controller: 'Queue', handler: 'pause', method: 'POST', path: '/api/v1/admin/queues', requiredPermissions: [['manage', 'all']] })).toBe(
      'platform',
    );
  });

  it('keeps an OR route that also names a tenant subject on the tenant tier', () => {
    expect(
      actionTier({
        controller: 'Monitoring',
        handler: 'get',
        method: 'GET',
        path: '/api/v1/admin/monitoring',
        permissionMode: 'OR',
        requiredPermissions: [
          ['manage', 'all'],
          ['read', 'TenantTelemetry'],
        ],
      }),
    ).toBe('tenant');
  });

  it('treats an AND route that includes manage:all as platform-only', () => {
    expect(
      actionTier({
        controller: 'Settings',
        handler: 'reveal',
        method: 'POST',
        path: '/api/v1/admin/settings',
        permissionMode: 'AND',
        requiredPermissions: [
          ['manage', 'all'],
          ['read', 'GlobalSetting'],
        ],
      }),
    ).toBe('platform');
  });
});

describe('catalog', () => {
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { routes: ManifestRoute[] };
  const built = buildCatalog(manifest.routes);

  it('matches the generated module', () => {
    expect(serializeActionsModule(built)).toBe(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../catalog/actions.ts'), 'utf8'));
    expect(built).toEqual(HOPE_ACTIONS);
  });

  it('contains both actor tiers and both credential classes', () => {
    expect(built.some((action) => action.tier === 'platform')).toBe(true);
    expect(built.some((action) => action.tier === 'tenant')).toBe(true);
    expect(built.some((action) => action.credential === 'service-account' || action.credential === 'both')).toBe(true);
    expect(built.some((action) => action.credential === 'api-key' || action.credential === 'both')).toBe(true);
    expect(built.some((action) => action.path.includes('/stream'))).toBe(false);
  });
});

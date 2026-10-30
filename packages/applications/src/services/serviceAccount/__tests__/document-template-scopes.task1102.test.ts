/**
 * TASK-1102 (L-AUTHZ) — the scopes of the template self-service and discovery routes.
 *
 * API key: `document-template:preference:{read,write}` (plus the existing
 * `tenant:document-template:read`). Service account: the `svc:` twins of all three, derived from
 * the API-key definitions like every other non-admin family.
 */
import { describe, expect, it } from 'vitest';
import { API_KEY_SCOPE_REGISTRY } from '../../apiKey/apikey-scopes.registry';
import {
  CONSULTATION_REALTIME_SCOPE_SOURCES,
  SERVICE_ACCOUNT_SCOPE_REGISTRY,
  hasServiceAccountScope,
  resolveServiceAccountImpliedPermissions,
} from '../service-account-scopes.registry';

describe('TASK-1102 document-template scopes', () => {
  it('registers the API-key preference scopes READ-shaped (ownership is the service`s gate)', () => {
    for (const scope of ['document-template:preference:read', 'document-template:preference:write']) {
      expect(API_KEY_SCOPE_REGISTRY[scope], scope).toBeDefined();
      expect(API_KEY_SCOPE_REGISTRY[scope].implies).toEqual([{ action: 'read', subject: 'DocumentTemplate' }]);
    }
  });

  it.each(['svc:tenant:document-template:read', 'svc:document-template:preference:read', 'svc:document-template:preference:write'])(
    '%s is a registered service-account scope with the API-key twin`s abilities',
    (svc) => {
      expect(SERVICE_ACCOUNT_SCOPE_REGISTRY[svc]).toBeDefined();
      expect(SERVICE_ACCOUNT_SCOPE_REGISTRY[svc].implies).toEqual(API_KEY_SCOPE_REGISTRY[svc.slice('svc:'.length)].implies);
      expect(resolveServiceAccountImpliedPermissions(svc).length).toBeGreaterThan(0);
      // Not reachable through the admin wildcard — granted explicitly or not at all.
      expect(hasServiceAccountScope(['svc:admin:*'], svc)).toBe(false);
    },
  );

  it('belongs to the realtime consultation family (what vox-node needs around a consultation)', () => {
    expect(CONSULTATION_REALTIME_SCOPE_SOURCES).toEqual(
      expect.arrayContaining(['tenant:document-template:read', 'document-template:preference:read', 'document-template:preference:write']),
    );
  });
});

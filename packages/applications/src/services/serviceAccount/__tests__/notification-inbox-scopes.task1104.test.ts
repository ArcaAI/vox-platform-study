/**
 * TASK-1104 — the clinician notification INBOX scopes.
 *
 * API key: `notification:inbox:read` (list, unread count, streams) and `notification:inbox:write`
 * (mark read, read all) — the key acts only for its bound user. Machine twins
 * `svc:notification:inbox:read|write`, derived in the realtime consultation family (the plane an SDK host
 * such as ALaaS drives through `@arcaai/vox-node`, as TASK-1102's template-preference pair is) so the two
 * can never disagree about the ability they imply (the seed `94-service-account.ts` already grants them).
 */
import { describe, expect, it } from 'vitest';

import { API_KEY_SCOPE_REGISTRY, isValidScope, resolveImpliedPermissions } from '../../apiKey/apikey-scopes.registry';
import {
  CONSULTATION_REALTIME_SCOPE_SOURCES,
  CONSULTATION_REALTIME_SVC_SCOPES,
  SERVICE_ACCOUNT_SCOPE_REGISTRY,
  isValidServiceAccountScope,
  resolveServiceAccountImpliedPermissions,
  serviceAccountPolicyRules,
} from '../service-account-scopes.registry';

describe('notification inbox scopes (TASK-1104)', () => {
  it('registers the two grantable API-key scopes with the abilities the inbox routes demand', () => {
    expect(isValidScope('notification:inbox:read')).toBe(true);
    expect(isValidScope('notification:inbox:write')).toBe(true);
    expect(API_KEY_SCOPE_REGISTRY['notification:inbox:read'].reserved).toBeFalsy();
    expect(resolveImpliedPermissions('notification:inbox:read')).toEqual([{ action: 'read', subject: 'Notification' }]);
    expect(resolveImpliedPermissions('notification:inbox:write')).toEqual([{ action: 'update', subject: 'Notification' }]);
  });

  it('derives svc:notification:inbox:read|write from them in the realtime consultation family (the SDK-host plane)', () => {
    expect(CONSULTATION_REALTIME_SCOPE_SOURCES).toEqual(expect.arrayContaining(['notification:inbox:read', 'notification:inbox:write']));
    const inbox = ['svc:notification:inbox:read', 'svc:notification:inbox:write'];
    expect(CONSULTATION_REALTIME_SVC_SCOPES).toEqual(expect.arrayContaining(inbox));
    for (const svc of inbox) {
      expect(isValidServiceAccountScope(svc)).toBe(true);
      expect(SERVICE_ACCOUNT_SCOPE_REGISTRY[svc].implies).toEqual(API_KEY_SCOPE_REGISTRY[svc.slice('svc:'.length)].implies);
      expect(resolveServiceAccountImpliedPermissions(svc).length).toBeGreaterThan(0);
      expect(serviceAccountPolicyRules([svc]).length).toBeGreaterThan(0);
    }
  });
});

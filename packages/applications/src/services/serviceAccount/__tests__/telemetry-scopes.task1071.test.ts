/**
 * TASK-1071 — the telemetry ingest scopes (`POST /telemetry/v1/{traces,logs}`).
 *
 * One API-key scope, `telemetry:write`, and its machine twin `svc:telemetry:write`, derived like
 * every other non-admin family so the two can never disagree about the ability they imply.
 */
import { describe, expect, it } from 'vitest';

import { API_KEY_SCOPE_REGISTRY, isValidScope, resolveImpliedPermissions } from '../../apiKey/apikey-scopes.registry';
import {
  SERVICE_ACCOUNT_SCOPE_REGISTRY,
  TELEMETRY_SCOPE_SOURCES,
  TELEMETRY_SVC_SCOPES,
  isValidServiceAccountScope,
  resolveServiceAccountImpliedPermissions,
} from '../service-account-scopes.registry';

describe('telemetry ingest scopes', () => {
  it('registers telemetry:write as a grantable (non-reserved) API-key scope with an implied ability', () => {
    expect(isValidScope('telemetry:write')).toBe(true);
    const def = API_KEY_SCOPE_REGISTRY['telemetry:write'];
    expect(def.reserved).toBeFalsy();
    expect(resolveImpliedPermissions('telemetry:write').length).toBeGreaterThan(0);
  });

  it('derives svc:telemetry:write from it as its own family', () => {
    expect([...TELEMETRY_SCOPE_SOURCES]).toEqual(['telemetry:write']);
    expect(TELEMETRY_SVC_SCOPES).toEqual(['svc:telemetry:write']);
    expect(isValidServiceAccountScope('svc:telemetry:write')).toBe(true);
    expect(SERVICE_ACCOUNT_SCOPE_REGISTRY['svc:telemetry:write'].implies).toEqual(API_KEY_SCOPE_REGISTRY['telemetry:write'].implies);
    expect(resolveServiceAccountImpliedPermissions('svc:telemetry:write').length).toBeGreaterThan(0);
  });
});

/** TASK-1080 F-12 — the palette greys out node types the tenant's plan does not include. */
import { describe, expect, it } from 'vitest';
import { entitledFeatureKeysOf } from '../entitlements';

describe('entitledFeatureKeysOf', () => {
  it('is the set of enabled features while enforcement is on', () => {
    expect(entitledFeatureKeysOf({ gated: true, enforcementEnabled: true, features: { 'workflow.webhook': true, 'workflow.fhir': false } })).toEqual(
      new Set(['workflow.webhook']),
    );
  });

  it('gates nothing when enforcement is off, the tenant is not gated, or nothing was read', () => {
    expect(entitledFeatureKeysOf({ gated: true, enforcementEnabled: false, features: {} })).toBeUndefined();
    expect(entitledFeatureKeysOf({ gated: false, enforcementEnabled: true, features: {} })).toBeUndefined();
    expect(entitledFeatureKeysOf(undefined)).toBeUndefined();
  });
});

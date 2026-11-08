/**
 * TASK-1166 OD-13 — a SUSPENDED tenant default cloud row blocks its provider like a veto on the
 * request-fold path too. The fold reports it in `platformDefault.suspended`.
 */
import { describe, expect, it } from 'vitest';
import { ProviderCredentialVetoedException } from '@arcaai/exceptions';
import { assertProviderAvailable } from '../assert-provider-available';

describe('TASK-1166 assertProviderAvailable — suspended default', () => {
  it('a suspended provider with no override is refused like a veto, ahead of the entitlement 403', () => {
    expect(() =>
      assertProviderAvailable({ overrides: {}, platformDefault: { entitlementSuppressed: true, vetoed: [], suspended: ['azure'] } }, 'llm', 'azure'),
    ).toThrow(ProviderCredentialVetoedException);
  });

  it('the message names the suspension, not a disabled row', () => {
    try {
      assertProviderAvailable({ overrides: {}, platformDefault: { entitlementSuppressed: false, vetoed: [], suspended: ['azure'] } }, 'llm', 'azure');
      expect.unreachable();
    } catch (error) {
      expect((error as Error).message).toMatch(/suspended/i);
    }
  });

  it('another provider is unaffected', () => {
    expect(() =>
      assertProviderAvailable({ overrides: {}, platformDefault: { entitlementSuppressed: false, vetoed: [], suspended: ['azure'] } }, 'llm', 'openai'),
    ).not.toThrow();
  });
});

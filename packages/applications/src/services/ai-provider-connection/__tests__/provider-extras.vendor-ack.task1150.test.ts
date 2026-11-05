import { describe, it, expect } from 'vitest';
import { sanitizeProviderExtras, validateProviderExtras } from '../provider-extras';

describe('acknowledgedCloudVendorHost', () => {
  it('is a valid extra that never reaches a provider', () => {
    const extras = { authMode: 'bearer', acknowledgedCloudVendorHost: 'openrouter.ai' };
    expect(validateProviderExtras(extras)).toEqual([]);
    expect(sanitizeProviderExtras(extras)).toEqual({ authMode: 'bearer' });
  });
});

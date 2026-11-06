import { describe, expect, it } from 'vitest';
import { HOPE_SETTINGS_REGISTRY } from '../registry';

// BUG-063 (OD-5, OD-12): every `dna-style.*` key is a governed, tenant-overridable descriptor.
describe('dna-style.* descriptors (BUG-063)', () => {
  const expected: Record<string, unknown> = {
    'dna-style.abbreviation-terms': [],
    'dna-style.abbreviation-medium-at': 2,
    'dna-style.abbreviation-high-at': 8,
    'dna-style.abbreviation-min-words': 50,
    'dna-style.lab-terms': [],
    'dna-style.lab-slash-min-count': 2,
  };

  it.each(Object.entries(expected))('%s is registered, tenant-overridable, with its default', (key, def) => {
    const d = HOPE_SETTINGS_REGISTRY.get(key);
    expect(d).toBeDefined();
    expect(d!.maxScope).toBe('tenant');
    expect(d!.tier).toBe('global-kv');
    expect(d!.globalOnly).toBeFalsy();
    expect(d!.failMode).toBe('open-to-default');
    expect(d!.default).toEqual(def);
  });

  it('refuses a term holding a space, an empty term, and thresholds below their floor', () => {
    const terms = HOPE_SETTINGS_REGISTRY.get('dna-style.lab-terms')!;
    expect(terms.validate?.(['Total Bilirubin'])).toBeTruthy();
    expect(terms.validate?.([''])).toBeTruthy();
    expect(terms.validate?.(['Hb', 'c/o'])).toBeFalsy();
    expect(HOPE_SETTINGS_REGISTRY.get('dna-style.abbreviation-high-at')!.validate?.(0)).toBeTruthy();
    expect(HOPE_SETTINGS_REGISTRY.get('dna-style.abbreviation-high-at')!.validate?.(0.5)).toBeFalsy();
    expect(HOPE_SETTINGS_REGISTRY.get('dna-style.abbreviation-min-words')!.validate?.(1.5)).toBeTruthy();
  });
});

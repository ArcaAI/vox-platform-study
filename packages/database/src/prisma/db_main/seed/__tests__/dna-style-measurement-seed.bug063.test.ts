/**
 * BUG-063 — the SYSTEM `dna-style.*` rows. Without them both lists are empty and measurement is off,
 * so the seed is what turns the fix on. `name` must equal the descriptor label verbatim, or the
 * first operator PUT creates a second platform row.
 */
import { describe, expect, it } from 'vitest';
import { SYSTEM_TENANT_ID } from '../00-constants';
import { DNA_STYLE_SETTINGS } from '../08-dna-writing-style';

const row = (key: string) => DNA_STYLE_SETTINGS.find((setting) => setting.key === key)!;

describe('DNA_STYLE_SETTINGS (BUG-063)', () => {
  it.each([
    ['dna-style.abbreviation-terms', 'DNA abbreviation word list', 'Array'],
    ['dna-style.abbreviation-medium-at', 'DNA abbreviation medium threshold (%)', 'Float'],
    ['dna-style.abbreviation-high-at', 'DNA abbreviation high threshold (%)', 'Float'],
    ['dna-style.abbreviation-min-words', 'DNA abbreviation minimum words', 'Integer'],
    ['dna-style.lab-terms', 'DNA lab word list', 'Array'],
    ['dna-style.lab-slash-min-count', 'DNA inline slash minimum count', 'Integer'],
  ])('%s is a SYSTEM row named after its descriptor label', (key, name, dataType) => {
    expect(row(key)).toMatchObject({ tenantId: SYSTEM_TENANT_ID, name, dataType });
  });

  it.each(['dna-style.abbreviation-terms', 'dna-style.lab-terms'])('%s holds unique one-word terms', (key) => {
    const terms = JSON.parse(row(key).value) as string[];
    expect(terms.length).toBeGreaterThan(10);
    expect(new Set(terms).size).toBe(terms.length);
    // The measurement's token shape: a term ending in punctuation, such as `w/`, could never match.
    expect(terms.filter((term) => !/^[\p{L}\p{N}]+(?:[/'.-][\p{L}\p{N}]+)*$/u.test(term))).toEqual([]);
  });

  it('keeps common English words out of the abbreviation list', () => {
    const terms = JSON.parse(row('dna-style.abbreviation-terms').value) as string[];
    expect(terms.filter((term) => ['as', 'is', 'in', 'on', 'to', 'at', 'he', 'be'].includes(term))).toEqual([]);
  });
});

/**
 * BUG-063 — a deploy never re-seeds, so the `dna-style.*` rows reach a seeded database only through
 * this migration. Pins that it writes the seed's exact rows and never touches a saved value.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DNA_STYLE_SETTINGS } from '../08-dna-writing-style';

const MIGRATION = '20261106170000_bug_063_dna_style_settings';
const sql = () => readFileSync(join(__dirname, '..', '..', 'migrations', MIGRATION, 'migration.sql'), 'utf8');
const literal = (text: string) => `'${text.replaceAll("'", "''")}'`;

describe('dna-style settings migration (BUG-063)', () => {
  it.each(DNA_STYLE_SETTINGS.map((setting) => [setting.key, setting] as const))('writes the seeded row for %s', (_key, setting) => {
    const row = [setting.id, setting.tenantId, setting.namespace, setting.name, setting.key, setting.value, setting.defaultValue].map(literal);
    expect(sql()).toContain(`(${row.join(', ')}, ${literal(setting.dataType)}::core."ValueType", ${literal(setting.description)}`);
  });

  it('is create-only and skips a database with no SYSTEM tenant', () => {
    expect(sql()).toMatch(
      /WHERE EXISTS \(SELECT 1 FROM core\."Tenant" WHERE id = '00000000-0000-0000-0000-000000000000'\)\s+ON CONFLICT DO NOTHING;/,
    );
    expect(sql()).not.toMatch(/DO UPDATE|^\s*UPDATE\b|^\s*DELETE\b/im);
  });
});

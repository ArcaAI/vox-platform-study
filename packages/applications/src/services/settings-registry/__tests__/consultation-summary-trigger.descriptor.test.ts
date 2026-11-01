/**
 * TASK-1101 T1 (AC-1) — `consultation.summaryTrigger` is a governed registry key: tenant-scoped,
 * fail-open to the platform code default `'manual'` (owner OD-1), and its label is the seeded SYSTEM
 * row's `name` verbatim (otherwise the first operator PUT would create a SECOND platform row).
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { HOPE_SETTINGS_REGISTRY } from '../registry';
import { CONSULTATION_SUMMARY_TRIGGER_DEFAULT, CONSULTATION_SUMMARY_TRIGGER_KEY } from '../descriptors/consultation-summary-trigger.descriptors';

const SEED_FILE = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../../database/src/prisma/db_main/seed/11e-consultation-summary-trigger-setting.ts',
);

describe('TASK-1101 — consultation.summaryTrigger descriptor', () => {
  const descriptor = HOPE_SETTINGS_REGISTRY.get(CONSULTATION_SUMMARY_TRIGGER_KEY);

  it('is registered under the frozen key', () => {
    expect(CONSULTATION_SUMMARY_TRIGGER_KEY).toBe('consultation.summaryTrigger');
    expect(descriptor).toBeDefined();
  });

  it("defaults to 'manual' (OD-1) and fails open to that default", () => {
    expect(CONSULTATION_SUMMARY_TRIGGER_DEFAULT).toBe('manual');
    expect(descriptor?.default).toBe('manual');
    expect(descriptor?.failMode).toBe('open-to-default');
  });

  it('is a tenant-scoped global-kv string a GlobalSetting manager edits', () => {
    expect(descriptor).toMatchObject({ tier: 'global-kv', dataType: 'string', maxScope: 'tenant', editableBy: 'GlobalSetting' });
    expect(descriptor?.globalOnly).not.toBe(true);
  });

  it("accepts only 'manual' and 'auto_on_stop'", () => {
    expect(descriptor?.validate?.('manual')).toBeUndefined();
    expect(descriptor?.validate?.('auto_on_stop')).toBeUndefined();
    expect(descriptor?.validate?.('auto')).toEqual(expect.any(String));
    expect(descriptor?.validate?.('MANUAL')).toEqual(expect.any(String));
    expect(descriptor?.validate?.(true)).toEqual(expect.any(String));
  });

  it('carries the seeded SYSTEM row name as its label, and the seed value equals the default', () => {
    const seed = readFileSync(SEED_FILE, 'utf8');
    const name = /name: '([^']+)'/.exec(seed)?.[1];
    const key = /key: '([^']+)'/.exec(seed)?.[1];
    const value = /value: '([^']+)'/.exec(seed)?.[1];
    expect(key).toBe(CONSULTATION_SUMMARY_TRIGGER_KEY);
    expect(descriptor?.label).toBe('Note generation trigger');
    expect(descriptor?.label).toBe(name);
    expect(value).toBe(descriptor?.default);
  });
});

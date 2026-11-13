/**
 * TASK-1181 (§5.2) — `consultation.summary.outputLanguageGuard`, the switch and threshold of the
 * note output-language guard that `apps/text` runs on every note-writing `/generate` call that
 * carries `output_language`.
 *
 * Pinned, because each one drifts silently:
 *  1. The exact key — `apps/text` reads it by name off the pull route.
 *  2. The channel: `global-kv`, SYSTEM-only (`globalOnly`), served to `text` (`consumedBy`).
 *  3. `open-to-default` with default `{enabled: true, maxIndicChars: 0}` — an absent row keeps the
 *     guard ON at zero tolerance, never off.
 *  4. The value grammar: exactly `{enabled: boolean, maxIndicChars: integer ≥ 0}`.
 */
import { describe, expect, it } from 'vitest';
import { HOPE_SETTINGS_REGISTRY } from '../registry';
import { EffectiveSettingsService } from '../effective-settings.service';
import {
  CONSULTATION_OUTPUT_LANGUAGE_GUARD_DEFAULT,
  CONSULTATION_OUTPUT_LANGUAGE_GUARD_KEY,
} from '../descriptors/consultation-output-language.descriptors';

const KEY = 'consultation.summary.outputLanguageGuard';

describe('TASK-1181 — consultation.summary.outputLanguageGuard descriptor', () => {
  it('registers exactly this key', () => {
    expect(CONSULTATION_OUTPUT_LANGUAGE_GUARD_KEY).toBe(KEY);
    expect(HOPE_SETTINGS_REGISTRY.has(KEY)).toBe(true);
  });

  it('is a PLATFORM-only global-kv json value served to text', () => {
    const d = HOPE_SETTINGS_REGISTRY.getOrThrow(KEY);
    expect(d.tier).toBe('global-kv');
    expect(d.dataType).toBe('json');
    expect(d.maxScope).toBe('system');
    expect(d.globalOnly).toBe(true);
    expect(d.editableBy).toBe('GlobalSetting');
    expect(d.consumedBy).toEqual(['text']);
    expect(d.sensitivity).not.toBe('secret');
    expect(d.label).toBeTruthy();
    expect(d.description).toBeTruthy();
  });

  it('defaults OPEN to the guard on at zero tolerance', () => {
    const d = HOPE_SETTINGS_REGISTRY.getOrThrow(KEY);
    expect(d.failMode).toBe('open-to-default');
    expect(d.default).toEqual({ enabled: true, maxIndicChars: 0 });
    expect(CONSULTATION_OUTPUT_LANGUAGE_GUARD_DEFAULT).toEqual({ enabled: true, maxIndicChars: 0 });
  });

  it('accepts {enabled: boolean, maxIndicChars: integer >= 0}', () => {
    const validate = HOPE_SETTINGS_REGISTRY.getOrThrow(KEY).validate!;
    for (const ok of [
      { enabled: true, maxIndicChars: 0 },
      { enabled: false, maxIndicChars: 0 },
      { enabled: true, maxIndicChars: 12 },
    ]) {
      expect(validate(ok), JSON.stringify(ok)).toBeFalsy();
    }
  });

  it('refuses anything else', () => {
    const validate = HOPE_SETTINGS_REGISTRY.getOrThrow(KEY).validate!;
    for (const bad of [
      null,
      true,
      'on',
      [],
      {},
      { enabled: true },
      { maxIndicChars: 0 },
      { enabled: 'yes', maxIndicChars: 0 },
      { enabled: true, maxIndicChars: -1 },
      { enabled: true, maxIndicChars: 1.5 },
      { enabled: true, maxIndicChars: '0' },
      { enabled: true, maxIndicChars: 0, extra: 1 },
    ]) {
      expect(validate(bad), JSON.stringify(bad)).toBeTruthy();
    }
  });

  it('is governed by registration alone: absent resolves to the default', async () => {
    const resolved = await new EffectiveSettingsService().resolveEffective(KEY, { tenantId: '50000000-0000-0000-0000-000000000001' });
    expect(resolved).toMatchObject({ key: KEY, tier: 'global-kv', value: { enabled: true, maxIndicChars: 0 }, sourceScope: 'code-default' });
  });
});

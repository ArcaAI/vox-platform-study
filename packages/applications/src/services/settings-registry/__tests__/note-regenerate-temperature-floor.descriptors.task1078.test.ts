// TASK-1078 (owner-approved) — `notePlan.regenerate.temperatureFloor`: the lowest temperature a
// SUPERSEDING note run (regenerate / re-finalise) samples at, so a deterministic local model can
// write a different note. Platform-only `global-kv`, a number 0–2 (0 turns the variation off),
// default 0.15 (TASK-1079 R1, owner-approved; was 0.3), read by the harness (`services/note_plan/regen_sampling.py`, which mirrors the default).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HOPE_SETTINGS_REGISTRY } from '../registry';
import { NOTE_COMPOSITION_DEFAULTS, NOTE_REGENERATE_TEMPERATURE_FLOOR_KEY } from '../descriptors/consultation-note-composition.descriptors';

const KEY = 'notePlan.regenerate.temperatureFloor';
const REGEN_SAMPLING_PY = resolve(__dirname, '../../../../../../apps/harness/src/harness/services/note_plan/regen_sampling.py');

describe('TASK-1078 — the regenerate temperature floor descriptor', () => {
  it('is a platform-only global-kv number defaulting to 0.15, consumed by the harness', () => {
    expect(NOTE_REGENERATE_TEMPERATURE_FLOOR_KEY).toBe(KEY);
    const d = HOPE_SETTINGS_REGISTRY.getOrThrow(KEY);
    expect(d.tier).toBe('global-kv');
    expect(d.dataType).toBe('number');
    expect(d.default).toBe(0.15);
    expect(NOTE_COMPOSITION_DEFAULTS.regenerateTemperatureFloor).toBe(0.15);
    expect(d.maxScope).toBe('system');
    expect(d.globalOnly).toBe(true);
    expect(d.failMode).toBe('open-to-default');
    expect(d.consumedBy).toEqual(['harness']);
  });

  it('accepts a number from 0 to 2 and refuses anything else', () => {
    const validate = (value: unknown) => HOPE_SETTINGS_REGISTRY.getOrThrow(KEY).validate?.(value);
    for (const ok of [0, 0.3, 1, 2]) expect(validate(ok)).toBeUndefined();
    for (const bad of [-0.1, 2.1, Number.NaN, '0.3', true, null]) expect(validate(bad)).toMatch(/between 0 and 2/);
  });

  it('matches the key and default the harness mirrors', () => {
    const py = readFileSync(REGEN_SAMPLING_PY, 'utf8');
    expect(py).toContain(`REGENERATE_TEMPERATURE_FLOOR_KEY = "${KEY}"`);
    expect(py).toContain(`DEFAULT_REGENERATE_TEMPERATURE_FLOOR = ${NOTE_COMPOSITION_DEFAULTS.regenerateTemperatureFloor}`);
  });
});

// TASK-1079 N2-A — `notePlan.regenerate.topP`: the nucleus (top-p) ceiling a SUPERSEDING note run's
// plan calls sample with, beside the temperature floor. e2e r8: at the 0.3 floor the small local model
// varied the note's CONTENT (a greeting, LaTeX, a section written "Not discussed"); a top-p ceiling
// cuts the low-probability tail those come from while the floor still lets the wording differ.
// Platform-only `global-kv`, a number in (0, 1]; the default 1 is OFF (the agent's / platform's own
// top-p is sent unchanged), so registering the key changes no live behaviour. Read by the harness
// (`services/note_plan/regen_sampling.py`, which mirrors the key and the default).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HOPE_SETTINGS_REGISTRY } from '../registry';
import { NOTE_COMPOSITION_DEFAULTS, NOTE_REGENERATE_TOP_P_KEY } from '../descriptors/consultation-note-composition.descriptors';

const KEY = 'notePlan.regenerate.topP';
const REGEN_SAMPLING_PY = resolve(__dirname, '../../../../../../apps/harness/src/harness/services/note_plan/regen_sampling.py');

describe('TASK-1079 — the regenerate top-p ceiling descriptor', () => {
  it('is a platform-only global-kv number defaulting to 1 (off), consumed by the harness', () => {
    expect(NOTE_REGENERATE_TOP_P_KEY).toBe(KEY);
    const d = HOPE_SETTINGS_REGISTRY.getOrThrow(KEY);
    expect(d.tier).toBe('global-kv');
    expect(d.dataType).toBe('number');
    expect(d.default).toBe(1);
    expect(NOTE_COMPOSITION_DEFAULTS.regenerateTopP).toBe(1);
    expect(d.maxScope).toBe('system');
    expect(d.globalOnly).toBe(true);
    expect(d.failMode).toBe('open-to-default');
    expect(d.consumedBy).toEqual(['harness']);
  });

  it('accepts a number above 0 up to 1 and refuses anything else', () => {
    const validate = (value: unknown) => HOPE_SETTINGS_REGISTRY.getOrThrow(KEY).validate?.(value);
    for (const ok of [0.05, 0.8, 1]) expect(validate(ok)).toBeUndefined();
    for (const bad of [0, -0.1, 1.1, Number.NaN, '0.8', true, null]) expect(validate(bad)).toMatch(/above 0 and at most 1/);
  });

  it('matches the key and default the harness mirrors', () => {
    const py = readFileSync(REGEN_SAMPLING_PY, 'utf8');
    expect(py).toContain(`REGENERATE_TOP_P_KEY = "${KEY}"`);
    expect(py).toContain(`DEFAULT_REGENERATE_TOP_P = ${NOTE_COMPOSITION_DEFAULTS.regenerateTopP}`);
  });
});

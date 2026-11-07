/**
 * TASK-1164 C-2 — `vllm.pools.<pool>.evict: string[]` (optional, absent = []), mirroring
 * `apps/vllm/src/hope_vllm/core/control_plane.py` `PoolModel.evict`. The vllm side refuses the
 * WHOLE map when a slug is both pinned and evicted, so the gateway refuses it at write time too.
 * The default map (pinned to `vllm-default-pools.fixture.json` on both sides) carries no `evict`.
 */
import { describe, expect, it } from 'vitest';
import { VLLM_DEFAULTS, type VllmPoolConfig } from '../descriptors/vllm.descriptors';
import { HOPE_SETTINGS_REGISTRY } from '../registry';

const validate = (value: unknown) => HOPE_SETTINGS_REGISTRY.getOrThrow('vllm.pools').validate?.(value);
const base = { acceptedKinds: ['asr'], pins: [], vramBudgetGiB: 6, maxResidentEngines: 1 };

describe('vllm.pools evict (TASK-1164 C-2)', () => {
  it('accepts an evict list, and a pool without one', () => {
    const pool: VllmPoolConfig = { ...base, evict: ['whisper-small'] };
    expect(validate({ default: pool })).toBeUndefined();
    expect(validate({ default: base })).toBeUndefined();
  });

  it('refuses a non-array or a blank slug', () => {
    expect(validate({ default: { ...base, evict: 'x' } })).toMatch(/pool "default"\.evict must be an array of model slugs/);
    expect(validate({ default: { ...base, evict: [' '] } })).toMatch(/pool "default"\.evict must be an array of model slugs/);
  });

  it('refuses a slug both pinned and evicted, naming it', () => {
    expect(validate({ default: { ...base, pins: ['a', 'b'], evict: ['b'] } })).toMatch(/pool "default" cannot both pin and evict: b/);
  });

  it('the default map is unchanged (no evict key; the fixture is pinned on both sides)', () => {
    for (const pool of Object.values(VLLM_DEFAULTS['vllm.pools'])) expect('evict' in pool).toBe(false);
  });
});

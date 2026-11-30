/**
 * TASK-1184 W12 (F-E14-8, lab E-14 r3) — the gateway's budget for `DELETE /internal/streaming/sessions/:id`.
 *
 * It was the literal `timeout: 30000`. In E-14 r3 ten teardowns waited ~61 s on STT's tail flush; the
 * gateway gave up at 30 s, STT handed the usage summary to the abandoned request, and the job rows
 * stayed PROCESSING until the 60-min reaper.
 *
 * Pinned, because each fails silently when it drifts:
 *  1. The exact key — `StreamingSessionService.removeSession` reads it by name.
 *  2. Platform-only `global-kv`, open-to-default, NOT `consumedBy` (the gateway reads it about its own hop).
 *  3. Default 120 000 ms: above the ~61 s teardown E-14 measured.
 *  4. Bounds 5 000–600 000 ms, whole numbers, refused rather than clamped.
 */
import { describe, expect, it } from 'vitest';
import { HOPE_SETTINGS_REGISTRY } from '../registry';
import {
  STT_STREAMING_TEARDOWN_SETTINGS,
  STT_STREAMING_TEARDOWN_TIMEOUT_MS_DEFAULT,
  STT_STREAMING_TEARDOWN_TIMEOUT_MS_KEY,
} from '../descriptors/stt-streaming-teardown.descriptors';

const KEY = 'stt.streaming.teardownTimeoutMs';

describe('TASK-1184 W12 — stt.streaming.teardownTimeoutMs', () => {
  it('is registered under its exact key', () => {
    expect(STT_STREAMING_TEARDOWN_TIMEOUT_MS_KEY).toBe(KEY);
    expect(STT_STREAMING_TEARDOWN_SETTINGS.map((d) => d.key)).toEqual([KEY]);
    expect(HOPE_SETTINGS_REGISTRY.has(KEY)).toBe(true);
  });

  it('defaults to 120 000 ms, above the ~61 s teardown measured in E-14 r3', () => {
    expect(STT_STREAMING_TEARDOWN_TIMEOUT_MS_DEFAULT).toBe(120_000);
    expect(HOPE_SETTINGS_REGISTRY.getOrThrow(KEY).default).toBe(120_000);
  });

  it('is a platform-only global-kv number that fails open to the default and is not pulled by a service', () => {
    const d = HOPE_SETTINGS_REGISTRY.getOrThrow(KEY);
    expect(d).toMatchObject({ tier: 'global-kv', dataType: 'number', maxScope: 'system', globalOnly: true, failMode: 'open-to-default' });
    expect(d.consumedBy).toBeUndefined();
  });

  it('accepts whole milliseconds from 5 000 to 600 000 and refuses everything else', () => {
    const validate = HOPE_SETTINGS_REGISTRY.getOrThrow(KEY).validate!;
    for (const ok of [5_000, 120_000, 600_000]) expect(validate(ok), String(ok)).toBeUndefined();
    for (const bad of [4_999, 600_001, 0, -1, 120_000.5, Number.NaN, '120000', null]) {
      expect(validate(bad), String(bad)).toEqual(expect.any(String));
    }
  });
});

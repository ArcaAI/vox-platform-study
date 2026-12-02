/**
 * TASK-1184 W8 F6 (OD-W7-44) — the gateway's idle-read budget on the text SSE relay.
 *
 * Lab E-20 node2b: a text pod's NODE died, its socket went silent (no FIN/RST), and readers relayed
 * through it heard only the gateway's own heartbeats until TCP broke (69–71 s, up to the 300 s read
 * timeout). A live text pod always sends a byte at least every 15 s, so the relay now ends a stream
 * with `UPSTREAM_STREAM_ERROR` after this many ms with no upstream byte.
 *
 * Pinned, because each fails silently when it drifts:
 *  1. The exact key — the gateway reads it by name.
 *  2. Platform-only `global-kv`, open-to-default, and NOT `consumedBy` (the gateway reads it about
 *     its own hop; `apps/text` never pulls it).
 *  3. Default 45 000 ms = 3 × text's 15 s ping.
 *  4. Bounds 20 000–300 000 ms, whole numbers, refused rather than clamped.
 */
import { describe, expect, it } from 'vitest';
import { HOPE_SETTINGS_REGISTRY } from '../registry';
import {
  TEXT_GENERATION_SETTINGS,
  TEXT_STREAMING_GATEWAY_SETTINGS,
  TEXT_STREAMING_UPSTREAM_IDLE_TIMEOUT_MS_DEFAULT,
  TEXT_STREAMING_UPSTREAM_IDLE_TIMEOUT_MS_KEY,
} from '../descriptors/text-generation.descriptors';

const KEY = 'textStreaming.upstreamIdleTimeoutMs';

describe('TASK-1184 W8 F6 — textStreaming.upstreamIdleTimeoutMs', () => {
  it('is registered under its exact key, beside (not inside) the pulled generation profile', () => {
    expect(TEXT_STREAMING_UPSTREAM_IDLE_TIMEOUT_MS_KEY).toBe(KEY);
    expect(TEXT_STREAMING_GATEWAY_SETTINGS.map((d) => d.key)).toEqual([KEY]);
    expect(TEXT_GENERATION_SETTINGS.map((d) => d.key)).not.toContain(KEY);
    expect(HOPE_SETTINGS_REGISTRY.has(KEY)).toBe(true);
  });

  it('defaults to 45 000 ms — three of text`s 15 s pings', () => {
    expect(TEXT_STREAMING_UPSTREAM_IDLE_TIMEOUT_MS_DEFAULT).toBe(45_000);
    expect(HOPE_SETTINGS_REGISTRY.getOrThrow(KEY).default).toBe(45_000);
  });

  it('is a platform-only global-kv number that fails open to the default and is not pulled by text', () => {
    const d = HOPE_SETTINGS_REGISTRY.getOrThrow(KEY);
    expect(d).toMatchObject({
      tier: 'global-kv',
      dataType: 'number',
      maxScope: 'system',
      globalOnly: true,
      failMode: 'open-to-default',
    });
    expect(d.consumedBy).toBeUndefined();
  });

  it('accepts whole milliseconds from 20 000 to 300 000 and refuses everything else', () => {
    const validate = HOPE_SETTINGS_REGISTRY.getOrThrow(KEY).validate!;
    expect(validate).toBeTypeOf('function');
    for (const ok of [20_000, 45_000, 300_000]) expect(validate(ok), String(ok)).toBeUndefined();
    for (const bad of [19_999, 300_001, 0, -1, 45_000.5, Number.NaN, '45000', null]) {
      expect(validate(bad), String(bad)).toEqual(expect.any(String));
    }
  });
});

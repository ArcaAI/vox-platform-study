// TASK-1184 T-2 (2026-11-30) — the gateway's STT keepalive ping must stay inside the edge idle limit.
//
// Live check on dev: a WebSocket or SSE stream silent for ~125 s is cut at the Cloudflare /
// cloudflared edge (Cloudflare documents 100 s); one with a 15 s heartbeat lived 720 s. The gateway's
// ping is the only traffic on an idle STT socket, so an interval at or above ~100 s would close every
// idle socket at the edge and leave the resume path to hide it. The write path refuses such a value.

import { describe, expect, it } from 'vitest';
import { HOPE_SETTINGS_REGISTRY } from '../registry';
import { STT_GATEWAY_DEFAULTS, STT_WS_PING_INTERVAL_MS_KEY } from '../descriptors/stt-gateway.descriptors';

describe('TASK-1184 T-2 — sttStreaming.wsPingIntervalMs is capped below the edge idle timeout', () => {
  const validate = HOPE_SETTINGS_REGISTRY.getOrThrow(STT_WS_PING_INTERVAL_MS_KEY).validate;

  it('declares a validator', () => {
    expect(validate).toEqual(expect.any(Function));
  });

  it('accepts the default and whole values from 1 ms to 90 000 ms', () => {
    expect(validate?.(STT_GATEWAY_DEFAULTS[STT_WS_PING_INTERVAL_MS_KEY])).toBeUndefined();
    expect(validate?.(1)).toBeUndefined();
    expect(validate?.(90_000)).toBeUndefined();
  });

  it('refuses a value the edge would outlast, and non-positive or fractional values', () => {
    for (const bad of [90_001, 100_000, 300_000, 0, -1, 20_000.5, Number.NaN, '20000', null]) {
      expect(validate?.(bad), String(bad)).toEqual(expect.any(String));
    }
  });
});

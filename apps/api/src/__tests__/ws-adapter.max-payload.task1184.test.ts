/**
 * TASK-1184 W2 (OD-9, F-7) — the public WebSocket endpoints never accept a 100 MiB frame.
 *
 * `WsAdapter` left `ws` at its default `maxPayload` of 100 MiB, so one client could make the
 * gateway buffer 100 MiB before a single byte reached a handler. The largest LEGITIMATE inbound
 * frame is far smaller: browser capture sends ~3 KB of 16 kHz PCM16 per frame, a JSON audio frame
 * is that in base64, and a metadata frame is capped at 2 KiB. 64 KiB is 2 s of PCM16.
 */
import { WsAdapter } from '@nestjs/platform-ws';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BoundedWsAdapter, WS_MAX_PAYLOAD_BYTES, boundWsOptions } from '../ws-adapter';

describe('TASK-1184 — bounded WebSocket frame size', () => {
  afterEach(() => vi.restoreAllMocks());

  it('is 64 KiB', () => {
    expect(WS_MAX_PAYLOAD_BYTES).toBe(64 * 1024);
  });

  it('applies the bound to every gateway that does not declare its own', () => {
    expect(boundWsOptions({ path: '/ws/stt/stream' })).toEqual({ path: '/ws/stt/stream', maxPayload: WS_MAX_PAYLOAD_BYTES });
    expect(boundWsOptions(undefined)).toEqual({ maxPayload: WS_MAX_PAYLOAD_BYTES });
  });

  it('keeps a gateway that declares a TIGHTER or explicit bound', () => {
    expect(boundWsOptions({ path: '/x', maxPayload: 4096 })).toEqual({ path: '/x', maxPayload: 4096 });
  });

  it('the adapter hands the bounded options to the ws server', () => {
    const create = vi.spyOn(WsAdapter.prototype, 'create').mockReturnValue({} as never);
    const adapter = new BoundedWsAdapter();
    adapter.create(0, { path: '/ws/stt/stream' });
    expect(create).toHaveBeenCalledWith(0, { path: '/ws/stt/stream', maxPayload: WS_MAX_PAYLOAD_BYTES });
  });
});

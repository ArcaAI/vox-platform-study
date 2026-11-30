import { WsAdapter } from '@nestjs/platform-ws';

/**
 * TASK-1184 W2 (OD-9, F-7) — the largest inbound WebSocket frame any gateway accepts.
 *
 * A protocol bound, not a tuning knob: it is read once when each `ws` server is built, and it is
 * sized from the frames the protocols define, not from load. Browser capture sends ~3 KB of 16 kHz
 * PCM16 per frame (a 4096-sample capture buffer resampled to 16 kHz), a JSON audio frame is that in
 * base64, and a metadata frame is capped at 2 KiB. 64 KiB is 2 s of PCM16, so a legitimate client
 * has a twenty-fold margin while one hostile frame can no longer make the gateway buffer 100 MiB
 * (the `ws` default). A larger frame closes the socket with 1009 (message too big).
 */
export const WS_MAX_PAYLOAD_BYTES = 64 * 1024;

/** A gateway's options with the frame bound applied, unless the gateway declares its own. */
export function boundWsOptions<T extends Record<string, unknown>>(options: T | undefined): T & { maxPayload: number } {
  const declared = options?.maxPayload;
  return { ...(options ?? ({} as T)), maxPayload: typeof declared === 'number' && declared > 0 ? declared : WS_MAX_PAYLOAD_BYTES };
}

/** `WsAdapter` with {@link WS_MAX_PAYLOAD_BYTES} as the default `maxPayload` of every gateway. */
export class BoundedWsAdapter extends WsAdapter {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- `WsAdapter.create` is typed `any` upstream
  override create(port: number, options?: Record<string, any> & { namespace?: string; server?: any; path?: string }): any {
    return super.create(port, boundWsOptions(options));
  }
}

import type { IncomingMessage } from 'http';
import { redactId } from '@arcaai/applications';
import { uuidv7 } from 'uuidv7';

import { resolveClientIp, trustedProxiesFromEnv } from '../throttle/client-ip';

/**
 * The one shape a WebSocket gateway failure is logged in.
 *
 * A socket has no HTTP request, no exception filter and no CLS request id, so
 * the gateways each logged their own ad-hoc line — the message only, no stack,
 * no tenant, nothing a client could quote. This writes ONE line carrying the
 * session's identity and the Error itself (the logger formats type, message,
 * stack and cause), and returns the id the gateway puts on the client's
 * `error` frame (as `correlationId`, the SDK's field) so the two can be joined.
 *
 * TASK-1180 TS-11: that id is the CONNECTION's `requestId`, minted once at the
 * upgrade, so every failure on one socket shares the key every other line
 * uses. A failure with no connection id mints one. `clientIp` is hashed (OD-6).
 */
export interface WsFailureContext {
  /** Stable dotted event name, e.g. `stt_ws.message_failed`. */
  message: string;
  sessionId?: string;
  tenantId?: string | null;
  userId?: string | null;
  clientIp?: string;
  origin?: string;
  closeCode?: number;
  /** The connection's id, minted at the upgrade; minted here only when there is none. */
  requestId?: string;
  /** Defaults to `error`. */
  level?: 'warn' | 'error';
  [field: string]: unknown;
}

export function logWsFailure(
  logger: { error: (message: unknown) => void; warn: (message: unknown) => void },
  ctx: WsFailureContext,
  err: unknown,
): string {
  const { level = 'error', requestId = uuidv7(), clientIp, ...fields } = ctx;
  const error = err instanceof Error ? err : new Error(String(err));
  const line: Record<string, unknown> = { ...fields, requestId, ...(clientIp ? { clientIp: redactId(clientIp) } : {}), errorName: error.name, error };
  for (const key of Object.keys(line)) {
    if (line[key] === undefined || line[key] === null) delete line[key];
  }
  logger[level](line);
  return requestId;
}

/** The client address for a handshake: the trusted-proxy header when the peer is a declared ingress, else the socket peer. */
export function wsClientIp(req: IncomingMessage): string | undefined {
  return resolveClientIp(req as unknown as Record<string, unknown>, trustedProxiesFromEnv()) ?? req.socket?.remoteAddress ?? undefined;
}

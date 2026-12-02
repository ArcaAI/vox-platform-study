/**
 * BUG-066 — the live-transcription reconnect policy: its shape and its BOUNDS, named once.
 *
 * The three `sttStreaming.clientReconnect*` settings are tenant-settable (OD-2), so a tenant
 * admin's value reaches every browser and server client of that tenant. The bounds below are
 * enforced three times over (orchestrator under owner delegation, 2026-10-31): the settings
 * validator refuses a write outside them, the gateway resolver clamps what it serves, and both
 * clients clamp what they receive — so a stored value written before the validator existed, or a
 * gateway that disagrees, can never schedule a runaway reconnect loop.
 *
 * `resumeGraceMs` is PLATFORM-only (it holds GPU slots shared across tenants) and is bounded only
 * by what a timer can hold.
 *
 * TASK-1184 W8 E1 (OD-W7-34, 2026-11-22) — `ackStallTimeoutMs`, the fourth tenant-settable key
 * (`sttStreaming.clientAckStallTimeoutMs`): how long a client with unacknowledged audio waits for ANY
 * inbound frame before it treats the socket as dead and resumes. It is OPTIONAL in the shape because
 * it is additive on the wire: a gateway that predates it serves no value, and a client then uses
 * {@link DEFAULT_STT_ACK_STALL_TIMEOUT_MS}.
 *
 * TASK-1184 W8 E2 (OD-W7-37, 2026-11-23) — `connectTimeoutMs`, the fifth tenant-settable key
 * (`sttStreaming.clientConnectTimeoutMs`): the longest a client waits, from creating a socket, for
 * the gateway's `ready` frame before it abandons that socket and counts the attempt as failed. Lab
 * E-18 (node repeat): a proxy dialling a powered-off pod failed each upgrade only at its own 30 s
 * dial timeout, which outlasted the 30 s replay ring. Optional and additive, like the ack-stall one;
 * with none served a client uses {@link DEFAULT_STT_CONNECT_TIMEOUT_MS}.
 *
 * TASK-1184 OD-W7-60 (F-E6-11, 2026-11-28) — `idlePingIntervalMs`, the sixth tenant-settable key
 * (`sttStreaming.clientIdlePingIntervalMs`): a ready socket that has heard nothing for this long sends
 * `{"type":"ping"}` and arms the ack-stall timer, so an IDLE client (nothing unacked) still learns of
 * a dead gateway pod long before its stored session state expires. Optional and additive, like the
 * other two; with none served a client uses {@link DEFAULT_STT_IDLE_PING_INTERVAL_MS}.
 */

export interface SttReconnectPolicyShape {
  /** Reconnect attempts after a socket drop before the client stops and asks for a new session. */
  maxAttempts: number;
  /** Wait before the first attempt (ms); doubles per attempt. */
  baseDelayMs: number;
  /** Longest wait between two attempts (ms); never below `baseDelayMs`. */
  maxDelayMs: number;
  /** How long the gateway keeps a dropped session resumable (ms). No attempt starts after it. */
  resumeGraceMs: number;
  /**
   * TASK-1184 W8 E1 — with audio sent and not yet acknowledged, the longest the client waits for any
   * inbound frame before it closes the socket itself and resumes (ms). Absent from a gateway that
   * predates it.
   */
  ackStallTimeoutMs?: number;
  /**
   * TASK-1184 W8 E2 — the longest a connect attempt (first connect or any resume) may take from
   * creating the socket to the gateway's `ready` frame before the client abandons it (ms). Absent
   * from a gateway that predates it.
   */
  connectTimeoutMs?: number;
  /**
   * TASK-1184 OD-W7-60 — the longest a ready socket may hear nothing before the client sends a ping
   * and arms the ack-stall timer (ms). Absent from a gateway that predates it.
   */
  idlePingIntervalMs?: number;
}

/**
 * TASK-1184 W8 E7 — the platform CODE DEFAULTS of the client backoff (5 attempts, 1 s doubling to a
 * 15 s cap). The gateway's settings descriptors use these as the code-default tier, and a client that
 * was served no policy uses them, so an old gateway and a new one with no row agree. `resumeGraceMs`
 * is not here: it is a window the GATEWAY holds, which a client knows only when it is served.
 */
export const DEFAULT_STT_RECONNECT_POLICY: Readonly<Pick<SttReconnectPolicyShape, 'maxAttempts' | 'baseDelayMs' | 'maxDelayMs'>> = {
  maxAttempts: 5,
  baseDelayMs: 1_000,
  maxDelayMs: 15_000,
};

/**
 * TASK-1184 W8 E1 — the client's ack-stall timeout when the gateway served none. The SAME value is
 * the settings descriptor's code default, so an old gateway and a new one with no row agree.
 */
export const DEFAULT_STT_ACK_STALL_TIMEOUT_MS = 10_000;

/**
 * TASK-1184 W8 E1 — the close code (and reason) a CLIENT puts on a socket it closes itself because
 * acknowledgements stalled. 4504 reads as "504 Gateway Timeout, seen from the client". The gateway
 * treats every transport close the same (resume grace window), so the code is for logs and
 * dashboards, never for control flow on the server. Both SDKs then resume as after any abnormal close.
 */
export const STT_ACK_STALL_CLOSE_CODE = 4504;
export const STT_ACK_STALL_CLOSE_REASON = 'ACK_STALL';

/**
 * TASK-1184 W8 E2 — the client's connect/handshake timeout when the gateway served none. The SAME
 * value is the settings descriptor's code default. 10 s since OD-W7-40 (lab E-18 on build 1766): Traefik's
 * `hope-api-retry` (3 attempts × 3 s dial) needs up to ~9 s to reach a live pod after a node loss, and
 * a 5 s client deadline abandoned attempts the retry would still have completed (p95 resume 35 s).
 */
export const DEFAULT_STT_CONNECT_TIMEOUT_MS = 10_000;

/**
 * TASK-1184 OD-W7-60 — the client's idle ping interval when the gateway served none. The SAME value
 * is the settings descriptor's code default. 15 s + the 10 s ack-stall timeout = 25 s worst-case
 * detection, far inside the 160 s stored-session TTL that an idle client used to outlive.
 */
export const DEFAULT_STT_IDLE_PING_INTERVAL_MS = 15_000;

/**
 * TASK-1184 W8 E2 — the close code (and reason) a CLIENT puts on a socket it abandons because no
 * `ready` arrived within `connectTimeoutMs`. 4408 reads as "408 Request Timeout, seen from the
 * client". For logs only; the attempt then counts as failed in the ordinary reconnect loop.
 */
export const STT_CONNECT_TIMEOUT_CLOSE_CODE = 4408;
export const STT_CONNECT_TIMEOUT_CLOSE_REASON = 'CONNECT_TIMEOUT';

/**
 * TASK-1184 W8 E2 (OD-W7-38) — the largest slice of the replay ring a client sends on resume
 * before it waits for an `audio_ack` covering that slice: 128 KiB, under the gateway's 160 KiB
 * per-session in-flight cap, so a resume no longer trips `AUDIO_BACKPRESSURE`. A constant, not a
 * setting.
 */
export const REPLAY_WINDOW_BYTES = 131_072;

/** The largest delay `setTimeout` honours; anything above it fires immediately. */
export const MAX_TIMER_DELAY_MS = 2_147_483_647;

/** Inclusive bounds. `maxDelayMs` is additionally never below the resolved `baseDelayMs`. */
export const STT_RECONNECT_POLICY_BOUNDS = {
  maxAttempts: { min: 1, max: 10 },
  baseDelayMs: { min: 250, max: 10_000 },
  maxDelayMs: { min: 250, max: 30_000 },
  // TASK-1184 W8 E1 (OD-W7-34): below 2 s a ten-ack-interval hiccup reconnects; above 60 s the
  // acked-audio expiry the timeout exists to beat has already happened.
  ackStallTimeoutMs: { min: 2_000, max: 60_000 },
  // TASK-1184 W8 E2 (OD-W7-37): below 1 s a slow TLS handshake on a healthy path fails; above 30 s
  // the proxy's own dial timeout answers first and the bound buys nothing.
  connectTimeoutMs: { min: 1_000, max: 30_000 },
  // TASK-1184 OD-W7-60: below 5 s an idle tenant's sockets chatter for nothing; above 60 s the
  // detection (interval + ack-stall) nears the stored-session TTL it exists to beat.
  idlePingIntervalMs: { min: 5_000, max: 60_000 },
} as const;

type BoundedField = keyof typeof STT_RECONNECT_POLICY_BOUNDS;

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, Math.round(value)));
const usable = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

type OptionalField = 'ackStallTimeoutMs' | 'connectTimeoutMs' | 'idlePingIntervalMs';
type RequiredField = Exclude<keyof SttReconnectPolicyShape, OptionalField>;

/**
 * Bring a served (or stored) policy inside the bounds. A field that is not a finite number is
 * replaced by `fallback`'s first; then every field is rounded and clamped. The optional
 * `ackStallTimeoutMs`, `connectTimeoutMs` and `idlePingIntervalMs` each stay absent when neither side carries a usable one.
 */
export function clampSttReconnectPolicy<T extends SttReconnectPolicyShape>(policy: T, fallback: SttReconnectPolicyShape): T {
  const pick = (field: RequiredField): number => (usable(policy[field]) ? policy[field] : fallback[field]);
  const { maxAttempts, baseDelayMs, maxDelayMs } = STT_RECONNECT_POLICY_BOUNDS;
  const base = clamp(pick('baseDelayMs'), baseDelayMs.min, baseDelayMs.max);
  const { ackStallTimeoutMs: _stall, connectTimeoutMs: _connect, idlePingIntervalMs: _ping, ...rest } = policy;
  const optional = (field: OptionalField): Partial<Record<OptionalField, number>> => {
    const value = usable(policy[field]) ? policy[field] : fallback[field];
    const { min, max } = STT_RECONNECT_POLICY_BOUNDS[field];
    return usable(value) ? { [field]: clamp(value, min, max) } : {};
  };
  return {
    ...(rest as T),
    maxAttempts: clamp(pick('maxAttempts'), maxAttempts.min, maxAttempts.max),
    baseDelayMs: base,
    maxDelayMs: clamp(pick('maxDelayMs'), base, maxDelayMs.max),
    resumeGraceMs: clamp(pick('resumeGraceMs'), 1, MAX_TIMER_DELAY_MS),
    ...optional('ackStallTimeoutMs'),
    ...optional('connectTimeoutMs'),
    ...optional('idlePingIntervalMs'),
  };
}

/** Write-time check for one bounded field: a refusal message, or `undefined` to accept. */
export function sttReconnectPolicyProblem(field: BoundedField, value: unknown): string | undefined {
  const { min, max } = STT_RECONNECT_POLICY_BOUNDS[field];
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    return `Must be a whole number from ${min} to ${max}.`;
  }
  return undefined;
}

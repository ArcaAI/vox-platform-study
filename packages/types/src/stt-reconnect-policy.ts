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
}

/** The largest delay `setTimeout` honours; anything above it fires immediately. */
export const MAX_TIMER_DELAY_MS = 2_147_483_647;

/** Inclusive bounds. `maxDelayMs` is additionally never below the resolved `baseDelayMs`. */
export const STT_RECONNECT_POLICY_BOUNDS = {
  maxAttempts: { min: 1, max: 10 },
  baseDelayMs: { min: 250, max: 10_000 },
  maxDelayMs: { min: 250, max: 30_000 },
} as const;

type BoundedField = keyof typeof STT_RECONNECT_POLICY_BOUNDS;

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, Math.round(value)));
const usable = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/**
 * Bring a served (or stored) policy inside the bounds. A field that is not a finite number is
 * replaced by `fallback`'s first; then every field is rounded and clamped.
 */
export function clampSttReconnectPolicy<T extends SttReconnectPolicyShape>(policy: T, fallback: SttReconnectPolicyShape): T {
  const pick = (field: keyof SttReconnectPolicyShape): number => (usable(policy[field]) ? policy[field] : fallback[field]);
  const { maxAttempts, baseDelayMs, maxDelayMs } = STT_RECONNECT_POLICY_BOUNDS;
  const base = clamp(pick('baseDelayMs'), baseDelayMs.min, baseDelayMs.max);
  return {
    ...policy,
    maxAttempts: clamp(pick('maxAttempts'), maxAttempts.min, maxAttempts.max),
    baseDelayMs: base,
    maxDelayMs: clamp(pick('maxDelayMs'), base, maxDelayMs.max),
    resumeGraceMs: clamp(pick('resumeGraceMs'), 1, MAX_TIMER_DELAY_MS),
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

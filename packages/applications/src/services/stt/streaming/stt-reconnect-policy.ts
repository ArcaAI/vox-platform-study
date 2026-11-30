// BUG-066 OD-2 — the ONE resolution of the live-transcription reconnect policy.
//
// The gateway resolves it for the request tenant on stream-session create and serves it to the
// client (`StreamSessionResponse.reconnectPolicy`); the WS gateway resolves the SAME resume grace
// window for the session's tenant when a socket drops. Both go through this function so the
// window the client sizes its attempts to is the window the gateway actually holds.

import {
  STT_CLIENT_ACK_STALL_TIMEOUT_MS_KEY,
  STT_CLIENT_CONNECT_TIMEOUT_MS_KEY,
  STT_CLIENT_IDLE_PING_INTERVAL_MS_KEY,
  STT_CLIENT_RECONNECT_BASE_DELAY_MS_KEY,
  STT_CLIENT_RECONNECT_MAX_ATTEMPTS_KEY,
  STT_CLIENT_RECONNECT_MAX_DELAY_MS_KEY,
  STT_GATEWAY_DEFAULTS,
  STT_RESUME_GRACE_MS_KEY,
} from '../../settings-registry/descriptors/stt-gateway.descriptors';
import { clampSttReconnectPolicy } from '@arcaai/types';
import type { ResolvedTenantSetting, TenantSettingsService } from '../../settings-registry/tenant-settings.service';

export interface SttReconnectPolicy {
  /** Reconnect attempts before the client stops and asks for a new session. */
  maxAttempts: number;
  /** Wait before the first attempt; doubles per attempt. */
  baseDelayMs: number;
  /** Longest wait between two attempts. Never below `baseDelayMs`. */
  maxDelayMs: number;
  /** How long the gateway keeps a dropped session resumable. */
  resumeGraceMs: number;
  /** TASK-1184 W8 E1 — with audio unacked, how long the client waits for any inbound frame before it resumes. */
  ackStallTimeoutMs: number;
  /** TASK-1184 W8 E2 — how long a client connect attempt may take to the gateway's `ready` before it is abandoned. */
  connectTimeoutMs: number;
  /** TASK-1184 OD-W7-60 — how long a ready client may hear nothing before it pings and arms the ack-stall timer. */
  idlePingIntervalMs: number;
}

export interface ResolvedSttReconnectPolicy {
  policy: SttReconnectPolicy;
  /** Which cascade tier answered each field — for the gateway's deprecated-env fallback and for logs. */
  sources: Record<keyof SttReconnectPolicy, ResolvedTenantSetting['source']>;
}

const FIELDS = {
  maxAttempts: STT_CLIENT_RECONNECT_MAX_ATTEMPTS_KEY,
  baseDelayMs: STT_CLIENT_RECONNECT_BASE_DELAY_MS_KEY,
  maxDelayMs: STT_CLIENT_RECONNECT_MAX_DELAY_MS_KEY,
  resumeGraceMs: STT_RESUME_GRACE_MS_KEY,
  ackStallTimeoutMs: STT_CLIENT_ACK_STALL_TIMEOUT_MS_KEY,
  connectTimeoutMs: STT_CLIENT_CONNECT_TIMEOUT_MS_KEY,
  idlePingIntervalMs: STT_CLIENT_IDLE_PING_INTERVAL_MS_KEY,
} as const satisfies Record<keyof SttReconnectPolicy, keyof typeof STT_GATEWAY_DEFAULTS>;

const CODE_DEFAULTS: SttReconnectPolicy = {
  maxAttempts: STT_GATEWAY_DEFAULTS[STT_CLIENT_RECONNECT_MAX_ATTEMPTS_KEY],
  baseDelayMs: STT_GATEWAY_DEFAULTS[STT_CLIENT_RECONNECT_BASE_DELAY_MS_KEY],
  maxDelayMs: STT_GATEWAY_DEFAULTS[STT_CLIENT_RECONNECT_MAX_DELAY_MS_KEY],
  resumeGraceMs: STT_GATEWAY_DEFAULTS[STT_RESUME_GRACE_MS_KEY],
  ackStallTimeoutMs: STT_GATEWAY_DEFAULTS[STT_CLIENT_ACK_STALL_TIMEOUT_MS_KEY],
  connectTimeoutMs: STT_GATEWAY_DEFAULTS[STT_CLIENT_CONNECT_TIMEOUT_MS_KEY],
  idlePingIntervalMs: STT_GATEWAY_DEFAULTS[STT_CLIENT_IDLE_PING_INTERVAL_MS_KEY],
};

/**
 * Tenant row → SYSTEM row → code default, per field (`resumeGraceMs` is platform-only, so its
 * tenant lane is never consulted). A stored value that is not a positive
 * integer (written before the descriptor validated it, or by hand) falls to the CODE DEFAULT: a
 * zero would silently disable reconnect, which no one meant.
 */
export function resolveSttReconnectPolicy(settings: Pick<TenantSettingsService, 'resolve'>, tenantId: string | null): ResolvedSttReconnectPolicy {
  const policy = {} as SttReconnectPolicy;
  const sources = {} as ResolvedSttReconnectPolicy['sources'];
  for (const [field, key] of Object.entries(FIELDS) as Array<[keyof SttReconnectPolicy, (typeof FIELDS)[keyof SttReconnectPolicy]]>) {
    const resolved = settings.resolve<unknown>(key, tenantId);
    const usable = typeof resolved.value === 'number' && Number.isInteger(resolved.value) && resolved.value > 0;
    policy[field] = usable ? (resolved.value as number) : STT_GATEWAY_DEFAULTS[key];
    sources[field] = usable ? resolved.source : 'code-default';
  }
  // Wave-2 review — a stored value outside `STT_RECONNECT_POLICY_BOUNDS` (written before the
  // validator bounded it) is clamped here, so the gateway never serves it raw.
  return { policy: clampSttReconnectPolicy(policy, CODE_DEFAULTS), sources };
}

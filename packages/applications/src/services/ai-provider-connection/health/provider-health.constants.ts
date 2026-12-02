/**
 * TASK-1166 AC-D7 — persisted provider health: the vocabulary, and the registry keys and defaults
 * of the scheduled probe that writes it.
 *
 * `AiProviderConnection.healthStatus` is TEXT, not a database enum (W0), so THIS list is the
 * vocabulary. Kept free of Nest imports so the settings descriptors can import the keys and
 * defaults without pulling a provider graph behind the registry (the `inference-readiness.constants`
 * precedent).
 */

export const AI_PROVIDER_HEALTH_STATUSES = ['HEALTHY', 'DEGRADED', 'UNREACHABLE', 'NOT_TESTED'] as const;
export type AiProviderHealthStatus = (typeof AI_PROVIDER_HEALTH_STATUSES)[number];

/**
 * `healthDetail` carries these two fields and nothing else: never a probe message, which can hold
 * a host, an address or a vendor's wording. `errorClass` is a class name, as on `AiInferenceAttempt`.
 */
export interface ProviderHealthDetail {
  errorClass: string | null;
  httpStatus: number | null;
}

/** `global-kv` registry keys. Platform-scope: one probe job serves every tenant. */
export const INFERENCE_HEALTH_KEYS = {
  enabled: 'inference.health.enabled',
  probeIntervalSeconds: 'inference.health.probeIntervalSeconds',
  probeTimeoutMs: 'inference.health.probeTimeoutMs',
  concurrency: 'inference.health.concurrency',
  windowMinutes: 'inference.health.windowMinutes',
  degradedErrorRate: 'inference.health.degradedErrorRate',
  degradedMinAttempts: 'inference.health.degradedMinAttempts',
  // TASK-1188 P2-OD-3 — consecutive probe failures before a registered engine is DEGRADED.
  engineDegradedAfterFailures: 'inference.health.engineDegradedAfterFailures',
} as const;

/**
 * SYSTEM defaults — the last fallback of the cascade, behind any `GlobalSetting` row.
 *
 *  - probeIntervalSeconds 300: the Inference activity screen reads health, not a live meter, and a
 *    tenant endpoint is probed from the gateway on every sweep.
 *  - probeTimeoutMs 8000: above the probe's own 5 s request timeout (`TEST_CONNECTION_TIMEOUT_MS`),
 *    so a slow endpoint is reported by the probe and this only catches what the probe cannot bound
 *    (DNS, a stalled key decrypt).
 *  - concurrency 4: a sweep over a few dozen rows ends in seconds without opening a burst of sockets.
 *  - windowMinutes 15 and degradedErrorRate 0.2: one in five attempts failing over a quarter hour.
 *  - degradedMinAttempts 5: one failed attempt out of one is a rate of 100% and no evidence.
 *  - engineDegradedAfterFailures 3 (TASK-1188 P2-OD-3, owner decision): one failed probe is a blip;
 *    three in a row marks the engine DEGRADED, and one success makes it HEALTHY again.
 */
export const INFERENCE_HEALTH_DEFAULTS = {
  enabled: true,
  probeIntervalSeconds: 300,
  probeTimeoutMs: 8000,
  concurrency: 4,
  windowMinutes: 15,
  degradedErrorRate: 0.2,
  degradedMinAttempts: 5,
  engineDegradedAfterFailures: 3,
} as const;

/** `AiInferenceAttempt.status` values that say something about the provider (`cancelled` does not). */
export const HEALTH_ATTEMPT_STATUSES = ['ok', 'error', 'timeout'] as const;
export const HEALTH_FAILED_ATTEMPT_STATUSES: readonly string[] = ['error', 'timeout'];

/** Redis key of the one-sweep-at-a-time lock (`SET NX EX`), shared by every replica and every process that loads the job. */
export const PROVIDER_HEALTH_LOCK_KEY = 'ai-provider-health:sweep:lock';

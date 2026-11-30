export interface IAppConfig {
  //=========== APPLICATION ============//
  NODE_ENV: 'production' | 'development' | string;
  DEBUG: boolean;
  NEST_DEBUG: boolean;
  SERVICE_NAME: string;

  LOG_LEVEL: 'debug' | 'info' | 'warn' | 'error';

  //=========== AUTH / REGISTRATION ============//
  /**
   * Verified self-signup master switch. OFF by default — a
   * healthcare/PHI platform cannot expose open registration without email
   * verification gating tenant provisioning.
   */
  REGISTRATION_SELF_SIGNUP_ENABLED: boolean;

  // =========== WORKFLOW EXPOSURE ============//
  /**
   * R-1 kill-switch: the whole `/api/v1/workflows/:slug/…` public-invoke
   * surface. OFF by default — design.md's precondition is that API-key
   * scope enforcement is verified end-to-end before this surface
   * is enabled, and Temporal is not yet production-ready (R-2). Optional
   * (unlike `REGISTRATION_SELF_SIGNUP_ENABLED`) so existing `IAppConfig`
   * fixtures that predate this field stay valid — `undefined` is treated as
   * `false` by every reader, same posture as an explicit `false`.
   */
  WORKFLOW_EXPOSURE_ENABLED?: boolean;
  // `WORKFLOW_EXPOSURE_ALLOW_CLOUD_PROVIDERS` (decision #6, R-8) REMOVED by owner decision,
  // (2026-08-20): a publicly-exposed workflow MAY select a cloud AI provider — the
  // tenant carries the risk (BYOK), consistent with the platform's BYO-first posture. See
  // R-4 and

  //=========== INTERNAL SERVICES ============//
  PORT: string;
  URL: string;
  STT_URL: string;
  TEXT_PORT: string;
  TEXT_URL: string;
  NLP_PORT: string;
  NLP_URL: string;
  GUARDRAIL_URL: string;
  HARNESS_URL: string;
  TTS_PORT: string;
  TTS_URL: string;
  /** TASK-1055 — LM Studio's in-pod residency agent; unset = LM Studio is not controllable (no default, no REST fallback). */
  LMSTUDIO_AGENT_URL?: string;
  /** TASK-1060 — the gateway's own k8s namespace (downward API); scopes the residency CPU panel's pod series. Unset off-cluster. */
  POD_NAMESPACE?: string;
  /** TASK-1071 — the OTLP/HTTP collector base URL the SDK telemetry ingest relays to; unset = ingest accepts and drops. */
  OTEL_COLLECTOR_HTTP_URL?: string;

  //=========== MQTT ============//
  MQTT_HOST: string;
  MQTT_PORT: number;
  MQTT_USER: string;
  MQTT_PASS: string;

  //=========== REDIS ============//
  REDIS_HOST: string;
  REDIS_PORT: number;
  REDIS_PASS: string;
  /**
   * TASK-1184 W1 (OD-7) — the structured connection spec. Optional so an unset
   * mode stays today's standalone `REDIS_HOST`/`REDIS_PORT`; parsed by
   * `parseRedisConnectionSpec` in `@arcaai/applications`.
   */
  REDIS_MODE?: string;
  REDIS_ENDPOINTS?: string;
  REDIS_SENTINEL_NAME?: string;
  /** Sentinel ACL user (valkey-helm Sentinels refuse `default`). Unset = password-only AUTH. */
  REDIS_SENTINEL_USERNAME?: string;
  REDIS_TLS?: string;
  REDIS_NAT_MAP?: string;
  /** Secret path (SecretsService overlay, env fallback) — never logged. */
  REDIS_SENTINEL_PASS?: string;

  //=========== DATABASE ============//
  /**
   * Optional override for the `PrismaPg` adapter's `max` pool size.
   * Defaults to 5 in `packages/database/src/client.ts`.
   * Budget rule: pods × PRISMA_PG_MAX ≤ 0.7 × PG max_connections.
   */
  PRISMA_PG_MAX?: number;

  /**
   * Direct (un-pooled) connection string.
   * Consumed exclusively by `prisma.config.ts` for migrations (advisory locks
   * do not survive PgBouncer transaction-mode swaps).
   */
  DIRECT_URL?: string;
}

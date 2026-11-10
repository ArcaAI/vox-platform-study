import { PLATFORM_SELF_HOST_MODEL_PROVIDER } from '../ai-provider-connection/constants';

/**
 * TASK-890 §3.12 — the readiness sweep's keys, defaults and vocabulary.
 *
 * Kept in its own module so the settings descriptors can import the keys and
 * the defaults WITHOUT importing the service (the registry is pure metadata and
 * must not pull a Nest provider graph behind it — the `metering.descriptors.ts`
 * precedent, which imports `*.constants.ts` for exactly this reason).
 */

/** `global-kv` key: master switch for the scheduled readiness sweep. */
export const INFERENCE_READINESS_ENABLED_KEY = 'inference.readiness.enabled';

/** `global-kv` key: minimum seconds between two sweeps. */
export const INFERENCE_READINESS_INTERVAL_KEY = 'inference.readiness.intervalSeconds';

/**
 * `global-kv` key: minimum seconds between two re-resolutions of a SYSTEM cloud
 * connection. A cloud credential resolve is a Vault decrypt (and, once the
 * vendor-listing probe lands, a METERED vendor call), so it is deliberately
 * slower than the engine sweep.
 */
export const INFERENCE_READINESS_CLOUD_PROBE_INTERVAL_KEY = 'inference.readiness.cloudProbeIntervalSeconds';

/**
 * The code defaults — the LAST fallback of the cascade, and the values the
 * descriptors declare. Pre-production posture is "ship complete and ENABLED"
 * (owner rule: build for day-1), so the sweep is ON: a platform admin turns it
 * off, it does not have to be turned on.
 *
 * `intervalSeconds` matches the six-service heartbeat cadence
 * (`ServiceHealthMonitoringService`, `@Cron(EVERY_30_SECONDS)`) because the
 * sweep JOINS those heartbeats — reading them faster than they are written buys
 * nothing.
 */
export const INFERENCE_READINESS_DEFAULTS = {
  enabled: true,
  intervalSeconds: 30,
  cloudProbeIntervalSeconds: 900,
} as const;

/**
 * The ONE Redis key holding the snapshot. A single hash rather than a key per
 * model: the console and the catalogue both read the WHOLE observation, and
 * `checkedAt` is a property of the sweep, not of a row.
 */
export const INFERENCE_READINESS_SNAPSHOT_KEY = 'inference:readiness:snapshot';

/** Snapshot TTL multiplier: a snapshot older than three sweeps is not an observation. */
export const INFERENCE_READINESS_TTL_INTERVALS = 3;

/** Redis key prefix the heartbeat cron writes (`ServiceHealthMonitoringService`). */
export const HEARTBEAT_KEY_PREFIX = 'monitoring:heartbeat:';

/**
 * A heartbeat older than this is STALE — the service is treated as down even if
 * its last sample said `up`. Three heartbeat intervals, the same tolerance the
 * snapshot TTL uses.
 */
export const HEARTBEAT_STALE_AFTER_SECONDS = 90;

/**
 * The six deployables that write a heartbeat, in the order
 * `ServiceHealthMonitoringService.initializeServices()` declares them.
 */
export const READINESS_SERVICE_KEYS = ['text', 'nlp', 'stt', 'tts', 'guardrail', 'harness'] as const;

export type ReadinessServiceKey = (typeof READINESS_SERVICE_KEYS)[number];

/*
 * `ENGINE_SERVED_PROVIDERS` used to be copied here while TASK-890 L1 and L12 ran
 * in parallel worktrees. The canonical set now lives beside `providerClassOf`
 * in `../ai-provider-connection/constants.ts` and the sweep imports it from
 * there — one set, one owner. Do NOT reintroduce a local copy.
 */

/**
 * Engines whose listing carries NO per-model load state: being listed IS being
 * served (vLLM serves the single model it was started with; llama.cpp answers
 * `/health`). For these, "listed" resolves to `ready` rather than `loadable`.
 */
export const STATELESS_LISTING_ENGINES: ReadonlySet<string> = new Set(['vllm', 'llama-cpp']);

/**
 * The `AiModel.provider` sentinel meaning "one of the platform's own services
 * serves this from the models bucket" (23 of the 33 seeded rows). Readiness for
 * such a row is bucket availability × the `servedBy` service's heartbeat.
 *
 * An ALIAS of the canonical spelling, not a second literal (TASK-890 wave-1
 * close): the value is owned by `../ai-provider-connection/constants.ts`.
 */
export const PLATFORM_SELF_HOST_SENTINEL = PLATFORM_SELF_HOST_MODEL_PROVIDER;

/** Canonical spelling for an engine provider (folds the `lmstudio` alias). */
export function normalizeEngineProvider(provider: string): string {
  return provider === 'lmstudio' ? 'lm-studio' : provider;
}

/**
 * TASK-1170 — key prefix of the STT batch (Dramatiq) worker heartbeat: `stt:batch-worker:<host>:<pid>`,
 * one TTL'd key per worker process. Frozen by `tests/contracts/stt-batch-worker-heartbeat.fixture.json`
 * — a protocol identifier, not configuration. NOT `stt:worker:`, which is the STREAMING worker's key.
 */
export const STT_BATCH_WORKER_KEY_PREFIX = 'stt:batch-worker:';

/** The worker heartbeat payload's `schemaVersion` and `service` the reader accepts (same fixture). */
export const STT_BATCH_WORKER_HEARTBEAT_SCHEMA_VERSION = 1;
export const STT_BATCH_WORKER_SERVICE = 'stt-worker';

/**
 * The worker key's TTL as the worker sets it (3 × its 15 s liveness tick). The gateway does not
 * measure staleness itself — an expired key IS a dead worker — so this only words the detail.
 */
export const STT_BATCH_WORKER_TTL_SECONDS = 45;

/** SCAN `COUNT` hint for the worker keys: one round-trip for any realistic worker fleet. */
export const STT_BATCH_WORKER_SCAN_COUNT = 200;

/**
 * Dramatiq's Redis layout of the STT batch queue (Dramatiq 2.x, default namespace). Frozen by
 * `tests/contracts/dramatiq-stt-batch-queue.fixture.json`; `message_timestamp` is epoch ms.
 * `oldestScanLimit` bounds the oldest-job scan (requeues RPUSH to the tail, so the head alone is
 * not the oldest).
 */
export const STT_BATCH_QUEUE_LAYOUT = {
  namespace: 'dramatiq',
  queue: 'stt_batch',
  idsKey: 'dramatiq:stt_batch',
  bodiesKey: 'dramatiq:stt_batch.msgs',
  timestampField: 'message_timestamp',
  oldestScanLimit: 100,
} as const;

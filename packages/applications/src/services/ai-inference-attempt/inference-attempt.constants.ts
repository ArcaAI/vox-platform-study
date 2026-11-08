/**
 * The attempt plane's vocabulary (TASK-1150 C-6). `tests/contracts/inference-attempt-fields.fixture.json`
 * pins it against the Python emitter (`hope_obs.inference_attempt`), so change both together.
 *
 * Every string on a row is one of these lists or matches one of these patterns. None admits
 * whitespace, which is what makes the row PHI-free by construction (AC-30): a sentence cannot pass.
 */

/** Largest batch `POST internal/inference-attempts` accepts. Fits the gateway's default 100 kB body limit. */
export const INFERENCE_ATTEMPT_MAX_BATCH = 100;

/** Where a CPU, GPU or memory figure came from (AC-31). `unavailable` carries no figure. */
export const INFERENCE_COMPUTE_SOURCES = ['measured', 'apportioned', 'unavailable'] as const;
export type InferenceComputeSource = (typeof INFERENCE_COMPUTE_SOURCES)[number];
export const INFERENCE_COMPUTE_UNAVAILABLE: InferenceComputeSource = 'unavailable';
export const INFERENCE_COMPUTE_APPORTIONED: InferenceComputeSource = 'apportioned';

/** The chain position of a candidate (C-5). */
export const INFERENCE_CANDIDATE_KINDS = ['primary', 'fallback-agent', 'fallback-model', 'tenant-default', 'platform-default'] as const;

export const INFERENCE_ATTEMPT_STATUSES = ['ok', 'error', 'timeout', 'cancelled'] as const;

export const INFERENCE_LOCALITIES = ['local', 'cloud'] as const;

export const INFERENCE_FUNDING_TIERS = ['tenant', 'platform'] as const;

/** Ids: request id, idempotency key, connection id. */
export const INFERENCE_IDENTIFIER_PATTERN = '^[A-Za-z0-9._:-]{1,128}$';
/** Short vocabulary a new emitter may extend without a migration: service, operation, provider. */
export const INFERENCE_TOKEN_PATTERN = '^[A-Za-z0-9._-]{1,64}$';
/** A model id, as vendors spell them: `qwen/qwen3.6-27b`, `gpt-5:latest`, a Bedrock ARN. */
export const INFERENCE_MODEL_PATTERN = '^[A-Za-z0-9._:/@+-]{1,256}$';
/** An exception class name, never its message. */
export const INFERENCE_ERROR_CLASS_PATTERN = '^[A-Za-z_][A-Za-z0-9_.]{0,127}$';
/** A bare host: a name, an IPv4 address or a bracketed IPv6 address. No scheme, credentials, port or path. */
export const INFERENCE_HOST_PATTERN = '^(?:[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?|\\[[0-9A-Fa-f:.]{2,45}\\])$';
export const INFERENCE_TRACE_ID_PATTERN = '^[0-9a-f]{32}$';
export const INFERENCE_SPAN_ID_PATTERN = '^[0-9a-f]{16}$';
/**
 * TASK-1166 L3 — an agent slug: a token that starts alphanumeric. Agent slugs are 2–80 lowercase
 * characters; this is wider so a legacy slug still passes, and narrow enough that no sentence can.
 */
export const INFERENCE_AGENT_SLUG_PATTERN = '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$';
/**
 * The activity filter's "no agent" value. A slug always starts alphanumeric, so `-` cannot name one.
 */
export const INFERENCE_NO_AGENT_FILTER = '-';

/** Upper bound of a Postgres `integer` column. */
export const INFERENCE_INT_MAX = 2_147_483_647;

/**
 * Wire labels kept in the row's `_metadata` rather than a column. Booleans only, for the same reason
 * the wire refuses a free-form `metaData`: nothing here can hold clinical content (AC-30).
 */
export const INFERENCE_ATTEMPT_METADATA_FIELDS = ['usageEstimated'] as const;

/** Every column a row may carry, in schema order. Anything else but a metadata label is refused. */
export const INFERENCE_ATTEMPT_FIELDS = [
  'idempotencyKey',
  'requestId',
  'tier',
  'candidateKind',
  'attempt',
  'service',
  'operation',
  'provider',
  'connectionId',
  'endpointHost',
  'model',
  'agentSlug',
  'deployment',
  'locality',
  'fundingTier',
  'startedAt',
  'queueMs',
  'ttftMs',
  'totalMs',
  'requestBytes',
  'responseBytes',
  'requestChars',
  'responseChars',
  'inputTokens',
  'outputTokens',
  'status',
  'errorClass',
  'httpStatus',
  'cpuSeconds',
  'cpuSource',
  'gpuSeconds',
  'gpuSource',
  'memoryMb',
  'memorySource',
  'traceId',
  'spanId',
] as const;

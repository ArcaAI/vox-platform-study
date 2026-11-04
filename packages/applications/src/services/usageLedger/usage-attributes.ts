/**
 * `AiUsageEvent.attributesJson` allow-list (deliverable 5).
 *
 * ============================================================================
 * WHY AN ALLOW-LIST AND NOT A DENY-LIST
 * ============================================================================
 * The usage ledger is the only plane the billing pipeline reads, and decision
 * D17 keeps that pipeline outside 45 CFR *on the grounds that it
 * carries no PHI*. `attributesJson` is the sole free-shaped column on the row,
 * so it is the sole way that claim could become false. A deny-list protects
 * against the keys someone thought of; an allow-list protects against the ones
 * nobody did — including the field a future emitter adds in a hurry.
 *
 * Two rules, both enforced below:
 *   1. The KEY must be declared here.
 *   2. The VALUE must be enum-ish: a bounded id/enum string (no spaces, no
 *      prose punctuation), a safe integer, or a boolean. Nested objects and
 *      arrays are rejected outright — a blob can hide a transcript.
 *
 * EXTENDING THE LIST IS A DELIBERATE ACT. Add a key here only when it is a
 * DIMENSION (something you would group a rollup by or price on), never when it
 * is a description. If the value could ever be typed by a human, it does not
 * belong in this plane at all.
 */

/** Value shapes an attribute may take. */
type UsageAttributeType = 'string' | 'number' | 'boolean';

/**
 * `trigger` — WHICH PRODUCT ACTIVITY caused this inference (TASK-890 OD-E).
 *
 * Every other column on a ledger row answers "what ran and what did it cost".
 * None of them answers "why", and without that a tenant whose spend doubled
 * cannot be told whether its clinicians consulted twice as much or one engineer
 * left a prompt test looping. It is a closed vocabulary for the same reason
 * `USAGE_OPERATIONS` is: an unbounded rollup dimension forks silently.
 *
 * FIVE VALUES, one per activity that reaches an inference service:
 *
 * | value | emitted by |
 * |--------------------|-------------------------------------------------------|
 * | `AGENT_INVOCATION` | `POST /agents/:slug/{invocations,speech,transcriptions}` |
 * | `AGENT_TEST` | the draft-agent test route (§3.8) |
 * | `PROMPT_TEST` | the prompt-template test bench |
 * | `WORKFLOW_RUN` | a durable or realtime workflow step |
 * | `CONSULTATION` | the clinical paths (summary, STT, NER, realtime lane) |
 */
export const USAGE_TRIGGERS = ['AGENT_INVOCATION', 'AGENT_TEST', 'PROMPT_TEST', 'WORKFLOW_RUN', 'CONSULTATION'] as const;

export type UsageTrigger = (typeof USAGE_TRIGGERS)[number];

/**
 * `guardrail` — the SCREENING DISPOSITION of the call this row bills (OD-R).
 *
 * `screened` = the guard ran. Since the guardrail opt-out (OD-1) and the
 * platform kill switch (OD-4) were retired every NEW row says `screened`;
 * `opted_out` and `platform_off` stay in the vocabulary only so rows written
 * before the retirement (and a harness report still in flight) keep validating.
 */
export const GUARDRAIL_DISPOSITIONS = ['screened', 'opted_out', 'platform_off'] as const;

export type GuardrailDisposition = (typeof GUARDRAIL_DISPOSITIONS)[number];

/**
 * `device` — WHICH DEVICE the request occupied (TASK-959 §3.1).
 *
 * This is the one attribute that DECIDES A UNIT rather than describing a row:
 * `cuda`/`mps` make the occupancy seconds a `GPU_SECOND`, `cpu` makes them a
 * `CPU_SECOND`, and the two are priced an order of magnitude apart. A fourth
 * spelling would therefore not fork a dashboard facet — it would fork the
 * price — which is why membership is ENFORCED below rather than merely shaped.
 *
 * Device is a DEPLOYMENT property, not a per-request discovery: STT and NLP
 * report the device their loaded model sits on, TTS reports its settings value,
 * and the LLM engines are answered by the `metering.compute.deviceByProvider`
 * descriptor. `open-to-default` there resolves an unlisted provider to `cpu` —
 * the cheaper unit, never nothing.
 */
export const COMPUTE_DEVICES = ['cuda', 'mps', 'cpu'] as const;

export type ComputeDevice = (typeof COMPUTE_DEVICES)[number];

/**
 * `leg` — WHICH ATTEMPT of a fallback chain this row belongs to (TASK-959 §6.2).
 *
 * A chain that falls back spends money twice: the failed candidate cost the
 * platform CPU time and network bytes, and the candidate that answered cost
 * whatever it cost. Both are rows sharing a `requestId`, and without this
 * dimension they are indistinguishable — a support answer to "why did this one
 * summary cost twice" would have to be reconstructed from timestamps.
 *
 * `failed` is deliberately a LEG and not a status: a failed attempt produces a
 * real `CPU_SECOND` row with zero tokens, so it is metered usage, not an error
 * record.
 *
 * `tenant-default` and `platform-default` (TASK-1150 AC-28) name the task default
 * that answered, so a bill can say the agent's own models did not serve.
 */
export const USAGE_LEGS = ['primary', 'fallback', 'failed', 'tenant-default', 'platform-default'] as const;

export type UsageLeg = (typeof USAGE_LEGS)[number];

/**
 * `storageClass` — WHICH POOL the snapshotted bytes were held in (TASK-959 §5.2).
 *
 * `media` = per-tenant MinIO objects (`SUM(Media.size)`); `text` = the encrypted
 * Postgres columns (`SUM(pg_column_size(...))` over the nine tenant-scoped
 * tables); `claim-check` = offloaded harness payloads (`payloadRef.size` +
 * `resultRef.sizeBytes`). They are one unit (`STORAGE_GB_DAY`) on one
 * operation, split by this dimension, because a tenant asking "what am I paying
 * to store" needs the three answered separately while the invoice sums them.
 */
export const STORAGE_CLASSES = ['media', 'text', 'claim-check'] as const;

export type StorageClass = (typeof STORAGE_CLASSES)[number];

/**
 * `byteSource` — HOW HONEST the byte count on this row is (TASK-959 §4.2).
 *
 * `wire` = counted at the HTTP transport, so it includes framing and is what
 * the vendor saw. `app` = an application-level proxy (the PCM fed to the Azure
 * Speech SDK, the audio chunks it returned) because that vendor's transport is
 * its own websocket with no layer to hook. Recording WHICH is what lets a later,
 * exact figure arrive without silently changing the meaning of the rows already
 * written — the difference is a compression ratio, not a rounding error.
 */
export const BYTE_SOURCES = ['wire', 'app'] as const;

export type ByteSource = (typeof BYTE_SOURCES)[number];

/**
 * `origin` — WHICH SURFACE asked for this DNA job (TASK-974 §9.2).
 *
 * `trigger` above answers the same question for the inference planes, and this
 * is deliberately NOT a fourth value on it: `trigger` names a PRODUCT ACTIVITY
 * shared across capabilities (an agent invocation, a consultation), whereas
 * these three are the three entry points of ONE plane — a clinician asking for
 * their own profile, a machine submitting a batch, and the monthly rebuild
 * nobody asked for. Widening `trigger` would make every other lane's facet
 * carry a value only DNA can produce.
 *
 * It is a DIMENSION and not a description: "did this tenant's DNA spend come
 * from integrations or from the scheduler" is the first question a doubled bill
 * raises, and `GenerateDnaReportJobPayload.origin` already carries exactly
 * these three.
 */
export const USAGE_ORIGINS = ['generate', 'ingest', 'scheduler'] as const;

export type UsageOrigin = (typeof USAGE_ORIGINS)[number];

/**
 * `credentialClass` — WHICH CLASS OF CREDENTIAL submitted the work (TASK-974 §9.2).
 *
 * The platform's three machine/human classes, spelled as
 * `DnaJobRequestedBy.credentialClass` spells them. It records the SHAPE of the
 * caller, never the caller: a credential id is an opaque id that would pass the
 * shape check and has no business in the billing plane, which is exactly why
 * this key is a closed three-value vocabulary rather than an open id slot.
 */
export const USAGE_CREDENTIAL_CLASSES = ['jwt', 'api-key', 'service-account'] as const;

export type UsageCredentialClass = (typeof USAGE_CREDENTIAL_CLASSES)[number];

/**
 * The keys whose VALUE vocabulary is closed, not merely shaped.
 *
 * The shape check (`ENUM_ISH_VALUE`) is a PHI control — it stops prose. This is
 * a different control: it stops a plausible-looking misspelling from becoming a
 * silent rollup fork. It is applied to the four keys above and NOT to
 * `activityType` (the Temporal activity set is open and owned by the worker),
 * nor to `trigger`/`guardrail`, which predate this mechanism and are pinned by
 * their own tests.
 */
const CLOSED_VOCABULARIES: Readonly<Record<string, readonly string[]>> = {
  device: COMPUTE_DEVICES,
  leg: USAGE_LEGS,
  storageClass: STORAGE_CLASSES,
  byteSource: BYTE_SOURCES,
  // TASK-974 — both closed on arrival rather than pinned by a test later:
  // `ingestion` for `ingest` and `apikey` for `api-key` are the near-misses
  // that would otherwise fork the facet silently.
  origin: USAGE_ORIGINS,
  credentialClass: USAGE_CREDENTIAL_CLASSES,
};

/**
 * The declared keys and their types.
 *
 * | key | why it earns a slot |
 * |----------------|------------------------------------------------------------|
 * | `channelCount` | dual-mic recordings bill 1x (OQ2) but keep the count for repricing |
 * | `engine` | which self-hosted engine served the call (COGS attribution) |
 * | `pipelineId` | a streaming session's runtime key — the resolved ASR agent version (provenance; the name predates TASK-1006) |
 * | `languageMode` | `en` / `ml` / `ml-en` — drives pipeline-tier cost |
 * | `serviceTier` | provider service tier (`batch` is ~50% off at every lab) |
 * | `interrupted` | the abort path emitted this row (fairness + reconciliation) |
 * | `streamKind` | `ws` / `sse` — how the usage was observed |
 * | `cacheTtl` | Anthropic 5m vs 1h cache write (x1.25 vs x2.00) |
 * | `endpointKind` | which API shape the normalizer branched on |
 * | `contextBand` | the price-book context band this row was rated against |
 * | `trigger` | WHICH product activity caused the call ({@link USAGE_TRIGGERS}) |
 * | `guardrail` | the screening disposition ({@link GUARDRAIL_DISPOSITIONS}) |
 * | `device` | which device the request occupied — DECIDES the unit ({@link COMPUTE_DEVICES}) |
 * | `leg` | which attempt of a fallback chain this row bills ({@link USAGE_LEGS}) |
 * | `storageClass` | which storage pool a GB-day row snapshotted ({@link STORAGE_CLASSES}) |
 * | `activityType` | which Temporal activity burned the worker CPU (open set, shape-checked) |
 * | `byteSource` | whether a byte count is the wire or an app-level proxy ({@link BYTE_SOURCES}) |
 * | `nodeId` | WHICH NODE of a workflow graph spent this (open — the author names it) |
 * | `workflowVersionId` | WHICH PUBLISHED VERSION of the definition that node belongs to |
 * | `origin` | WHICH SURFACE asked for a DNA job ({@link USAGE_ORIGINS}) |
 * | `credentialClass` | WHICH CLASS OF CREDENTIAL submitted it ({@link USAGE_CREDENTIAL_CLASSES}) |
 */
export const USAGE_ATTRIBUTE_KEYS = {
  channelCount: 'number',
  engine: 'string',
  pipelineId: 'string',
  languageMode: 'string',
  serviceTier: 'string',
  interrupted: 'boolean',
  streamKind: 'string',
  cacheTtl: 'string',
  endpointKind: 'string',
  contextBand: 'string',
  trigger: 'string',
  guardrail: 'string',
  // TASK-959 §10.2 — compute, network and storage dimensions.
  device: 'string',
  leg: 'string',
  storageClass: 'string',
  activityType: 'string',
  byteSource: 'string',
  // TASK-957 F-8 — node identity on the workflow lane.
  nodeId: 'string',
  workflowVersionId: 'string',
  // TASK-974 §9.2 — the DNA plane's two dimensions.
  origin: 'string',
  credentialClass: 'string',
  // TASK-1100 OD-5 — the capture group (a platform id) a member session's STT row belongs to.
  // `micId` is a device label and is deliberately NOT declared.
  captureGroupId: 'string',
} as const satisfies Record<string, UsageAttributeType>;

/** The typed attribute bag emitters build. */
export interface UsageAttributes {
  channelCount?: number | null;
  engine?: string | null;
  pipelineId?: string | null;
  languageMode?: string | null;
  serviceTier?: string | null;
  interrupted?: boolean | null;
  streamKind?: string | null;
  cacheTtl?: string | null;
  endpointKind?: string | null;
  contextBand?: string | null;
  /** Closed vocabulary — see {@link USAGE_TRIGGERS}. */
  trigger?: UsageTrigger | null;
  /** Closed vocabulary — see {@link GUARDRAIL_DISPOSITIONS}. */
  guardrail?: GuardrailDisposition | null;
  /** Closed vocabulary, ENFORCED — see {@link COMPUTE_DEVICES}. Decides GPU_SECOND vs CPU_SECOND. */
  device?: ComputeDevice | null;
  /** Closed vocabulary, ENFORCED — see {@link USAGE_LEGS}. */
  leg?: UsageLeg | null;
  /** Closed vocabulary, ENFORCED — see {@link STORAGE_CLASSES}. */
  storageClass?: StorageClass | null;
  /** The Temporal activity name that burned this worker CPU. Open set, shape-checked only. */
  activityType?: string | null;
  /** Closed vocabulary, ENFORCED — see {@link BYTE_SOURCES}. */
  byteSource?: ByteSource | null;
  /**
   * WHICH NODE of a workflow graph this row bills (TASK-957 F-8).
   *
   * The interpreter's own `node_id` — an author-chosen key, unique within its
   * definition. Deliberately an OPEN vocabulary: closing it would reject a
   * legitimate graph, and the shape check already keeps prose out.
   */
  nodeId?: string | null;
  /**
   * WHICH PUBLISHED VERSION of the workflow definition that node belongs to
   * (TASK-957 F-8).
   *
   * Without it `nodeId` is ambiguous the moment a definition is republished
   * with the node renamed or re-wired, so the two travel together — and
   * "did version 4 cost more than version 3" becomes a group-by rather than a
   * reconstruction from timestamps.
   */
  workflowVersionId?: string | null;
  /** Closed vocabulary, ENFORCED — see {@link USAGE_ORIGINS}. */
  origin?: UsageOrigin | null;
  /** Closed vocabulary, ENFORCED — see {@link USAGE_CREDENTIAL_CLASSES}. */
  credentialClass?: UsageCredentialClass | null;
  /** TASK-1100 — the capture group a grouped STT member session belongs to. Opaque id. */
  captureGroupId?: string | null;
}

/**
 * Enum-ish / opaque-id string shape.
 *
 * Deliberately excludes whitespace and prose punctuation: `018f3c2a-...`,
 * `ml-en`, `whisper_cpp`, `128k+` and `anthropic.messages` all pass;
 * `patient reports chest pain` does not. `+` is admitted for the context-band
 * spelling the price book already uses.
 */
const ENUM_ISH_VALUE = /^[A-Za-z0-9][A-Za-z0-9._:+-]{0,63}$/;

/**
 * Validate an attribute bag against the allow-list.
 *
 * @returns EVERY violation found (never short-circuits) so a failing emitter is
 *          fixed in one pass instead of one round trip per bad key.
 *          An empty array means the bag is safe to persist.
 */
export function validateUsageAttributes(attributes: unknown): string[] {
  if (attributes === null || attributes === undefined) return [];

  if (typeof attributes !== 'object' || Array.isArray(attributes)) {
    return ['attributesJson must be a plain object of allow-listed keys'];
  }

  const violations: string[] = [];

  for (const [key, value] of Object.entries(attributes as Record<string, unknown>)) {
    const expectedType = (USAGE_ATTRIBUTE_KEYS as Record<string, UsageAttributeType | undefined>)[key];

    if (!expectedType) {
      violations.push(`attributesJson key "${key}" is not allow-listed (PHI rule — see usage-attributes.ts)`);
      continue;
    }

    // An explicit null is "this dimension does not apply", not free text.
    if (value === null || value === undefined) continue;

    if (typeof value !== expectedType) {
      violations.push(`attributesJson key "${key}" must be a ${expectedType}, received ${describeType(value)}`);
      continue;
    }

    if (expectedType === 'string' && !ENUM_ISH_VALUE.test(value as string)) {
      violations.push(`attributesJson key "${key}" must be an enum-ish value or opaque id (no free text, <= 64 chars)`);
      continue;
    }

    // Closed-vocabulary membership. The message NAMES the permitted values,
    // because the failure this catches is a near-miss (`gpu` for `cuda`) that a
    // "not allowed" message alone would not resolve.
    const vocabulary = CLOSED_VOCABULARIES[key];
    if (vocabulary && !vocabulary.includes(value as string)) {
      violations.push(`attributesJson key "${key}" must be one of: ${vocabulary.join(', ')} (received "${String(value)}")`);
      continue;
    }

    if (expectedType === 'number' && !Number.isSafeInteger(value as number)) {
      violations.push(`attributesJson key "${key}" must be a safe integer, received ${String(value)}`);
    }
  }

  return violations;
}

function describeType(value: unknown): string {
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

/**
 * Merge extra allow-listed dimensions into a batch a builder already produced.
 *
 * The builders map an upstream usage block onto ledger rows; they know nothing
 * about WHY the call happened or how it was screened, and threading a
 * caller-supplied dimension through every builder signature would put the same
 * optional parameter on five functions. So the dimensions the CALLER knows are
 * merged here, in one place all the emitting lanes share.
 *
 * Returns a NEW batch — a caller may legitimately build once and emit twice
 * (the abort path and the completion path converge on one idempotency key), so
 * mutating the input would let the second emission inherit the first's
 * dimensions. A `null` batch (nothing was consumed) passes through as `null`.
 */
export function withUsageAttributes<T extends { common: { attributesJson?: UsageAttributes | null } }>(
  batch: T | null,
  extra: UsageAttributes,
): T | null {
  if (!batch) return null;
  return {
    ...batch,
    common: { ...batch.common, attributesJson: { ...(batch.common.attributesJson ?? {}), ...extra } },
  };
}

/** {@link withUsageAttributes} for the one dimension four lanes stamp. */
export function withUsageTrigger<T extends { common: { attributesJson?: UsageAttributes | null } }>(
  batch: T | null,
  trigger: UsageTrigger,
): T | null {
  return withUsageAttributes(batch, { trigger });
}

// The FROZEN per-service effective-config contract.
//
// This shape is reused verbatim across retention adoption and agentic
// context consumers. Fields may be ADDED; existing fields must not change
// meaning, because the Python pull clients treat an omitted/null field as
// "keep my env/bootstrap value".

import { CONSUMING_DEPLOYABLES, type ConsumingDeployable, type SettingDataType } from '../settings-registry/registry.types';

/**
 * The services the internal route will serve a subset for.
 *
 * This IS `CONSUMING_DEPLOYABLES` — the same list a descriptor names in its
 * `consumedBy`, imported rather than transcribed, so the wire contract and the
 * registry can never disagree about which deployables exist.
 */
export const EFFECTIVE_CONFIG_SERVICES = CONSUMING_DEPLOYABLES;

export type EffectiveConfigServiceName = ConsumingDeployable;

/**
 * Which lane supplied a group's values. Mirrored into each service's `/health`
 * diagnostics block so operators can see per-key whether the control plane or
 * the service's own env is live.
 */
export type EffectiveConfigSource = 'db' | 'env-fallback';

/**
 * One provider-level runtime profile on the wire. TASK-862: sourced from the
 * SYSTEM `AiProviderConnection` row's CEILINGS (`AiRuntimeProfile` is retired);
 * the hyper-parameter fields are kept for wire compatibility and are always null.
 */
export interface EffectiveRuntimeProfile {
  provider: string;
  /** Empty string = the provider-level default row. */
  modelSlug: string;
  temperature: number | null;
  topP: number | null;
  maxTokens: number | null;
  contextLength: number | null;
  maxConcurrent: number | null;
  tpmLimit: number | null;
  rpmLimit: number | null;
  timeoutS: number | null;
  keepAliveSeconds: number | null;
  extraJson: Record<string, unknown> | null;
  source: EffectiveConfigSource;
}

/**
 * Model-cache retention knobs, covering the in-process services that declare
 * them (stt/nlp/harness/tts) plus text, whose `ttlSeconds` is forwarded to
 * server-managed engines rather than a cache.
 *
 * Every field is nullable BY CONTRACT: null/omitted means "the service keeps its
 * own env/bootstrap value". `maxMemoryMb` is stt-only (its historical MB
 * budget).
 *
 * `vramBudgetMb` was here until TASK-872. No client ever parsed it — the field
 * was served to five services and read by none — so it was removed with its
 * five descriptors rather than left as a wire field that looks like a control.
 */
export interface EffectiveRetention {
  ttlSeconds: number | null;
  maxModels: number | null;
  maxMemoryMb: number | null;
  source: EffectiveConfigSource;
}

/** Capacity ceilings. Null on any field ⇒ the service keeps its own default. */
export interface EffectiveConcurrency {
  maxConcurrent: number | null;
  workerConcurrency: number | null;
  streamingMaxConcurrent: number | null;
  /**
   * nlp's OUTBOUND PEER HTTP bound — the `nlp` → `text` delegation behind
   * `/classify/topic` / `/classify/intent`. Deliberately a SEPARATE field from
   * `maxConcurrent` (nlp's local-inference bound): sharing one ceiling between
   * local GPU/CPU inference and an outbound HTTP round-trip to a peer service
   * would let either starve the other. Null ⇒ nlp keeps its own bootstrap value.
   */
  peerCallMaxConcurrent: number | null;
  source: EffectiveConfigSource;
}

/**
 * PHI-redaction knobs (guardrail only). `chunkChars` bounds ONE GLiNER
 * extraction call: the model's cost is super-linear in input length, so an
 * unbounded call over a large corpus exhausts both the caller's HTTP timeout and
 * the worker's memory (measured in Task 6). Null ⇒ guardrail keeps
 * its own built-in bound — never "unbounded".
 */
export interface EffectiveRedaction {
  chunkChars: number | null;
  source: EffectiveConfigSource;
}

/**
 * TEXT's input-moderation posture — the PLATFORM half (text only).
 *
 * Field names are the ones `apps/text` already reads
 * (`core/effective_config.py::external_guardrail` →
 * `core/guardrail_posture.platform_posture`), so this view is a transcription
 * of an existing consumer contract, not a new one.
 *
 * Every field is nullable BY CONTRACT and null means UNRESOLVED — `apps/text`
 * keeps its in-code floor, which IS the retired env default. A control plane
 * with no opinion must never be read as an opinion of "off".
 *
 * `enabled` and `requireMedical` are GONE (OD-4 / OD-5): screening and the medical judge always
 * run. `includeReasoning` appears here as the platform DEFAULT a
 * tenant inherits when it has expressed none of its own. A tenant that HAS an
 * opinion sends it per request as `guardrail_policy` (the PUSH channel) and
 * wins — cardinality decides the channel (D-1), so the tenant's value never
 * travels this platform-scope snapshot.
 *
 * There is deliberately no `failOpen` field: an errored guardrail must never
 * return `allowed: true`, which is a safety invariant rather than a tunable.
 */
export interface EffectiveExternalGuardrail {
  timeoutS: number | null;
  maxRetries: number | null;
  retryBackoffMs: number | null;
  includeReasoning: boolean | null;
  source: EffectiveConfigSource;
}

/**
 * TEXT's platform generation profile (text only) — the LAST fallback before
 * `apps/text`'s in-code `GENERATION_FLOOR`.
 *
 * Applies only to a request that set no value of its own AND for which no
 * Agent parameter (TASK-863) was pushed onto the body; both of those
 * are more specific and still win. Null ⇒ that hyperparameter keeps its floor.
 */
export interface EffectiveGeneration {
  temperature: number | null;
  topP: number | null;
  maxTokens: number | null;
  /** TASK-1001 OD-10 — the platform default `frequency_penalty` (`text.generation.frequencyPenalty`). */
  frequencyPenalty: number | null;
  /** TASK-1001 OD-10 — the platform default `presence_penalty` (`text.generation.presencePenalty`). */
  presencePenalty: number | null;
  source: EffectiveConfigSource;
}

/**
 * ONE resolved registry key on the wire — the GENERIC channel that replaced the
 * hand-shaped, numeric-only groups below.
 *
 * `value` is `unknown` ON PURPOSE. It used to be typed `number | null`, and any
 * non-number was silently replaced by the code default, so a string, boolean,
 * enum, URL, threshold or label taxonomy could not cross the DB→Python boundary
 * at all. `dataType` travels WITH the value so a client can check what it was
 * promised instead of guessing from the runtime type.
 *
 * `value: null` means UNRESOLVED — either the control-plane read failed or the
 * stored value did not match `dataType`. It never means "the default": a client
 * keeps its own bootstrap value, exactly as it does for an omitted group.
 */
export interface EffectiveSetting {
  value: unknown;
  dataType: SettingDataType;
  source: EffectiveConfigSource;
}

/**
 * Where ONE model's weights can be materialised from — the block
 * `apps/harness` already codes against
 * (`models/source_resolver.py`: `modelWeights[<slug>]` → `sourceUri` /
 * `localPath` / `checksum`) and which had no counterpart in this contract at
 * all, so the consumer could only ever take its env branch.
 *
 * Transcribed verbatim from the resolved `AiModel` row. Deliberately NOT
 * scheme-filtered: `sourceUri`'s grammar (`hf:` / `file://` / `s3://`) is
 * interpreted by each service's own `resolve_model_dir`, and re-implementing
 * that dispatch here would give it a second, drifting definition.
 */
export interface EffectiveModelWeight {
  sourceUri: string;
  /** Operator override — highest precedence in every service's resolver. */
  localPath: string | null;
  /** SHA256, when the registry row carries one. */
  checksum: string | null;
}

/** A KV-cache element-type pair; a member absent from the resolved profile is omitted. */
export interface EffectiveLmStudioKvCacheQuant {
  k?: string;
  v?: string;
}

/**
 * TASK-1031 — the platform LM Studio serving defaults (`lmStudio.serving.*`), as the pod
 * applies them to any model without its own `_metadata.serving` opinion.
 */
export interface EffectiveLmStudioServingDefaults {
  contextLength: number;
  /** Decode slots per loaded model — also apps/text's lm-studio concurrency. */
  parallel: number;
  /** GPU index for a model that declares no `gpuSplit` (the summarization role). */
  gpu: number;
  flashAttention: boolean | null;
  kvCacheQuant: EffectiveLmStudioKvCacheQuant | null;
}

/**
 * TASK-1031 — one model LM Studio loads at boot, its profile resolved model -> platform.
 * Exactly one of `gpuSplit` / `gpu` is non-null: a model that declares a placement owns it;
 * one that does not is placed on the platform GPU.
 */
export interface EffectiveLmStudioPreload {
  /** The LM Studio model key (the AiModel row's `sourceUri`) — what the pod loads. */
  slug: string;
  contextLength: number;
  parallel: number;
  flashAttention: boolean | null;
  gpuSplit: { strategy: string; priority?: number[]; disabledGpus?: number[]; customRatio?: number[] } | null;
  gpu: number | null;
  kvCacheQuant: EffectiveLmStudioKvCacheQuant | null;
}

/** Served to `lmstudio` — the boot plan the LM Studio pod applies. */
export interface EffectiveLmStudioServingPlan {
  defaults: EffectiveLmStudioServingDefaults;
  preload: EffectiveLmStudioPreload[];
  /**
   * TASK-1055 wave 3 (G1) — one entry per ENABLED SYSTEM lm-studio model, resolved exactly like
   * `preload`. The agent loads an on-request (`ensure`) model with it instead of LM Studio's own
   * JIT defaults. A row whose profile has coherence problems is left out (warned).
   */
  profiles: EffectiveLmStudioPreload[];
}

/** Served to `text` — the one number its lm-studio lanes (user + judge) are sized by. */
export interface EffectiveLmStudioServingConcurrency {
  parallel: number;
  /**
   * TASK-1062 D-2 A — `lmStudio.serving.liveLaneSlots`, clamped to `[1, parallel]`: the permits text
   * reserves for generations marked `X-Hope-Lane: live`. The user lane keeps `parallel - liveLaneSlots`.
   */
  liveLaneSlots: number;
  /**
   * `lmStudio.serving.liveLaneQueueTimeoutSeconds`: how long text lets a live-marked generation wait
   * for a permit (its reserved live permit, or an idle user-lane permit it borrows) before 503.
   */
  liveLaneQueueTimeoutS: number;
  /**
   * `lmStudio.serving.liveLaneContextTokens`: the estimated prompt tokens the live generations in
   * flight may hold before a live generation stops borrowing idle user-lane permits.
   */
  liveLaneContextTokens: number;
  /**
   * TASK-1069 S2 — `floor(contextLength x lmStudio.serving.finalizeKvBudgetFraction)`: the estimated
   * KV cost (prompt + max_tokens) the user-lane generations in flight may hold. A call that would
   * overflow queues. `liveLaneContextTokens` above is clamped so the two sum within the KV pool.
   */
  finalizeKvBudgetTokens: number;
  /**
   * TASK-1055 wave 3 — the LM Studio residency agent (the gateway's `LMSTUDIO_AGENT_URL`). Text asks
   * it to ensure a model is loaded, with the model's serving profile, before each request. Omitted
   * when the gateway has none.
   */
  agentUrl?: string;
}

/**
 * TASK-1180 (frozen; lane B's Python clients consume it) — the platform log
 * levels, served to EVERY service. Resolved from the same `logLevel` /
 * `logLevels` platform settings the gateway applies through
 * `PlatformKnobsBinder`, so one write moves the whole fleet.
 *
 * Never null: an unresolved or invalid `logLevel` is served as the descriptor
 * default (`info`), and an invalid `logLevels` entry is dropped. A client
 * still validates what it applies.
 */
export interface EffectiveObservability {
  /** One of `trace` `debug` `info` `warn` `error` `fatal`. */
  logLevel: string;
  /** Logger-name prefix → level; longest prefix wins. */
  logLevels: Record<string, string>;
}

export interface EffectiveConfigResponse {
  service: string;
  /** ISO-8601. Lets a client log how stale its cached snapshot is. */
  generatedAt: string;
  runtimeProfiles?: EffectiveRuntimeProfile[];
  retention?: EffectiveRetention;
  concurrency?: EffectiveConcurrency;
  /** Served for guardrail only. */
  redaction?: EffectiveRedaction;
  /** Served for text only — the platform half of the moderation posture. */
  externalGuardrail?: EffectiveExternalGuardrail;
  /** Served for text only — the platform generation profile. */
  generation?: EffectiveGeneration;
  /**
   * Every registry key whose descriptor names this service in `consumedBy`,
   * keyed by its canonical dotted key. THE extension point: a new key appears
   * here the moment its descriptor declares the service, with no change to this
   * contract, the read service, or any defaults map.
   *
   * The groups above are the frozen, pre-existing views of a subset of these
   * same keys, kept verbatim so existing Python clients are unaffected.
   */
  settings?: Record<string, EffectiveSetting>;
  /**
   * Model slug → weight source, for the models this service's `AiRoutingPolicy`
   * rows select. Served only to services that materialise weights in their own
   * process; omitted (never empty) when there are none.
   */
  modelWeights?: Record<string, EffectiveModelWeight>;
  /**
   * TASK-1031 — `lmstudio`: the full boot serving plan; `text`: `{ parallel }` only.
   * Omitted for every other service.
   */
  lmStudioServing?: EffectiveLmStudioServingPlan | EffectiveLmStudioServingConcurrency;
  /** TASK-1180 — served to every service. */
  observability: EffectiveObservability;
}

export const IEffectiveConfigService = Symbol('IEffectiveConfigService');

export interface IEffectiveConfigService {
  /**
   * Resolve one service's subset. Throws `ArgumentInvalidException` (→ 400) for
   * an unrecognised service name.
   *
   * NEVER throws for a control-plane read failure — a cold cache or an
   * unreachable override lane degrades to `env-fallback` with null values, so a
   * degraded control plane leaves services on exactly their env behaviour
   * rather than failing their config pull.
   */
  resolveForService(service: string): Promise<EffectiveConfigResponse>;
}

/**
 * The Agent entity's TASK-TYPED configuration contract (TASK-863 §3.2).
 *
 * An Agent performs exactly one task — `SPEECH_TO_TEXT`, `TEXT_GENERATION`, `TEXT_TO_SPEECH` or
 * `NAMED_ENTITY_RECOGNITION` (TASK-930) — on ONE registered model (plus ordered fallbacks of the same task). Its `parameters` and
 * `instruction` are typed per task, and its `inputSchema` / `outputSchema` default per task so a
 * workflow `core.agent` node (TASK-864), an SDK caller (TASK-865) and the generated OpenAPI all
 * agree on what goes in and what comes out.
 *
 * This module is PURE and shared: the applications layer runs `jsonSchemaValueProblems` from
 * `@arcaai/json-schema-subset` over `AGENT_PARAMETER_SCHEMAS[task]`, and `agentConfigProblems`
 * for what a JSON Schema cannot express; the console's create wizard renders
 * `AGENT_PARAMETER_SCHEMAS[task]` through the same field-descriptor renderer the Studio inspector
 * uses. One definition, three consumers.
 *
 * Reference-only rule: an agent never names an engine, an endpoint or a credential. The model
 * row (`Agent.modelId`) decides engine, format, weights location and provider; every auxiliary
 * model in the ASR spec is a registry SLUG; the credential is the tenant's (or SYSTEM's)
 * `AiProviderConnection(service ← task, provider ← model)` row. `FORBIDDEN_CONFIG_KEYS`
 * applies to the agent's own JSON columns exactly as it applies to a workflow graph.
 *
 * The generation hyper-parameter / tool / guard shapes deliberately MIRROR the `agentic.agent`
 * node's (`node-config-schemas.ts`); they are duplicated here rather than exported from that
 * file because the node catalogue is being replaced by `core.*` (TASK-864) and the agent's
 * schema must outlive it.
 */
import {
  AGENT_PROMPT_CONDITION_MAX_DEPTH,
  AGENT_PROMPT_CONDITION_MAX_LENGTH,
  AGENT_PROMPT_FRAGMENT_KEY_PATTERN,
  AGENT_PROMPT_FRAGMENT_MAX,
  conditionNestingDepth,
} from './agent-instruction';
import { FORBIDDEN_CONFIG_KEYS, hyperparameterCapabilityProblems, type ProviderGenerationCapabilities } from './agentic-contract';
import { canonicalJson } from './canonical-json';
import { expressionProblems } from './expressions';
import type { NodeConfigSchema } from './node-config-schemas';

// =============================================================================================
// Task taxonomy
// =============================================================================================

export const AGENT_TASKS = Object.freeze(['SPEECH_TO_TEXT', 'TEXT_GENERATION', 'TEXT_TO_SPEECH', 'NAMED_ENTITY_RECOGNITION'] as const);
export type AgentTask = (typeof AGENT_TASKS)[number];

/**
 * The `AiProviderConnection.service` an agent's credential resolves under, per task.
 *
 * `null` for `NAMED_ENTITY_RECOGNITION` (TASK-930): token classification is served by
 * `apps/nlp` from platform-hosted weights, and `AiProviderConnection.service` has exactly three
 * members (`stt` / `llm` / `tts`). A NER agent therefore has no BYO credential tier — it is
 * always `platform-self-host`, and a resolver must SKIP the override lookup rather than invent a
 * service for it. `MODEL_TASK_TYPE_SERVICE[TOKEN_CLASSIFICATION]` is `null` for the same reason.
 */
export const AGENT_TASK_SERVICE: Readonly<Record<AgentTask, 'stt' | 'llm' | 'tts' | null>> = Object.freeze({
  SPEECH_TO_TEXT: 'stt',
  TEXT_GENERATION: 'llm',
  TEXT_TO_SPEECH: 'tts',
  NAMED_ENTITY_RECOGNITION: null,
});

/** The registry `AiModel.taskType` a model must carry to back an agent of each task. */
export const AGENT_TASK_MODEL_TASK_TYPE: Readonly<Record<AgentTask, string>> = Object.freeze({
  SPEECH_TO_TEXT: 'AUTOMATIC_SPEECH_RECOGNITION',
  TEXT_GENERATION: 'TEXT_GENERATION',
  TEXT_TO_SPEECH: 'TEXT_TO_SPEECH',
  NAMED_ENTITY_RECOGNITION: 'TOKEN_CLASSIFICATION',
});

/**
 * TASK-890 §3.3 — a dotted run-scope path, the SAME shape the template grammar's `path` accepts
 * (`ident ( "." ident )*`). Kept as a string literal so it can sit in a JSON Schema `pattern`
 * and be read by `agentConfigProblems` from one place — a binding whose path the renderer could
 * never parse is a defect at authoring time, not a surprise at render time.
 */
export const PROMPT_VARIABLE_PATH_PATTERN = '^[A-Za-z_][A-Za-z0-9_]*(\\.[A-Za-z_][A-Za-z0-9_]*)*$';

// TASK-983 OD-6 — `AgentProtocol` / `AGENT_PROTOCOLS` (TASK-863 §3.5) REMOVED. It was a static
// per-task table (`SPEECH_TO_TEXT: ['http','socket']`, …) that nothing ever enforced: no gateway
// dispatch path, no `stt-ws.gateway.ts` check, read it. The one real mode refusal (`?mode=stream`
// on a NAMED_ENTITY_RECOGNITION agent → 400 `MODE_UNSUPPORTED`) is hand-written in
// `AgentController.invokeNer`. See `docs/operations/deprecation-register.md` §SDK.

export function isAgentTask(value: unknown): value is AgentTask {
  return typeof value === 'string' && (AGENT_TASKS as readonly string[]).includes(value);
}

// =============================================================================================
// Shared property shapes
// =============================================================================================

/** A registry model reference — always a SLUG, resolved through the tenant → SYSTEM cascade. */
const MODEL_SLUG_PROPERTY = Object.freeze({
  type: 'string',
  minLength: 1,
  maxLength: 128,
  pattern: '^[a-z0-9][a-z0-9._-]{0,127}$',
  description: 'A registry `AiModel.slug` REFERENCE (filtered by task type). Never an engine name, an endpoint or a credential.',
});

const ROW_ID_PROPERTY = Object.freeze({ type: 'string', minLength: 1, maxLength: 64 });

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const GENERATION_PROPERTY: NodeConfigSchema = Object.freeze({
  type: 'object',
  additionalProperties: false,
  properties: Object.freeze({
    temperature: Object.freeze({ type: 'number', minimum: 0, maximum: 2 }),
    maxTokens: Object.freeze({ type: 'integer', minimum: 1, maximum: 1048576 }),
    topP: Object.freeze({ type: 'number', minimum: 0, maximum: 1 }),
    frequencyPenalty: Object.freeze({
      type: 'number',
      minimum: -2,
      maximum: 2,
      description: 'Capability-gated: refused at publish when the bound provider configuration does not declare support for it.',
    }),
    presencePenalty: Object.freeze({
      type: 'number',
      minimum: -2,
      maximum: 2,
      description: 'Capability-gated: refused at publish when the bound provider configuration does not declare support for it.',
    }),
    stopSequences: Object.freeze({ type: 'array', maxItems: 8, items: Object.freeze({ type: 'string', minLength: 1, maxLength: 128 }) }),
    seed: Object.freeze({ type: 'integer', minimum: 0, maximum: 2147483647 }),
    // TASK-891 C1 (OD-4) — the agent's REASONING posture. `enabled: false` reaches the
    // engine as `reasoning_effort: 'minimal'` (its own off switch), never as silence.
    // Measured on gemma-4-e2b-it-qat 2026-09-07: unset -> 5168ms / 184 reasoning tokens;
    // 'minimal' -> 1237ms / 30. `low` behaves like unset, so on this engine the dial is
    // effectively binary — do not read the four values as a gradient.
    reasoning: Object.freeze({
      type: 'object',
      additionalProperties: false,
      required: Object.freeze(['enabled']),
      properties: Object.freeze({
        enabled: Object.freeze({ type: 'boolean' }),
        effort: Object.freeze({ type: 'string', enum: Object.freeze(['minimal', 'low', 'medium', 'high']) }),
      }),
      description:
        "Whether the engine is asked to reason, and how hard. Travels as `GenerateRequest.reasoning` and is rendered into each engine's own parameter; an engine with no off-switch records the posture rather than enforcing it.",
    }),
  }),
  description: 'Generation hyper-parameters. Every key is capability-gated against the bound provider configuration — never silently dropped.',
});

/** Guardrail POLICY keys (resolved per tenant by `apps/guardrail`); TASK-864 compiles them into `core.classify` / `core.action(guard.*)` nodes around the agent. */
const GUARD_POLICY_LIST = Object.freeze({
  type: 'array',
  maxItems: 8,
  items: Object.freeze({ type: 'string', minLength: 1, maxLength: 64, pattern: '^[a-z0-9_.-]{1,64}$' }),
});

const GUARDS_PROPERTY: NodeConfigSchema = Object.freeze({
  type: 'object',
  additionalProperties: false,
  properties: Object.freeze({
    input: GUARD_POLICY_LIST,
    output: GUARD_POLICY_LIST,
  }),
  description: 'Guardrail policy keys applied to this agent`s input / output. References, never thresholds or model ids.',
});

const TENANT_IO_SCHEMA_PROPERTY: NodeConfigSchema = Object.freeze({
  type: 'object',
  description: 'A tenant-defined JSON Schema (authorable subset) describing the payload crossing this boundary.',
});

/** Tool bindings — `(mcpServerId, toolName)` references and NOTHING else; the row carries `baseUrl`/`authRef`/allowlist. */
export const AGENT_TOOLS_SCHEMA: NodeConfigSchema = Object.freeze({
  type: 'array',
  maxItems: 32,
  items: Object.freeze({
    type: 'object',
    additionalProperties: false,
    required: Object.freeze(['mcpServerId', 'toolName']),
    properties: Object.freeze({
      mcpServerId: ROW_ID_PROPERTY,
      toolName: Object.freeze({ type: 'string', minLength: 1, maxLength: 128, pattern: '^[A-Za-z0-9_.:-]{1,128}$' }),
    }),
  }),
  description: 'Tools this agent may call, as (server, tool) REFERENCES. TEXT_GENERATION only.',
});

/**
 * TASK-876 — fallback governance, declared ONCE on the contract.
 *
 * Fallback is a platform HA capability (TASK-870 owner decision #4): every agent falls back on
 * outage, ON by default, to the platform default (the SYSTEM-assigned agent of the same task),
 * metered as platform-funded; the toggle is per agent node. These two defaults used to be
 * re-typed as literals by each runtime builder — TASK-880 finished that: the ASR builder's own
 * copy is gone and `build-resolved-asr-spec.ts` re-exports THIS declaration under this name.
 */
export const AGENT_FALLBACK_DEFAULTS = Object.freeze({ autoSwitch: true, switchAfterConsecutiveFailures: 2 });

export interface AgentFallbackGovernance {
  /** Another agent of the SAME task (lineage slug) to switch to; `null` ⇒ the agent's own model chain, then the platform default. */
  readonly agentSlug: string | null;
  readonly autoSwitch: boolean;
}

/**
 * The `parameters.fallback` block with the declared defaults applied. Tolerant: a malformed
 * block reads as the defaults — the JSON Schema is where a bad shape is refused, and a runtime
 * that threw here would fail a consultation over a field the validator already screened.
 */
export function readAgentFallbackGovernance(parameters: unknown): AgentFallbackGovernance {
  const block = isPlainObject(parameters) && isPlainObject(parameters.fallback) ? parameters.fallback : {};
  const slug = block.agentSlug;
  return {
    agentSlug: typeof slug === 'string' && slug.length > 0 ? slug : null,
    autoSwitch: typeof block.autoSwitch === 'boolean' ? block.autoSwitch : AGENT_FALLBACK_DEFAULTS.autoSwitch,
  };
}

/**
 * The fallback block for one task.
 *
 * `switchAfterConsecutiveFailures` is declared for SPEECH_TO_TEXT ONLY, and that asymmetry is
 * deliberate. A threshold needs a runtime that COUNTS across calls, which is what
 * `stt/streaming/session_manager.py` is — it holds a session and switches after N consecutive
 * failures. Both TEXT lanes are per-call: the live flush and the `core.agent` / `generate`
 * activities switch on the FIRST failure of the call they are in and keep no cross-call state, so
 * a TEXT threshold would be a tenant-settable, schema-validated knob with no reader at all.
 * Owner rule: no dead knobs. If a session-scoped text runtime ever appears, reinstate it here
 * together with its reader.
 */
function fallbackProperty(task: AgentTask): NodeConfigSchema {
  const threshold =
    task === 'SPEECH_TO_TEXT'
      ? {
          switchAfterConsecutiveFailures: Object.freeze({
            type: 'integer',
            minimum: 1,
            maximum: 20,
            default: AGENT_FALLBACK_DEFAULTS.switchAfterConsecutiveFailures,
          }),
        }
      : {};
  return Object.freeze({
    type: 'object',
    additionalProperties: false,
    properties: Object.freeze({
      agentSlug: Object.freeze({
        type: 'string',
        minLength: 2,
        maxLength: 80,
        pattern: '^[a-z0-9][a-z0-9-]{1,79}$',
        description: `Another ${task} agent (lineage slug) to switch to. Absent ⇒ this agent\`s own model fallback chain, then the platform default.`,
      }),
      autoSwitch: Object.freeze({
        type: 'boolean',
        default: AGENT_FALLBACK_DEFAULTS.autoSwitch,
        description: 'The per-agent HA toggle: switch to the fallback chain on primary failure. ON by default (platform HA capability).',
      }),
      ...threshold,
    }),
    description:
      'Fallback governance. Where the chain leads is a REFERENCE (an agent slug) or the agent`s own model chain; the platform default always terminates it.',
  });
}

/**
 * TASK-1183 — a note-writing agent's opinion on its note's fact ledger and inline citations.
 * Each switch is three-valued: `on` / `off` decide, `inherit` (or absent) defers to the next
 * layer. Order (OD-1, OD-4): governing workflow → THIS agent → tenant → SYSTEM → on. Read from every
 * `core.agent` of the governing workflow, any `off` winning (OD-6, 2026-11-24, replaces OD-2's
 * finalizer-only rule); a `follow-active` step reads the agent's active version (OD-7).
 */
export type AgentNoteSwitch = 'on' | 'off' | 'inherit';

export interface AgentNoteOutput {
  readonly factLedger: AgentNoteSwitch;
  readonly citations: AgentNoteSwitch;
}

export const AGENT_NOTE_SWITCHES: readonly AgentNoteSwitch[] = Object.freeze(['inherit', 'on', 'off']);

const noteSwitchProperty = (description: string): NodeConfigSchema =>
  Object.freeze({ type: 'string', enum: AGENT_NOTE_SWITCHES, default: 'inherit', description });

const NOTE_OUTPUT_PROPERTY: NodeConfigSchema = Object.freeze({
  type: 'object',
  additionalProperties: false,
  properties: Object.freeze({
    factLedger: noteSwitchProperty(
      'TASK-1183 — build a fact ledger for the consultations whose note this agent writes. `inherit` defers to the tenant / platform setting; a workflow`s own `factLedger.mode` still wins.',
    ),
    citations: noteSwitchProperty(
      'TASK-1183 — keep inline source citations such as [S9 E1] in the stored note. `off` removes them when the note is stored; the checks still run on the cited draft. `inherit` defers to the tenant / platform setting.',
    ),
  }),
  description: 'TASK-1183 — note output switches, read for every consultation whose governing workflow uses this agent; an `off` on any of the workflow`s agents wins.',
});

/** The `parameters.note` block, tolerant: anything unreadable is `inherit` (the schema refuses bad shapes on write). */
export function readAgentNoteOutput(parameters: unknown): AgentNoteOutput {
  const block = isPlainObject(parameters) && isPlainObject(parameters.note) ? parameters.note : {};
  const read = (value: unknown): AgentNoteSwitch => (value === 'on' || value === 'off' ? value : 'inherit');
  return { factLedger: read(block.factLedger), citations: read(block.citations) };
}

// =============================================================================================
// Parameter schemas per task (§3.2)
// =============================================================================================

const TEXT_GENERATION_PARAMETERS: NodeConfigSchema = Object.freeze({
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://arcaai.dev/hope/agents/TEXT_GENERATION.parameters.schema.json',
  title: 'TEXT_GENERATION agent parameters',
  type: 'object',
  additionalProperties: false,
  properties: Object.freeze({
    generation: GENERATION_PROPERTY,
    responseFormat: Object.freeze({ type: 'string', enum: Object.freeze(['text', 'json', 'json_schema']), default: 'text' }),
    responseSchema: TENANT_IO_SCHEMA_PROPERTY,
    memory: Object.freeze({
      type: 'string',
      enum: Object.freeze(['none', 'conversation']),
      default: 'none',
      description: 'Conversation memory is DEFERRED (open question 3): day-1 runtimes accept only `none`.',
    }),
    guards: GUARDS_PROPERTY,
    fallback: fallbackProperty('TEXT_GENERATION'),
    // TASK-1036 OD-7 — the DNA switch moves from the `core.agent` NODE onto the AGENT. DNA always
    // resolves the clinician's LATEST report at run time (W3): there is no version to pin, so the
    // block is one switch and nothing else. The node-level `dna` block stays as a per-node
    // override for one release (deprecation register), then retires.
    dna: Object.freeze({
      type: 'object',
      additionalProperties: false,
      required: Object.freeze(['enabled']),
      properties: Object.freeze({
        enabled: Object.freeze({
          type: 'boolean',
          description:
            "Apply the clinician's DNA writing style and redaction rules to this agent's output. Always the clinician's latest report (W3); the clinician's own opt-out still vetoes it.",
        }),
      }),
      description: "TASK-1036 OD-7 — the agent-level DNA switch. Resolves the clinician's latest DNA report at run time; never pinned.",
    }),
    note: NOTE_OUTPUT_PROPERTY,
  }),
});

/**
 * TASK-985 (QW-8/QW-9) — the whisper.cpp decode extras an agent may set, declared ONCE
 * and spread into both the flat `decoding` block and the two per-pass blocks.
 *
 * `entropyThreshold` is a DISTINCT knob from `compressionRatioThreshold` and must never be
 * aliased onto it: they share the default 2.4 and pywhispercpp's own schema calls one
 * "similar to" the other, but they measure different quantities on different scales and
 * compare in OPPOSITE directions (gzip ratio rejects ABOVE, token entropy rejects BELOW).
 */
const ASR_DECODE_EXTRA_PROPERTIES = Object.freeze({
  entropyThreshold: Object.freeze({
    type: 'number',
    minimum: 0,
    maximum: 10,
    description:
      'TASK-985 — whisper.cpp `entropy_thold`: the token-distribution entropy BELOW which a decode is treated as degenerate. NOT the same quantity as `compressionRatioThreshold` (opposite direction, different scale) — set the one your engine honours. Optional; unset ⇒ the assigned model`s profile, then the engine default (2.4).',
  }),
  singleSegment: Object.freeze({
    type: 'boolean',
    description:
      'TASK-985 — whisper.cpp `single_segment`: force one segment out of one decode. Upstream`s own streaming advice for an in-flight utterance. Optional.',
  }),
  suppressBlank: Object.freeze({ type: 'boolean', description: 'TASK-985 — whisper.cpp `suppress_blank`. Optional; engine default true.' }),
  suppressNonSpeechTokens: Object.freeze({
    type: 'boolean',
    description: 'TASK-985 — whisper.cpp `suppress_nst`: drop `[music]`/`(laughter)`-class emissions. Optional; engine default false.',
  }),
  maxTokens: Object.freeze({
    type: 'integer',
    minimum: 0,
    maximum: 224,
    description:
      'TASK-985 — whisper.cpp `max_tokens`: bound a runaway repetition loop AT the decoder instead of collapsing it afterwards. `0` = no limit; upstream`s streaming example ships 32. Optional.',
  }),
  audioCtx: Object.freeze({
    type: 'integer',
    minimum: 0,
    maximum: 1500,
    description:
      'TASK-985 — whisper.cpp `audio_ctx`: encoder context frames. `0` = the full trained 1500, which is what upstream`s streaming example ships; truncating below the trained context is a documented cause of endless repetition, so treat any reduction as a measured arm. Optional.',
  }),
});

/**
 * TASK-985 (QW-8) — `decoding.partial` / `decoding.final`: the subset of the flat block a
 * pass may narrow.
 *
 * A strict subset on purpose. `conditionOnPrevTokens`, `noRepeatNgramSize`,
 * `prevTextContextWords` and `compressionRatioThreshold` are session- or engine-level
 * policy rather than per-call kwargs, so narrowing them per pass would promise something
 * no decoder can deliver.
 */
const ASR_DECODE_PASS_PROPERTY = (pass: 'partial' | 'final'): NodeConfigSchema =>
  Object.freeze({
    type: 'object',
    additionalProperties: false,
    description:
      pass === 'partial'
        ? 'TASK-985 — decode overrides for the PARTIAL pass (the in-flight re-decode of an open utterance). Narrows the flat `decoding` block above; anything unset here falls through to it, then to the engine default.'
        : 'TASK-985 — decode overrides for the FINAL (committing) pass. Narrows the flat `decoding` block above; anything unset here falls through to it, then to the engine default.',
    properties: Object.freeze({
      beamSize: Object.freeze({ type: 'integer', minimum: 1, maximum: 10 }),
      temperature: Object.freeze({ type: 'number', minimum: 0, maximum: 1 }),
      logprobThreshold: Object.freeze({ type: 'number', minimum: -10, maximum: 0 }),
      ...ASR_DECODE_EXTRA_PROPERTIES,
      noSpeechThreshold: Object.freeze({ type: 'number', minimum: 0, maximum: 1 }),
    }),
  });

const SPEECH_TO_TEXT_PARAMETERS: NodeConfigSchema = Object.freeze({
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://arcaai.dev/hope/agents/SPEECH_TO_TEXT.parameters.schema.json',
  title: 'SPEECH_TO_TEXT agent parameters — the ASR spec of TASK-861 §3.2 (the primary ASR model is `Agent.modelId`)',
  type: 'object',
  additionalProperties: false,
  properties: Object.freeze({
    audioFrontEnd: Object.freeze({
      type: 'object',
      additionalProperties: false,
      properties: Object.freeze({
        vad: Object.freeze({
          type: 'object',
          additionalProperties: false,
          properties: Object.freeze({
            // TASK-977 (owner decision D-1) — VAD segmentation is OFF until an admin turns it
            // on. It used to be the literal `true` in `buildResolvedAsrSpec`, which made a
            // model the platform picked run on every tenant that never asked for it; model
            // SELECTION fails closed (rule 09 §Configuration Tiers), and so does stage
            // selection. Enabled with no `VOICE_ACTIVITY_DETECTION` model bound is refused
            // (409 `ASR_AGENT_VAD_MODEL_MISSING`) rather than silently resolved from a cache.
            enabled: Object.freeze({ type: 'boolean', default: false }),
            modelSlug: Object.freeze({
              ...MODEL_SLUG_PROPERTY,
              // TASK-977 follow-up — the same `modelTaskType` annotation as
              // `diarization.embeddingModelSlug` (TASK-887): an editor picks from the tenant's
              // `VOICE_ACTIVITY_DETECTION` catalogue instead of typing a slug.
              modelTaskType: 'VOICE_ACTIVITY_DETECTION',
              description:
                'Registry slug of a `VOICE_ACTIVITY_DETECTION` model — the Silero weights the stage loads. Required when `vad.enabled` is true; the gateway refuses the agent with 409 `ASR_AGENT_VAD_MODEL_MISSING` otherwise.',
            }),
            threshold: Object.freeze({ type: 'number', minimum: 0, maximum: 1 }),
            minSpeechMs: Object.freeze({ type: 'integer', minimum: 0, maximum: 10000 }),
            minSilenceMs: Object.freeze({ type: 'integer', minimum: 0, maximum: 10000 }),
            speechPadMs: Object.freeze({
              type: 'integer',
              minimum: 0,
              maximum: 5000,
              description:
                'TASK-880 — padding applied to BOTH ends of a detected segment, ms. Replaces the platform key `stt.vad.speechPadMs`: how much lead-in and tail a clinic wants around speech is a tuning choice like the three above it, not a property of the box. Optional; the runtime keeps its own default when absent.',
            }),
          }),
        }),
        denoise: Object.freeze({
          type: 'object',
          additionalProperties: false,
          properties: Object.freeze({
            // TASK-977 (owner decision D-2) — enablement is DECLARED. It used to be derived
            // from model binding (`models.denoise ? 'medium' : 'off'`), so attaching a row to
            // inspect it switched noise suppression on for every session. `enabled` and
            // `level` are kept consistent by the resolver: off ⇔ `level: 'off'`, and an
            // enabled stage with no level runs at `medium`.
            enabled: Object.freeze({ type: 'boolean', default: false }),
            modelSlug: Object.freeze({
              ...MODEL_SLUG_PROPERTY,
              // TASK-977 follow-up — the same `modelTaskType` annotation as
              // `diarization.embeddingModelSlug` (TASK-887): an editor picks from the tenant's
              // `AUDIO_TO_AUDIO` catalogue instead of typing a slug.
              modelTaskType: 'AUDIO_TO_AUDIO',
              description:
                'Registry slug of an `AUDIO_TO_AUDIO` model — selects the noise-suppression ENGINE (the `rnnoise` row runs RNNoise, the `deepfilternet3` row runs DeepFilterNet3). Optional; when unbound an enabled stage runs RNNoise.',
            }),
            level: Object.freeze({ type: 'string', enum: Object.freeze(['off', 'low', 'medium', 'high']) }),
          }),
        }),
        // TASK-887 (owner decision, target model item 8) — diarization is a DECLARED agent
        // option, OFF by default. The agent names the speaker-embedding model, and that model
        // IS the space enrolled `UserVoiceProfile` rows live in; there is no platform
        // `stt.diarization.hfModelId` behind it any more. With `backend: 'embedding'` and
        // `enabled: true`, `embeddingModelSlug` is REQUIRED in practice —
        // `buildResolvedAsrSpec` refuses the spec (409 `ASR_AGENT_DIARIZATION_MODEL_MISSING`)
        // rather than silently substituting one, because model SELECTION fails closed.
        diarization: Object.freeze({
          type: 'object',
          additionalProperties: false,
          properties: Object.freeze({
            enabled: Object.freeze({ type: 'boolean', default: false }),
            // TASK-980 (owner decision 2026-09-16) — `sortformer` is RETIRED: its checkpoint was a
            // runtime literal no agent could choose, pin or veto, and no deployed image can run it.
            // The key stays (both `extra='forbid'` halves of `ResolvedAsrSpec` require it); only the
            // vocabulary narrows. A stored agent version still declaring `sortformer` is refused at
            // resolution (409 `ASR_AGENT_DIARIZATION_BACKEND_UNSUPPORTED`), never coerced.
            backend: Object.freeze({
              type: 'string',
              enum: Object.freeze(['embedding']),
              default: 'embedding',
              description:
                'Diarization engine. `embedding` is the only supported backend: segments are labelled in the vector space of `embeddingModelSlug`. The `sortformer` backend was retired by TASK-980.',
            }),
            embeddingModelSlug: Object.freeze({
              ...MODEL_SLUG_PROPERTY,
              // `modelTaskType` is an ANNOTATION, not a validation keyword: it tells an editor
              // which registry rows are selectable here so the admin picks from the tenant's
              // `SPEAKER_EMBEDDING` catalogue instead of typing a slug. Unknown keywords are
              // ignored by `jsonSchemaValueProblems`, and it is not a property NAME, so
              // `forbiddenSchemaKeyProblems` does not see it either.
              modelTaskType: 'SPEAKER_EMBEDDING',
              // TASK-991 (owner decision OD-3, 2026-09-19) — PLATFORM-MANAGED. `readOnly` is the
              // standard JSON Schema annotation for "the value is owned by the server, not by the
              // author"; like `modelTaskType` above it is an ANNOTATION, so `jsonSchemaValueProblems`
              // ignores it and a stored value still validates exactly as before.
              //
              // The property is KEPT, deliberately. Deleting it would be wrong twice over: this
              // object is `additionalProperties: false`, so every agent already storing the key
              // would fail validation on its next unrelated edit; and the runtime still resolves
              // the value (`AgentResolverService`'s `embedding` model role, `buildResolvedAsrSpec`).
              // What changes is WHO may write it — enforced on the write path by
              // `platformManagedParameterChanges` (`@arcaai/applications`), and honoured by the
              // console, which renders any `readOnly` model reference disabled.
              readOnly: true,
              description:
                'Registry slug of a `SPEAKER_EMBEDDING` model — the vector space this agent diarizes in AND the space its users enroll their voice profiles in. Required when diarization is enabled with the `embedding` backend. PLATFORM-MANAGED: fixed for every tenant and changed only by a platform administrator on the SYSTEM-tier agent, because every enrolled voice profile is a vector in THIS model’s space — swapping it per tenant raises no error, it just stops diarization ever recognising anyone.',
            }),
            maxSpeakers: Object.freeze({ type: 'integer', minimum: 1, maximum: 16 }),
            matchThreshold: Object.freeze({
              type: 'number',
              minimum: 0,
              maximum: 1,
              default: 0.6,
              description:
                'TASK-887 — cosine floor for attaching an ENROLLED voice profile\u2019s label to a segment, and the cross-sample consistency floor enrollment must clear. Replaces the platform key `stt.voiceProfile.minSimilarity`. Below it the segment is labelled generically (`Speaker N`); a real clinician name is never attached on a weak match. Optional; the runtime keeps its own default when absent.',
            }),
          }),
        }),
        // TASK-977 (owner decision D-5) — NOT stages: these are what makes the audio meet
        // the model's input contract, so they stay ON. The `default` is declared so the
        // console renders the truth (`buildResolvedAsrSpec` has always applied `true` here);
        // an undeclared default left the widget showing "off" for a stage that ran.
        resample: Object.freeze({ type: 'boolean', default: true }),
        normalize: Object.freeze({ type: 'boolean', default: true }),
      }),
    }),
    decoding: Object.freeze({
      type: 'object',
      additionalProperties: false,
      properties: Object.freeze({
        languageMode: Object.freeze({ type: 'string', enum: Object.freeze(['en', 'ml', 'ml-en', 'vi', 'vi-en', 'auto']) }),
        codeSwitching: Object.freeze({ type: 'boolean' }),
        wordTimestamps: Object.freeze({ type: 'boolean' }),
        beamSize: Object.freeze({ type: 'integer', minimum: 1, maximum: 10 }),
        temperature: Object.freeze({ type: 'number', minimum: 0, maximum: 1 }),
        vadFilter: Object.freeze({ type: 'boolean' }),
        chunkLengthSec: Object.freeze({
          type: 'number',
          minimum: 1,
          maximum: 60,
          description: 'TASK-877 (owner decision #9) — batch chunk length in seconds. Optional; the runtime keeps its own default when absent.',
        }),
        strideLengthSec: Object.freeze({
          type: 'array',
          minItems: 2,
          maxItems: 2,
          items: Object.freeze({ type: 'number', minimum: 0, maximum: 30 }),
          description:
            "TASK-877 (owner decision #9) — `[left, right]` overlap in seconds around each chunk. TASK-880 corrected the type: the wire field, `buildResolvedAsrSpec`'s reader and the committed contract fixture have always been a PAIR, so a scalar here made the value an agent could author and the value the runtime consumes different things. Optional.",
        }),
        // TASK-934 (gap G-2, owner decision OD-4) — the six knobs that decided transcription
        // quality from a Python literal in `InferenceConfig`: no wire field, no schema key, no
        // settings descriptor, one number for every agent and every tenant on the box. They are
        // settable at BOTH tiers now — here, and on the assigned model's `_metadata.asr` decode
        // profile — resolved agent → model profile → engine default (OD-3). The ranges below are
        // the literal mirror of `AI_MODEL_ASR_PROFILE_DECODING_RANGES` in `@arcaai/types`: two
        // tiers feeding one engine field must accept exactly the same values.
        noSpeechThreshold: Object.freeze({
          type: 'number',
          minimum: 0,
          maximum: 1,
          description:
            'TASK-934 — above this no-speech probability a decoded segment is discarded. Raise it when the model hallucinates over silence, lower it when quiet speech is dropped. Optional; unset ⇒ the assigned model`s profile, then the engine default (0.6).',
        }),
        compressionRatioThreshold: Object.freeze({
          type: 'number',
          minimum: 1,
          maximum: 10,
          description:
            'TASK-934 — gzip compression ratio above which a decode is treated as looping and retried at a higher temperature. Optional; unset ⇒ the assigned model`s profile, then the engine default (2.4).',
        }),
        logprobThreshold: Object.freeze({
          type: 'number',
          minimum: -10,
          maximum: 0,
          description:
            'TASK-934 — average token log-probability floor below which a decode is retried. Optional; unset ⇒ the assigned model`s profile, then the engine default (-1.0).',
        }),
        conditionOnPrevTokens: Object.freeze({
          type: 'boolean',
          description:
            'TASK-934 — feed the previous window`s tokens to the decoder as context. Improves continuity across windows and is the classic Whisper repetition-loop risk, which is why it is a per-agent (and per-fine-tune) choice. Optional; unset ⇒ the assigned model`s profile, then the engine default (false).',
        }),
        noRepeatNgramSize: Object.freeze({
          type: 'integer',
          minimum: 0,
          maximum: 10,
          description:
            'TASK-934 — block repeats of an n-gram this long within one decode (0 disables). Optional; unset ⇒ the assigned model`s profile, then the engine default (3).',
        }),
        prevTextContextWords: Object.freeze({
          type: 'integer',
          minimum: 0,
          maximum: 200,
          description:
            'TASK-934 — how many words of already-committed text ride as decoder context on the next window. Optional; unset ⇒ the assigned model`s profile, then the engine default (50).',
        }),
        // TASK-985 (QW-8/QW-9) — the whisper.cpp decode extras, at the agent tier. The
        // ranges are the literal mirror of `AI_MODEL_ASR_PROFILE_DECODING_RANGES`
        // (`@arcaai/types`), for the reason the six above are: two tiers feeding one
        // engine kwarg must accept exactly the same values.
        ...ASR_DECODE_EXTRA_PROPERTIES,
        // TASK-985 (QW-8) — per-pass narrowing. A partial re-decodes an OPEN utterance
        // roughly three times a second and a final decodes it once, for the record, so
        // they want different decodes: a partial cheap, bounded and single-segment, a
        // final the full one. Precedence is pass block → the flat block above → the
        // engine default, and an absent member is "no opinion", never "off".
        partial: ASR_DECODE_PASS_PROPERTY('partial'),
        final: ASR_DECODE_PASS_PROPERTY('final'),
      }),
    }),
    postProcessing: Object.freeze({
      type: 'object',
      additionalProperties: false,
      properties: Object.freeze({
        punctuation: Object.freeze({
          type: 'object',
          additionalProperties: false,
          properties: Object.freeze({
            enabled: Object.freeze({ type: 'boolean' }),
            modelSlug: Object.freeze({ ...MODEL_SLUG_PROPERTY, description: 'Registry slug of a `TOKEN_CLASSIFICATION` punctuation model.' }),
          }),
        }),
        disfluency: Object.freeze({ type: 'boolean' }),
        stabilizer: Object.freeze({ type: 'boolean' }),
        merge: Object.freeze({ type: 'boolean' }),
        // TASK-935 (OD-2 a / OD-5 a) — deterministic clinical-vocabulary correction, the
        // SECOND consumer of `instruction.hotwords`. TASK-934 made those terms bias the
        // decoder prompt; three runs proved prompt bias cannot reach a token sequence a
        // fine-tune never learned ("ceftriaxone" decodes as "septrioxone" every time), so
        // the same list also snaps the decoded text. There is deliberately NO `terms` key
        // here: a second list would be free to drift from the one that primes the decoder,
        // and an admin who names a term means it in both places (OD-5 a).
        lexicon: Object.freeze({
          type: 'object',
          additionalProperties: false,
          properties: Object.freeze({
            enabled: Object.freeze({
              type: 'boolean',
              description:
                'TASK-935 — snap decoded words onto `instruction.hotwords` when they agree phonetically and differ by no more than `maxDistance` of their characters. Optional; unset ⇒ ON exactly when the resolved hotword list is non-empty, because a term named for the decoder is a term the clinician expects to read back.',
            }),
            maxDistance: Object.freeze({
              type: 'number',
              minimum: 0.1,
              maximum: 0.5,
              description:
                'TASK-935 — normalised edit distance (`lev / max(len)`) at which a decoded word may be snapped to a configured term. Lower is stricter. Optional; unset ⇒ the engine default (0.34). An exact phonetic match earns twice this, capped at 0.5, so no correction ever rewrites more than half of a word.',
            }),
          }),
          description:
            'TASK-935 — clinical-vocabulary correction over `instruction.hotwords` (one list, two consumers: decoder prompt bias and this stage). It runs after punctuation and disfluency removal, on partials and finals alike, and can only ever produce a term the tenant configured. Optional; unset ⇒ enabled exactly when there are hotwords.',
        }),
      }),
    }),
    streaming: Object.freeze({
      type: 'object',
      additionalProperties: false,
      properties: Object.freeze({
        partialIntervalMs: Object.freeze({ type: 'integer', minimum: 100, maximum: 5000 }),
        // TASK-934 (OD-4) — how much of the live utterance's TAIL is re-decoded for each partial.
        // Distinct from the model row's `maxDecodeWindowSec`, which bounds a FINAL decode and stays
        // model geometry (OD-3): §2.2 measured 31 % garbage partials at a 6 s tail against 0 % at
        // 15 s on the same weights, so the partial window is a streaming-behaviour choice an agent
        // may take. Set here it OVERRIDES the assigned model's `partialWindowSec`.
        partialWindowSec: Object.freeze({
          type: 'number',
          minimum: 1,
          maximum: 30,
          description:
            'TASK-934 — seconds of the live utterance`s tail re-decoded for each partial. Longer settles the language model (fewer garbage partials) at the cost of decode time. Optional; unset ⇒ the assigned model`s `partialWindowSec`, then the runtime default.',
        }),
        endpointing: Object.freeze({ type: 'string', enum: Object.freeze(['fixed', 'semantic']) }),
        maxUtteranceSec: Object.freeze({ type: 'integer', minimum: 1, maximum: 600 }),
        semantic: Object.freeze({
          type: 'object',
          additionalProperties: false,
          properties: Object.freeze({
            modelSlug: Object.freeze({
              ...MODEL_SLUG_PROPERTY,
              description: 'Registry slug of the end-of-utterance model — the `endpointing` role of the resolved ASR spec (TASK-877).',
            }),
            minSilenceMs: Object.freeze({ type: 'integer', minimum: 0, maximum: 10000 }),
            maxSilenceMs: Object.freeze({ type: 'integer', minimum: 0, maximum: 30000 }),
            confidenceThreshold: Object.freeze({ type: 'number', minimum: 0, maximum: 1 }),
            minWords: Object.freeze({ type: 'integer', minimum: 0, maximum: 64 }),
          }),
          description: 'Semantic endpointing tuning (`streaming.endpointing: semantic`). Optional; the runtime keeps its own defaults when absent.',
        }),
      }),
    }),
    fallback: fallbackProperty('SPEECH_TO_TEXT'),
  }),
});

const TEXT_TO_SPEECH_PARAMETERS: NodeConfigSchema = Object.freeze({
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://arcaai.dev/hope/agents/TEXT_TO_SPEECH.parameters.schema.json',
  title: 'TEXT_TO_SPEECH agent parameters',
  type: 'object',
  additionalProperties: false,
  properties: Object.freeze({
    voice: Object.freeze({
      type: 'string',
      minLength: 1,
      maxLength: 128,
      description: 'A voice identifier within the bound model`s catalogue (`AiModel.metaData.voices`).',
    }),
    language: Object.freeze({ type: 'string', minLength: 2, maxLength: 16 }),
    speed: Object.freeze({ type: 'number', minimum: 0.25, maximum: 4 }),
    format: Object.freeze({ type: 'string', enum: Object.freeze(['wav', 'mp3', 'ogg', 'pcm']) }),
    sampleRate: Object.freeze({ type: 'integer', enum: Object.freeze([8000, 16000, 22050, 24000, 44100, 48000]) }),
    ssml: Object.freeze({ type: 'boolean', description: 'Capability-gated: refused at publish unless the bound provider declares SSML support.' }),
    // TASK-879 — the speech path became agent-first, so a TTS agent needs the same HA governance
    // the other two tasks have. `AgentModelFallback` was always task-agnostic; what was missing was
    // a way to SAY it, so an operator could bind a fallback engine and nothing would read it.
    // No `switchAfterConsecutiveFailures`, for the reason `fallbackProperty` records: synthesis is
    // per-request and switches on the first failure, keeping no cross-call state a threshold could
    // count. Owner rule: no dead knobs.
    fallback: fallbackProperty('TEXT_TO_SPEECH'),
  }),
});

/**
 * TASK-876/877 — where the ASR spec references the end-of-utterance model. The agent resolver
 * materialises it as the `endpointing` role once `ResolvedAgentModelRole` (`@arcaai/types`)
 * carries that member; the path itself is contract, so it lives beside the schema.
 */
export const ASR_ENDPOINTING_MODEL_SLUG_PATH: readonly string[] = Object.freeze(['streaming', 'semantic', 'modelSlug']);

/**
 * TASK-930 — the two knobs `apps/nlp`'s `POST /api/v1/classify/tokens` actually acts on.
 *
 * No `model`, no `labels` (that is the INSTRUCTION — what to look for, not how hard to look),
 * and no fallback governance: token classification is a single platform-hosted pass with no
 * provider to fail over to, so a `fallback` block here would be a dead knob.
 */
const NAMED_ENTITY_RECOGNITION_PARAMETERS: NodeConfigSchema = Object.freeze({
  type: 'object',
  additionalProperties: false,
  properties: Object.freeze({
    threshold: Object.freeze({
      type: 'number',
      minimum: 0,
      maximum: 1,
      description: 'Minimum span confidence to emit. Unset = the checkpoint`s own default.',
    }),
    aggregation: Object.freeze({
      type: 'string',
      enum: Object.freeze(['simple', 'first', 'max', 'average']),
      description: 'How sub-token scores are combined into one span score (the token-classification aggregation strategy).',
    }),
  }),
});

// =============================================================================================
// TASK-1036 (W2, OD-11 → W2) — platform-managed parameters and model capabilities
// =============================================================================================

/**
 * The JSON Schema ANNOTATION that marks a parameter leaf as owned by the platform, not the tenant.
 *
 * It generalises TASK-991's `readOnly` lock (`diarization.embeddingModelSlug`): `readOnly` keeps its
 * meaning and its one path, and every OTHER leaf outside {@link TENANT_EDITABLE_PARAMETER_PATHS}
 * now carries this keyword. Like `readOnly` and `modelTaskType` it is an annotation, never a
 * validation keyword: `jsonSchemaValueProblems` ignores it, so every stored value that validated
 * before still validates. WHO may write an annotated path is decided on the write path (403
 * `AGENT_PARAMETER_PLATFORM_MANAGED` for a non-super-admin, applications layer), and the console
 * hides it from tenant admins ("Managed by the platform").
 */
export const PLATFORM_MANAGED_KEYWORD = 'x-platformManaged';

/**
 * The parameter leaves a TENANT may write, per task — everything else is platform-managed.
 *
 * W2: "temperature and max output tokens only, when the provider and model support them" — the
 * two generation knobs — plus the TASK SWITCHES of §8.6, which are not tuning but the agent's
 * shape (ASR: VAD, noise suppression, diarization; Text: structured output and DNA; TTS: voice,
 * speed). The switches stay tenant-editable because locking them would make the §8.6 editor
 * impossible; their tuning (thresholds, model slugs, levels) is platform-managed.
 *
 * Dotted paths relative to `parameters`, in schema order. A path listed here that is not a real
 * leaf is a defect (pinned by test): it would silently lock nothing.
 */
export const TENANT_EDITABLE_PARAMETER_PATHS: Readonly<Record<AgentTask, readonly string[]>> = Object.freeze({
  SPEECH_TO_TEXT: Object.freeze(['audioFrontEnd.vad.enabled', 'audioFrontEnd.denoise.enabled', 'audioFrontEnd.diarization.enabled']),
  // TASK-1069 P-1 (owner decision 2026-10-17) — reasoning is chosen PER AGENT by the tenant admin
  // (off · low · medium · high). Agents are tenant-owned content, so the choice is the tenant's; it
  // is not capability-gated, because "off" is safe on every model.
  TEXT_GENERATION: Object.freeze([
    'generation.temperature',
    'generation.maxTokens',
    'generation.reasoning.enabled',
    'generation.reasoning.effort',
    'responseFormat',
    'responseSchema',
    'dna.enabled',
    // TASK-1183 (issue #104) — the agent's own fact-ledger and citation switches are the tenant admin's.
    'note.factLedger',
    'note.citations',
  ]),
  TEXT_TO_SPEECH: Object.freeze(['voice', 'speed']),
  NAMED_ENTITY_RECOGNITION: Object.freeze([] as string[]),
});

/**
 * What a registry model can do, as `AiModel._metadata.capabilities` declares it (TASK-1036 §3.2,
 * W2, OD-16). The editor reads it to decide which sections EXIST: an unsupported section is
 * hidden, not disabled. Tools and attachments stay hidden until built (OD-16) even when a model
 * declares them.
 *
 * `supportedGenerationParams` uses the `GENERATION_HYPERPARAMETERS` vocabulary (`temperature`,
 * `maxTokens`, …). `reasoning: true` marks a reasoning model, which takes no temperature.
 */
export interface ModelCapabilities {
  readonly supportsTools: boolean;
  readonly supportsVision: boolean;
  readonly supportsAttachments: boolean;
  /** TTS voice identifiers the model offers; empty when it offers none (or is not a TTS model). */
  readonly voices: readonly string[];
  readonly supportedGenerationParams: readonly string[];
  readonly reasoning?: boolean;
}

type CapabilityGate = (capabilities: ModelCapabilities) => boolean;

const listIncludes = (list: unknown, value: string): boolean => Array.isArray(list) && list.includes(value);

/** Editable paths that exist only when the bound model supports them. Absent from this table ⇒ always offered. */
const TENANT_EDITABLE_CAPABILITY_GATES: Readonly<Record<AgentTask, Readonly<Record<string, CapabilityGate>>>> = Object.freeze({
  SPEECH_TO_TEXT: Object.freeze({}),
  TEXT_GENERATION: Object.freeze({
    'generation.temperature': (caps: ModelCapabilities) => listIncludes(caps.supportedGenerationParams, 'temperature') && caps.reasoning !== true,
    'generation.maxTokens': (caps: ModelCapabilities) => listIncludes(caps.supportedGenerationParams, 'maxTokens'),
  }),
  TEXT_TO_SPEECH: Object.freeze({
    voice: (caps: ModelCapabilities) => Array.isArray(caps.voices) && caps.voices.length > 0,
  }),
  NAMED_ENTITY_RECOGNITION: Object.freeze({}),
});

/**
 * Stamp {@link PLATFORM_MANAGED_KEYWORD} on every LEAF (a property schema with no `properties` of
 * its own) whose dotted path is not tenant-editable. Containers are never annotated: whether a
 * container is "managed" is the union of its leaves, and stating it twice invites a disagreement.
 * Returns a frozen COPY — the shared property objects (`MODEL_SLUG_PROPERTY`, the fallback block)
 * are never mutated.
 */
function annotatePlatformManaged(schema: NodeConfigSchema, editable: readonly string[]): NodeConfigSchema {
  const allowed = new Set(editable);
  const walk = (node: Readonly<Record<string, unknown>>, prefix: readonly string[]): Readonly<Record<string, unknown>> => {
    const properties = node.properties;
    if (!isPlainObject(properties)) return node;
    const next: Record<string, unknown> = {};
    for (const [name, child] of Object.entries(properties)) {
      const path = [...prefix, name];
      if (!isPlainObject(child)) {
        next[name] = child;
      } else if (isPlainObject(child.properties)) {
        next[name] = walk(child, path);
      } else {
        next[name] = allowed.has(path.join('.')) ? child : Object.freeze({ ...child, [PLATFORM_MANAGED_KEYWORD]: true });
      }
    }
    return Object.freeze({ ...node, properties: Object.freeze(next) });
  };
  return walk(schema, []);
}

export const AGENT_PARAMETER_SCHEMAS: Readonly<Record<AgentTask, NodeConfigSchema>> = Object.freeze({
  SPEECH_TO_TEXT: annotatePlatformManaged(SPEECH_TO_TEXT_PARAMETERS, TENANT_EDITABLE_PARAMETER_PATHS.SPEECH_TO_TEXT),
  TEXT_GENERATION: annotatePlatformManaged(TEXT_GENERATION_PARAMETERS, TENANT_EDITABLE_PARAMETER_PATHS.TEXT_GENERATION),
  TEXT_TO_SPEECH: annotatePlatformManaged(TEXT_TO_SPEECH_PARAMETERS, TENANT_EDITABLE_PARAMETER_PATHS.TEXT_TO_SPEECH),
  NAMED_ENTITY_RECOGNITION: annotatePlatformManaged(NAMED_ENTITY_RECOGNITION_PARAMETERS, TENANT_EDITABLE_PARAMETER_PATHS.NAMED_ENTITY_RECOGNITION),
});

const PLATFORM_MANAGED_PATHS_CACHE = new Map<AgentTask, readonly string[]>();

/**
 * Dotted parameter paths a tenant may not write for `task`, in schema order: every leaf carrying
 * {@link PLATFORM_MANAGED_KEYWORD}, plus any carrying the older `readOnly` lock (TASK-991). The
 * applications layer's write guard and the console both read THIS list, so the contract stays the
 * one place the rule is stated.
 */
export function platformManagedPaths(task: AgentTask): readonly string[] {
  const cached = PLATFORM_MANAGED_PATHS_CACHE.get(task);
  if (cached) return cached;
  const out: string[] = [];
  const collect = (node: unknown, prefix: readonly string[]): void => {
    if (!isPlainObject(node) || !isPlainObject(node.properties)) return;
    for (const [name, child] of Object.entries(node.properties)) {
      const path = [...prefix, name];
      if (isPlainObject(child) && (child[PLATFORM_MANAGED_KEYWORD] === true || child.readOnly === true)) out.push(path.join('.'));
      collect(child, path);
    }
  };
  collect(AGENT_PARAMETER_SCHEMAS[task], []);
  const frozen = Object.freeze(out);
  PLATFORM_MANAGED_PATHS_CACHE.set(task, frozen);
  return frozen;
}

/**
 * The parameter paths a tenant-facing editor offers for `task` on a model with `capabilities`, in
 * schema order (W2, §8.6). Temperature appears only when the model lists it in
 * `supportedGenerationParams` and is not a reasoning model; max tokens only when listed; the TTS
 * voice picker only when the model declares voices. With `capabilities` unknown, every
 * capability-gated path is withheld — "unknown" never shows a knob the model may refuse.
 */
export function tenantEditableParams(task: AgentTask, capabilities?: ModelCapabilities | null): readonly string[] {
  const gates = TENANT_EDITABLE_CAPABILITY_GATES[task];
  return TENANT_EDITABLE_PARAMETER_PATHS[task].filter((path) => {
    const gate = gates[path];
    if (gate === undefined) return true;
    return capabilities !== undefined && capabilities !== null && gate(capabilities);
  });
}

// =============================================================================================
// Instruction schemas per task (§3.2) — `null` where the task carries none
// =============================================================================================

const EVAL_GATE_PROPERTY: NodeConfigSchema = Object.freeze({
  type: 'object',
  additionalProperties: false,
  properties: Object.freeze({ goldenSetId: ROW_ID_PROPERTY, enabled: Object.freeze({ type: 'boolean' }) }),
});

/**
 * TASK-890 §3.1 / §3.3 (OD-K) — `instruction.variables` is a map of BINDINGS, not of strings.
 *
 * `{ value: "…" }` is a literal; `{ path: "context.patientAge" }` is resolved from the run scope
 * BEFORE the bare-name overlay, which is what makes `{{age}}` and `{{context.patientAge}}` the
 * same value in one template (§3.3). The retired flat-string form is REFUSED rather than read as
 * a literal: a flat string cannot express the path half, so accepting it would silently pin a
 * variable that the author meant to bind to the consultation's context.
 *
 * `agentConfigProblems` repeats this rule with a named message, because a tenant hitting it is
 * mid-migration and "matches none of the `anyOf` branches" does not tell them what to write.
 */
const PROMPT_VARIABLE_BINDINGS_PROPERTY: NodeConfigSchema = Object.freeze({
  type: 'object',
  additionalProperties: Object.freeze({
    anyOf: Object.freeze([
      Object.freeze({
        type: 'object',
        additionalProperties: false,
        required: Object.freeze(['value']),
        properties: Object.freeze({ value: Object.freeze({ type: 'string', maxLength: 4000 }) }),
      }),
      Object.freeze({
        type: 'object',
        additionalProperties: false,
        required: Object.freeze(['path']),
        properties: Object.freeze({
          path: Object.freeze({ type: 'string', minLength: 1, maxLength: 256, pattern: PROMPT_VARIABLE_PATH_PATTERN }),
        }),
      }),
    ]),
    description: 'Exactly one of `value` (a literal) or `path` (a dotted run-scope path). Never a bare string.',
  }),
  description: 'Bindings for the instruction template`s variables, by name.',
});

/**
 * TASK-947 (OD-2) — one fragment of a COMPOSITE instruction: exactly one of `promptTemplateId` /
 * `systemPrompt` (the keyword schema cannot say "exactly one"; `fragmentProblems` does), a pin
 * only beside a template, and an optional CEL `when` over the render scope. Absent `when` means
 * "always included" — and at least one fragment must be that (OD-6).
 */
const PROMPT_FRAGMENT_SCHEMA: NodeConfigSchema = Object.freeze({
  type: 'object',
  additionalProperties: false,
  required: Object.freeze(['key']),
  properties: Object.freeze({
    key: Object.freeze({
      type: 'string',
      pattern: AGENT_PROMPT_FRAGMENT_KEY_PATTERN,
      description: 'Names the fragment in findings, the bench and telemetry. Unique in the list.',
    }),
    promptTemplateId: ROW_ID_PROPERTY,
    promptVersionNumber: Object.freeze({ type: 'integer', minimum: 1 }),
    // TASK-1182 Phase B — how this binding's version moves (`version-policy.ts`).
    promptVersionPolicy: Object.freeze({ type: 'string', enum: Object.freeze(['pinned', 'latest-approved']) }),
    systemPrompt: Object.freeze({ type: 'string', minLength: 1, maxLength: 50000 }),
    when: Object.freeze({
      type: 'string',
      minLength: 1,
      maxLength: AGENT_PROMPT_CONDITION_MAX_LENGTH,
      description:
        'CEL over the render scope (`context.*`, `trigger.*`, `input.*`, `vars.*`, `nodes.*`, bound names). Absent = always included. Guard a possibly-missing field with `has(context.field)`.',
    }),
  }),
});

const PROMPT_FRAGMENTS_PROPERTY: NodeConfigSchema = Object.freeze({
  type: 'array',
  minItems: 1,
  maxItems: AGENT_PROMPT_FRAGMENT_MAX,
  items: PROMPT_FRAGMENT_SCHEMA,
  description: 'Ordered prompt fragments; the selected ones are rendered separately and joined. Exclusive with `promptTemplateId` / `systemPrompt`.',
});

/**
 * TASK-1036 OD-7 / OD-22 / W3 — the document template this agent produces, by SLUG and nothing
 * else. It ALWAYS resolves the latest approved / published version at run time: a document
 * template floats, unlike a prompt, which is pinned. A `versionNumber` here is refused with a
 * message that says so (`agentConfigProblems`), because accepting it silently would promise a pin
 * the runtime does not honour. The slug grammar is the `core.agent` node's
 * `documentTemplateSlug` (portable across tenants, unlike an id); that node field stays as a
 * per-node override for one release.
 */
const DOCUMENT_TEMPLATE_REFERENCE_PROPERTY: NodeConfigSchema = Object.freeze({
  type: 'object',
  additionalProperties: false,
  required: Object.freeze(['slug']),
  properties: Object.freeze({
    slug: Object.freeze({
      type: 'string',
      minLength: 1,
      maxLength: 128,
      description: 'The `DocumentTemplate.slug` whose compiled shape this agent produces, resolved in the REQUEST tenant at run time.',
    }),
  }),
  description: 'Which document layout this agent produces. Always the latest approved / published version (W3, OD-22) — never pinned.',
});

/** Exactly one of `promptTemplateId`, `systemPrompt` or `fragments` (TASK-947) — enforced by `agentConfigProblems`. */
const TEXT_GENERATION_INSTRUCTION: NodeConfigSchema = Object.freeze({
  type: 'object',
  additionalProperties: false,
  properties: Object.freeze({
    promptTemplateId: ROW_ID_PROPERTY,
    promptVersionNumber: Object.freeze({ type: 'integer', minimum: 1 }),
    // TASK-1182 Phase B — how this binding's version moves (`version-policy.ts`).
    promptVersionPolicy: Object.freeze({ type: 'string', enum: Object.freeze(['pinned', 'latest-approved']) }),
    variables: PROMPT_VARIABLE_BINDINGS_PROPERTY,
    systemPrompt: Object.freeze({ type: 'string', minLength: 1, maxLength: 50000 }),
    fragments: PROMPT_FRAGMENTS_PROPERTY,
    evalGate: EVAL_GATE_PROPERTY,
    documentTemplate: DOCUMENT_TEMPLATE_REFERENCE_PROPERTY,
  }),
});

const SPEECH_TO_TEXT_INSTRUCTION: NodeConfigSchema = Object.freeze({
  type: 'object',
  additionalProperties: false,
  properties: Object.freeze({
    initialPrompt: Object.freeze({
      type: 'string',
      maxLength: 1000,
      description:
        'Decoder initial prompt. TASK-985 (N-4): the 1000-CHARACTER cap is a publish-time sanity check, NOT a token bound — Whisper`s decoder window is n_text_ctx/2 = 224 tokens and 1000 characters of Malayalam is several times that, so on the language that actually overflows this number bounds nothing. The real budget is derived from the loaded model at serve time and the carry-forward is evicted from the LEFT so this text survives. When the assigned model row carries `_metadata.asr.initialPrompt`, a value here OVERRIDES it whole — the two are never concatenated.',
    }),
    hotwords: Object.freeze({ type: 'array', maxItems: 64, items: Object.freeze({ type: 'string', minLength: 1, maxLength: 64 }) }),
  }),
});

/**
 * TASK-930 — a NER agent's instruction is its LABEL SET, and nothing else.
 *
 * Zero-shot checkpoints (GLiNER-style) take the list on the wire; fixed-label checkpoints
 * (`medical-ner`) ignore it and emit their own schema. Declaring it either way is deliberate:
 * the agent says what the author is looking for, and the model row decides whether that request
 * is honoured — the same reference-only posture the other three tasks have.
 */
const NAMED_ENTITY_RECOGNITION_INSTRUCTION: NodeConfigSchema = Object.freeze({
  type: 'object',
  additionalProperties: false,
  properties: Object.freeze({
    labels: Object.freeze({
      type: 'array',
      maxItems: 64,
      items: Object.freeze({ type: 'string', minLength: 1, maxLength: 64 }),
      description: 'The entity types to extract. Honoured by zero-shot checkpoints; ignored by fixed-label ones.',
    }),
  }),
});

export const AGENT_INSTRUCTION_SCHEMAS: Readonly<Record<AgentTask, NodeConfigSchema | null>> = Object.freeze({
  SPEECH_TO_TEXT: SPEECH_TO_TEXT_INSTRUCTION,
  TEXT_GENERATION: TEXT_GENERATION_INSTRUCTION,
  TEXT_TO_SPEECH: null,
  NAMED_ENTITY_RECOGNITION: NAMED_ENTITY_RECOGNITION_INSTRUCTION,
});

// =============================================================================================
// Default I/O schemas per task (§3.2)
// =============================================================================================

export interface AgentIoDefaults {
  readonly inputSchema: NodeConfigSchema;
  readonly outputSchema: NodeConfigSchema;
}

/**
 * ONE utterance, and everything needed to tie it back to the AUDIO THAT PRODUCED IT.
 *
 * `start`/`end` are SECONDS ON THE PRODUCER'S OWN CLOCK, zeroed at the start of the capture —
 * which is what every ASR engine reports and what `SegmentResult.start_time` / `end_time` carry
 * (`apps/stt/src/stt/streaming/schemas.py`). On their own they cannot be reconciled with the
 * audio a caller SENT: a client that uploads a file, replays a recording faster than realtime, or
 * reconnects mid-session has a wall clock that ran at a different rate from the producer's. The
 * anchor that makes them absolute is {@link TRANSCRIPT_AUDIO_SYNC_SCHEMA}`.epochMs`, declared on
 * the agent's output beside the segments rather than on each one, because it is a property of the
 * CAPTURE and repeating it per utterance invites two copies that disagree.
 *
 * The rest of the fields are the correlation the realtime wire has always carried and the agent
 * contract used to drop on the floor (`SttTranscriptResult`, `packages/vox-node/src/types/stt.ts`):
 *
 *  - `utteranceIndex` is the PRODUCER's ordinal. A `gloss` (an opt-in English translation of a
 *    final) reuses the index of the utterance it translates, so it is the only key that pairs the
 *    two; array position does not, because a gloss arrives after its final and after any partial.
 *  - `seq` is the GATEWAY's monotonic transcript sequence — a different number with a different
 *    owner, and the one a dropped socket resumes from (`SttResumeRequest.lastSeq`). Both are
 *    declared because collapsing them would make a replayed segment indistinguishable from a
 *    re-transcribed one.
 *  - `receivedAtMs` is when the CONSUMER saw this utterance. `receivedAtMs - (epochMs + end*1000)`
 *    is the end-to-end lag between speech and transcript, which is the only honest way to say
 *    whether a live surface is keeping up; `inferenceMs` is the engine's share of that.
 *  - `charStart`/`charEnd` locate the utterance in the joined transcript text, so a claim grounded
 *    at a character offset resolves to a segment and from there to a timestamp — the same
 *    half-open span `TranscriptSegment.charStart/charEnd` persists.
 *  - `pipelineId` is PER-UTTERANCE provenance, not per-session: a mid-session engine switch
 *    (`provider_switched`) means two utterances of one transcript can come from different engines.
 *
 * Everything but `text`/`start`/`end` is optional, because an engine that does not report a thing
 * must be able to stay silent about it rather than be forced to invent a zero.
 */
const TRANSCRIPT_SEGMENT_SCHEMA: NodeConfigSchema = Object.freeze({
  type: 'object',
  required: Object.freeze(['text', 'start', 'end']),
  properties: Object.freeze({
    text: Object.freeze({ type: 'string' }),
    start: Object.freeze({
      type: 'number',
      minimum: 0,
      description: 'Seconds from the capture start (the producer clock). Absolute only through `audio.epochMs`.',
    }),
    end: Object.freeze({ type: 'number', minimum: 0, description: 'Seconds from the capture start (the producer clock).' }),
    speaker: Object.freeze({ type: 'string' }),
    speakerConfidence: Object.freeze({
      type: 'number',
      minimum: 0,
      maximum: 1,
      description: 'Diarization confidence for `speaker`, when the engine reports one.',
    }),
    isFinal: Object.freeze({ type: 'boolean' }),
    stableChars: Object.freeze({
      type: 'integer',
      minimum: 0,
      description:
        'On a PARTIAL, the committed-prefix length of `text`: characters before it will not be revised. Absent on a final and when the commit policy is off.',
    }),
    utteranceIndex: Object.freeze({
      type: 'integer',
      minimum: 0,
      description: "The PRODUCER's utterance ordinal. A `gloss` reuses the index of the final it translates — the only field that pairs them.",
    }),
    resultType: Object.freeze({
      type: 'string',
      enum: Object.freeze(['segment', 'gloss']),
      description: 'Absent means `segment`. A `gloss` translates the final carrying the same `utteranceIndex`; it is not a second utterance.',
    }),
    seq: Object.freeze({
      type: 'integer',
      minimum: 0,
      description:
        "The GATEWAY's monotonic transcript sequence — what a dropped socket resumes from. Not `utteranceIndex`, and not interchangeable with it.",
    }),
    language: Object.freeze({
      type: 'string',
      description: 'Per-utterance detected language, when the engine detects one. Can differ across a code-switched capture.',
    }),
    charStart: Object.freeze({
      type: 'integer',
      minimum: 0,
      description: 'Half-open [charStart, charEnd) offsets of this utterance in the joined `transcript` text.',
    }),
    charEnd: Object.freeze({ type: 'integer', minimum: 0 }),
    receivedAtMs: Object.freeze({
      type: 'integer',
      minimum: 0,
      description: 'Epoch ms at which the CONSUMER received this utterance. With `audio.epochMs` + `end` it gives the speech-to-transcript lag.',
    }),
    inferenceMs: Object.freeze({ type: 'number', minimum: 0, description: "The engine's own time on this utterance — its share of the lag above." }),
    pipelineId: Object.freeze({
      type: 'string',
      description:
        'The ASR binding that produced THIS utterance. Per-utterance, because a mid-session engine switch splits one transcript across two.',
    }),
    words: Object.freeze({
      type: 'array',
      items: Object.freeze({
        type: 'object',
        required: Object.freeze(['text', 'start', 'end']),
        properties: Object.freeze({
          text: Object.freeze({ type: 'string' }),
          start: Object.freeze({ type: 'number', minimum: 0 }),
          end: Object.freeze({ type: 'number', minimum: 0 }),
          confidence: Object.freeze({ type: 'number', minimum: 0, maximum: 1 }),
        }),
      }),
    }),
  }),
});

/**
 * The CAPTURE this transcript came from — the anchor that makes the segment clock absolute.
 *
 * Declared once on the output rather than repeated on every segment: it describes the audio, not
 * the utterance, and two copies of one anchor is two chances to disagree about where zero is.
 *
 * `epochMs` is the wall clock that `start`/`end` of `0` map to, as observed BY THE CONSUMER when
 * it attached to the capture. That is a deliberately modest claim — it is not the microphone's
 * clock and does not pretend to be — but it is the one number that lets a caller line a transcript
 * up against audio it sent, and it is checkable: `epochMs + end*1000` should never lead a
 * segment's `receivedAtMs`.
 */
const TRANSCRIPT_AUDIO_SYNC_SCHEMA: NodeConfigSchema = Object.freeze({
  type: 'object',
  properties: Object.freeze({
    kind: Object.freeze({
      type: 'string',
      enum: Object.freeze(['artifact', 'stream']),
      description: 'Echoes the `audio.kind` the agent was invoked with.',
    }),
    sessionId: Object.freeze({ type: 'string', description: '`stream`: the realtime STT session the segments were cut from.' }),
    mediaId: Object.freeze({ type: 'string', description: '`artifact`: the uploaded media row.' }),
    sampleRate: Object.freeze({ type: 'integer', minimum: 1, description: 'Hz of the audio actually decoded — not what the caller asked for.' }),
    epochMs: Object.freeze({
      type: 'integer',
      minimum: 0,
      description:
        'Epoch ms that segment time `0` maps to. Absent when the producer could not name one; segment times are then relative and nothing else.',
    }),
  }),
});

export const AGENT_IO_DEFAULTS: Readonly<Record<AgentTask, AgentIoDefaults>> = Object.freeze({
  // TASK-1036 OD-8 — the user turn is `message`; `text` stays accepted as a DEPRECATED alias for
  // one release. At most one of the two, and `message` is OPTIONAL (contract freeze): a body may
  // carry only `variables`. Each `anyOf` branch closes the object over its own spelling, so a body
  // carrying both spellings matches no branch, and an empty body matches none either. Written with `anyOf` +
  // `additionalProperties: false` rather than an undiscriminated `oneOf`, which the authoring gate
  // (`authorableJsonSchemaProblems`) refuses. Read it with `readTextAgentMessage`.
  TEXT_GENERATION: Object.freeze({
    inputSchema: Object.freeze({
      type: 'object',
      additionalProperties: false,
      properties: Object.freeze({
        message: Object.freeze({ type: 'string', minLength: 1, description: 'The user turn / the document to operate on.' }),
        text: Object.freeze({
          type: 'string',
          minLength: 1,
          deprecated: true,
          description: 'DEPRECATED alias of `message` (TASK-1036 OD-8), accepted for one release. Send `message`.',
        }),
        variables: Object.freeze({
          type: 'object',
          additionalProperties: Object.freeze({ type: 'string' }),
          description: 'Prompt-template variables (override the agent`s bound defaults).',
        }),
      }),
      anyOf: Object.freeze([
        Object.freeze({
          required: Object.freeze(['message']),
          additionalProperties: false,
          properties: Object.freeze({ message: Object.freeze({ type: 'string' }), variables: Object.freeze({ type: 'object' }) }),
        }),
        Object.freeze({
          required: Object.freeze(['text']),
          additionalProperties: false,
          properties: Object.freeze({ text: Object.freeze({ type: 'string' }), variables: Object.freeze({ type: 'object' }) }),
        }),
        // Contract freeze: `message` is optional — an agent may run on its prompt variables alone.
        Object.freeze({
          required: Object.freeze(['variables']),
          additionalProperties: false,
          properties: Object.freeze({ variables: Object.freeze({ type: 'object' }) }),
        }),
      ]),
    }),
    outputSchema: Object.freeze({
      type: 'object',
      required: Object.freeze(['text']),
      properties: Object.freeze({ text: Object.freeze({ type: 'string' }) }),
    }),
  }),
  SPEECH_TO_TEXT: Object.freeze({
    inputSchema: Object.freeze({
      type: 'object',
      additionalProperties: false,
      required: Object.freeze(['audio']),
      properties: Object.freeze({
        audio: Object.freeze({
          type: 'object',
          additionalProperties: false,
          required: Object.freeze(['kind']),
          properties: Object.freeze({
            kind: Object.freeze({ type: 'string', enum: Object.freeze(['artifact', 'stream']) }),
            mediaId: Object.freeze({ type: 'string', description: '`artifact`: an uploaded media row.' }),
            sessionId: Object.freeze({ type: 'string', description: '`stream`: a realtime STT session.' }),
          }),
        }),
        language: Object.freeze({ type: 'string', minLength: 2, maxLength: 16 }),
      }),
    }),
    /**
     * `transcript` is the TEXT, and `segments` is the structure over it.
     *
     * It was declared as an array of segments, which no runtime has ever produced and no consumer
     * could have accepted. `transcript` is a REFINED TEXT primitive in the port lattice
     * (`port-model.ts`: "a transcript IS text", and it widens to `text`), it is published on a
     * `transcript`-primitive socket under `outputKey: 'transcript'`, and every node downstream of
     * an ASR agent — NER, the PHI hop, generation — binds it as a string. An array on that socket
     * would have type-checked at publish time (the lattice types the CHANNEL, not the payload) and
     * then read as empty at every consumer.
     *
     * So the array moves to `segments`, on the `data` socket, where the structured half of an
     * agent's output already lives (the NER agent publishes `data: { entities }` the same way).
     * That is additive for a consumer that only ever wanted the words, and it is the first time
     * the per-utterance timing is reachable through the declared contract at all.
     */
    outputSchema: Object.freeze({
      type: 'object',
      required: Object.freeze(['transcript']),
      properties: Object.freeze({
        transcript: Object.freeze({
          type: 'string',
          description: 'The transcript text — the utterances joined in spoken order. What the `transcript` socket carries.',
        }),
        segments: Object.freeze({
          type: 'array',
          items: TRANSCRIPT_SEGMENT_SCHEMA,
          description:
            'Per-utterance timing, speaker and correlation over `transcript`. Published on the `data` socket; empty when the producer reported no segmentation.',
        }),
        audio: TRANSCRIPT_AUDIO_SYNC_SCHEMA,
        language: Object.freeze({
          type: 'string',
          description: 'The capture-level language. A per-utterance one, where it differs, is on the segment.',
        }),
        pipelineId: Object.freeze({
          type: 'string',
          description: "The session's ASR binding. A segment that came from a different one after a mid-session switch says so itself.",
        }),
      }),
    }),
  }),
  TEXT_TO_SPEECH: Object.freeze({
    inputSchema: Object.freeze({
      type: 'object',
      additionalProperties: false,
      properties: Object.freeze({
        text: Object.freeze({ type: 'string', minLength: 1, maxLength: 20000 }),
        ssml: Object.freeze({ type: 'string', minLength: 1, maxLength: 40000 }),
      }),
      anyOf: Object.freeze([Object.freeze({ required: Object.freeze(['text']) }), Object.freeze({ required: Object.freeze(['ssml']) })]),
    }),
    outputSchema: Object.freeze({
      type: 'object',
      required: Object.freeze(['audio']),
      properties: Object.freeze({
        audio: Object.freeze({
          type: 'object',
          required: Object.freeze(['mediaId', 'format']),
          properties: Object.freeze({
            mediaId: Object.freeze({ type: 'string' }),
            format: Object.freeze({ type: 'string' }),
            sampleRate: Object.freeze({ type: 'integer' }),
          }),
        }),
        durationMs: Object.freeze({ type: 'integer', minimum: 0 }),
      }),
    }),
  }),
  // TASK-930 §2.3 — character OFFSETS into the submitted text, not a re-serialised copy of it.
  // `score` is optional because a fixed-label checkpoint may emit spans without one; everything
  // that locates the span is required, because a span the caller cannot find is not a finding.
  NAMED_ENTITY_RECOGNITION: Object.freeze({
    inputSchema: Object.freeze({
      type: 'object',
      additionalProperties: false,
      required: Object.freeze(['text']),
      properties: Object.freeze({
        text: Object.freeze({ type: 'string', minLength: 1, description: 'The document to extract entities from.' }),
        language: Object.freeze({ type: 'string', minLength: 2, maxLength: 16 }),
      }),
    }),
    outputSchema: Object.freeze({
      type: 'object',
      additionalProperties: false,
      required: Object.freeze(['entities']),
      properties: Object.freeze({
        entities: Object.freeze({
          type: 'array',
          items: Object.freeze({
            type: 'object',
            additionalProperties: false,
            required: Object.freeze(['text', 'label', 'start', 'end']),
            properties: Object.freeze({
              text: Object.freeze({ type: 'string' }),
              label: Object.freeze({ type: 'string' }),
              start: Object.freeze({ type: 'integer', minimum: 0 }),
              end: Object.freeze({ type: 'integer', minimum: 0 }),
              score: Object.freeze({ type: 'number', minimum: 0, maximum: 1 }),
            }),
          }),
        }),
      }),
    }),
  }),
});

/**
 * TASK-1036 OD-8 — the user turn of a TEXT_GENERATION invocation: `message`, else the deprecated
 * `text` alias. `undefined` when neither is a non-empty string. Every runtime that reads the turn
 * reads it HERE, so the alias is retired in one place when its release window closes.
 */
export function readTextAgentMessage(input: unknown): string | undefined {
  if (!isPlainObject(input)) return undefined;
  if (typeof input.message === 'string' && input.message.length > 0) return input.message;
  if (typeof input.text === 'string' && input.text.length > 0) return input.text;
  return undefined;
}

// =============================================================================================
// agentConfigProblems — the checks a JSON Schema cannot express
// =============================================================================================

export interface AgentConfigView {
  readonly task: AgentTask;
  readonly parameters?: Readonly<Record<string, unknown>> | null;
  readonly instruction?: Readonly<Record<string, unknown>> | null;
  readonly inputSchema?: Readonly<Record<string, unknown>> | null;
  readonly outputSchema?: Readonly<Record<string, unknown>> | null;
  readonly tools?: readonly unknown[] | null;
  /**
   * TASK-890 §3.4 — the `ConsultationContextSchema` row this agent binds, by REFERENCE. The
   * contract has no database, so it checks only that the reference is WHOLE; resolving the row
   * (and refusing a SYSTEM or foreign id with `CONTEXT_SCHEMA_NOT_FOUND`) is the service's job,
   * and freezing the derived payload schema into `compiledConfig` is publish's.
   */
  readonly contextSchemaId?: string | null;
  readonly contextSchemaVersionNumber?: number | null;
}

/** The slice of a registry row the checks need. */
export interface AgentModelView {
  readonly slug: string;
  readonly taskType: string;
  readonly provider?: string;
}

export interface AgentProviderCapabilities extends ProviderGenerationCapabilities {
  /** TTS only: whether the bound provider accepts SSML input. `undefined` = unknown → WARNING. */
  readonly supportsSsml?: boolean;
}

export interface AgentConfigContext {
  readonly model?: AgentModelView;
  readonly fallbackModels?: readonly AgentModelView[];
  readonly capabilities?: AgentProviderCapabilities;
  /**
   * TASK-1036 W3 — which gate is asking. `draft` (the default: create, update, import) checks the
   * shape; `publish` (the validate/publish gate) ALSO refuses what may be incomplete on a draft
   * but never in a published version — today an unpinned library prompt
   * (`PROMPT_VERSION_UNPINNED`). Absent ⇒ `draft`, so every existing caller is unchanged.
   */
  readonly phase?: 'draft' | 'publish';
}

/**
 * TASK-947 — the problems the contract can NAME rather than leave to a path heuristic. Two
 * fragment problems share the path `instruction.fragments` and differ only in what went wrong,
 * so the applications layer's `codeForConfigProblem` reads `code` first when it is present.
 * Every pre-947 problem carries none; nothing downstream depends on it being set.
 */
export type AgentConfigProblemCode =
  | 'PROMPT_FRAGMENT_SHAPE'
  | 'PROMPT_FRAGMENT_CONDITION_SYNTAX'
  | 'PROMPT_COMPOSITION_NO_BASE'
  // TASK-1036 W3 — a library prompt bound without `promptVersionNumber`, at the PUBLISH gate only.
  | 'PROMPT_VERSION_UNPINNED';

export interface AgentConfigProblem {
  readonly severity: 'ERROR' | 'WARNING';
  readonly path: string;
  readonly message: string;
  readonly code?: AgentConfigProblemCode;
}

/** Walk a JSON value for FORBIDDEN property names (exact, case-insensitive) — the agent-side form of rule 16. */
function forbiddenKeyProblems(value: unknown, path: string, out: AgentConfigProblem[]): void {
  if (Array.isArray(value)) {
    value.forEach((entry, index) => forbiddenKeyProblems(entry, `${path}[${index}]`, out));
    return;
  }
  if (!isPlainObject(value)) return;
  for (const [key, entry] of Object.entries(value)) {
    const at = `${path}.${key}`;
    if (FORBIDDEN_CONFIG_KEYS.has(key.toLowerCase())) {
      out.push({
        severity: 'ERROR',
        path: at,
        message: `\`${at}\` names a credential, an endpoint or a wire model — an agent carries REFERENCES only; the model row and the tenant's provider connection decide those.`,
      });
      continue;
    }
    forbiddenKeyProblems(entry, at, out);
  }
}

function modelTaskProblem(task: AgentTask, model: AgentModelView, path: string): AgentConfigProblem | undefined {
  const expected = AGENT_TASK_MODEL_TASK_TYPE[task];
  if (model.taskType === expected) return undefined;
  return {
    severity: 'ERROR',
    path,
    message: `Model \`${model.slug}\` has task type \`${model.taskType}\`; a ${task} agent must be backed by a \`${expected}\` model.`,
  };
}

/**
 * TASK-890 (OD-K) — `instruction.variables` entries are BINDINGS. The schema says the same thing
 * with `anyOf`; this says it in words, because a tenant hitting the rule is migrating off the
 * retired flat-string form and needs to be told what to write, not which branch failed.
 */
function variableBindingProblems(instruction: Record<string, unknown>, out: AgentConfigProblem[]): void {
  const variables = instruction.variables;
  if (variables === undefined) return;
  if (!isPlainObject(variables)) {
    out.push({ severity: 'ERROR', path: 'instruction.variables', message: '`instruction.variables` is a map of variable name -> binding.' });
    return;
  }
  const pathPattern = new RegExp(PROMPT_VARIABLE_PATH_PATTERN);
  for (const [name, binding] of Object.entries(variables)) {
    const at = `instruction.variables.${name}`;
    if (!isPlainObject(binding)) {
      out.push({
        severity: 'ERROR',
        path: at,
        message: `\`${at}\` is ${typeof binding === 'string' ? 'a bare string' : 'not an object'}; a binding is \`{ "value": "…" }\` (a literal) or \`{ "path": "context.field" }\` (resolved from the run scope).`,
      });
      continue;
    }
    const hasValue = binding.value !== undefined;
    const hasPath = binding.path !== undefined;
    if (hasValue === hasPath) {
      out.push({
        severity: 'ERROR',
        path: at,
        message: `\`${at}\` must declare exactly one of \`value\` (a literal) or \`path\` (a dotted run-scope path).`,
      });
      continue;
    }
    if (hasPath && (typeof binding.path !== 'string' || !pathPattern.test(binding.path))) {
      out.push({
        severity: 'ERROR',
        path: at,
        message: `\`${at}.path\` must be a dotted identifier path the template grammar can resolve (e.g. \`context.patientAge\`).`,
      });
    }
    if (hasValue && typeof binding.value !== 'string') {
      out.push({ severity: 'ERROR', path: at, message: `\`${at}.value\` must be a string.` });
    }
  }
}

function textGenerationInstructionProblems(instruction: Record<string, unknown>, out: AgentConfigProblem[]): void {
  const hasTemplate = typeof instruction.promptTemplateId === 'string' && instruction.promptTemplateId.length > 0;
  const hasSystemPrompt = typeof instruction.systemPrompt === 'string' && instruction.systemPrompt.length > 0;
  const hasFragments = Array.isArray(instruction.fragments);
  const forms = [hasTemplate, hasSystemPrompt, hasFragments].filter(Boolean).length;
  if (forms !== 1) {
    out.push({
      severity: 'ERROR',
      path: 'instruction',
      message:
        forms > 1
          ? 'A TEXT_GENERATION instruction binds exactly one of `promptTemplateId` (an approved, version-pinned template), `systemPrompt`, or `fragments` (an ordered, conditional list of either) — not several.'
          : 'A TEXT_GENERATION instruction must bind exactly one of `promptTemplateId` (an approved, version-pinned template), `systemPrompt`, or `fragments` (an ordered, conditional list of either).',
    });
  }
  if (
    hasTemplate &&
    instruction.promptVersionNumber !== undefined &&
    !(Number.isInteger(instruction.promptVersionNumber) && (instruction.promptVersionNumber as number) >= 1)
  ) {
    out.push({ severity: 'ERROR', path: 'instruction.promptVersionNumber', message: '`promptVersionNumber` must be a positive integer when set.' });
  }
  if (!hasTemplate && !hasFragments && instruction.promptVersionPolicy !== undefined) {
    out.push({
      severity: 'ERROR',
      path: 'instruction.promptVersionPolicy',
      message: '`promptVersionPolicy` only applies to a template-bound instruction.',
    });
  }
  if (hasFragments && instruction.promptVersionPolicy !== undefined) {
    out.push({
      severity: 'ERROR',
      path: 'instruction.promptVersionPolicy',
      message:
        'A composite instruction sets the version mode on the fragment that binds a template (`fragments[i].promptVersionPolicy`), not at the top level.',
    });
  }
  if (!hasTemplate && !hasFragments && (instruction.promptVersionNumber !== undefined || instruction.variables !== undefined)) {
    out.push({ severity: 'ERROR', path: 'instruction', message: '`promptVersionNumber` / `variables` only apply to a template-bound instruction.' });
  }
  // TASK-947 — a composite instruction pins per FRAGMENT; a top-level pin has nothing to pin.
  if (hasFragments && instruction.promptVersionNumber !== undefined) {
    out.push({
      severity: 'ERROR',
      path: 'instruction.promptVersionNumber',
      message:
        'A composite instruction pins a template version on the fragment that binds it (`fragments[i].promptVersionNumber`), not at the top level.',
    });
  }
  if (hasFragments) fragmentProblems(instruction.fragments as unknown[], out);
  variableBindingProblems(instruction, out);
  documentTemplateProblems(instruction.documentTemplate, out);
}

/**
 * TASK-1036 OD-7 / OD-22 — `instruction.documentTemplate` is `{ slug }`. A version pin is refused
 * IN WORDS: a document template always resolves latest approved (W3), and an author who wrote a
 * version needs to be told that, not that a property "is not declared".
 */
function documentTemplateProblems(block: unknown, out: AgentConfigProblem[]): void {
  if (block === undefined) return;
  const at = 'instruction.documentTemplate';
  if (!isPlainObject(block)) {
    out.push({ severity: 'ERROR', path: at, message: `\`${at}\` is \`{ "slug": "…" }\` — a document template referenced by slug.` });
    return;
  }
  for (const key of Object.keys(block)) {
    if (key === 'slug') continue;
    out.push({
      severity: 'ERROR',
      path: `${at}.${key}`,
      message:
        key === 'versionNumber' || key === 'version' || key === 'documentVersionNumber'
          ? `\`${at}.${key}\`: a document template is never pinned — it always resolves the latest approved version at run time (W3). Remove the version.`
          : `\`${at}.${key}\` is not a document-template reference field; the block carries \`slug\` only.`,
    });
  }
  if (typeof block.slug !== 'string' || block.slug.length === 0 || block.slug.length > 128) {
    out.push({ severity: 'ERROR', path: `${at}.slug`, message: `\`${at}.slug\` must name a document template (1–128 characters).` });
  }
}

/**
 * TASK-1036 W3 — every library prompt an agent binds is PINNED in a published version. Binding a
 * template stamps the current approved version (the service does that on save), so on a draft an
 * absent pin is transient; at the PUBLISH gate it is an ERROR, because a published agent that
 * followed a moving template would change behaviour without a new version. Inline prompts have
 * nothing to pin. Checked per fragment for a composite instruction.
 */
function promptPinProblems(instruction: Record<string, unknown>, out: AgentConfigProblem[]): void {
  const unpinned = (path: string, holder: string): void => {
    out.push({
      severity: 'ERROR',
      path,
      code: 'PROMPT_VERSION_UNPINNED',
      message: `\`${holder}\` binds a library prompt without \`promptVersionNumber\`. A published agent pins every prompt it binds (W3) — choose the version to publish.`,
    });
  };
  if (typeof instruction.promptTemplateId === 'string' && instruction.promptTemplateId.length > 0 && instruction.promptVersionNumber === undefined) {
    unpinned('instruction.promptVersionNumber', 'instruction');
  }
  if (Array.isArray(instruction.fragments)) {
    instruction.fragments.forEach((fragment, index) => {
      if (!isPlainObject(fragment)) return;
      if (typeof fragment.promptTemplateId === 'string' && fragment.promptTemplateId.length > 0 && fragment.promptVersionNumber === undefined) {
        unpinned(`instruction.fragments[${index}].promptVersionNumber`, `instruction.fragments[${index}]`);
      }
    });
  }
}

/**
 * TASK-947 (OD-2, OD-6) — the composite form's own rules, each named by `code` so the
 * applications layer reports it without a path heuristic. Every problem is reported at the
 * fragment it belongs to; the list-level ones at `instruction.fragments`.
 */
function fragmentProblems(fragments: unknown[], out: AgentConfigProblem[]): void {
  const shape = (path: string, message: string): void => {
    out.push({ severity: 'ERROR', path, message, code: 'PROMPT_FRAGMENT_SHAPE' });
  };

  if (fragments.length === 0) shape('instruction.fragments', 'A composite instruction needs at least one fragment.');
  if (fragments.length > AGENT_PROMPT_FRAGMENT_MAX) {
    shape('instruction.fragments', `A composite instruction carries at most ${AGENT_PROMPT_FRAGMENT_MAX} fragments; found ${fragments.length}.`);
  }

  const keyPattern = new RegExp(AGENT_PROMPT_FRAGMENT_KEY_PATTERN);
  const seenKeys = new Set<string>();
  let hasBase = false;

  fragments.forEach((raw, index) => {
    const at = `instruction.fragments[${index}]`;
    if (!isPlainObject(raw)) {
      shape(at, `\`${at}\` must be an object \`{ key, promptTemplateId | systemPrompt, promptVersionNumber?, when? }\`.`);
      return;
    }

    if (typeof raw.key !== 'string' || !keyPattern.test(raw.key)) {
      shape(`${at}.key`, `\`${at}.key\` must match ${AGENT_PROMPT_FRAGMENT_KEY_PATTERN} (lowercase letters, digits, underscores; 2–48 characters).`);
    } else if (seenKeys.has(raw.key)) {
      shape(`${at}.key`, `\`${at}.key\` duplicates \`${raw.key}\`; fragment keys are unique within the list.`);
    } else {
      seenKeys.add(raw.key);
    }

    const hasTemplate = typeof raw.promptTemplateId === 'string' && raw.promptTemplateId.length > 0;
    const hasSystemPrompt = typeof raw.systemPrompt === 'string' && raw.systemPrompt.length > 0;
    if (hasTemplate === hasSystemPrompt) {
      shape(
        at,
        hasTemplate
          ? `\`${at}\` binds exactly one of \`promptTemplateId\` or \`systemPrompt\`, not both.`
          : `\`${at}\` must bind exactly one of \`promptTemplateId\` (an approved template) or \`systemPrompt\` (an inline body).`,
      );
    }
    if (raw.promptVersionPolicy !== undefined && !hasTemplate) {
      shape(`${at}.promptVersionPolicy`, `\`${at}.promptVersionPolicy\` sets a template version mode; this fragment binds none.`);
    }
    if (raw.promptVersionNumber !== undefined) {
      if (!hasTemplate) shape(`${at}.promptVersionNumber`, `\`${at}.promptVersionNumber\` pins a template version; this fragment binds none.`);
      else if (!(Number.isInteger(raw.promptVersionNumber) && (raw.promptVersionNumber as number) >= 1)) {
        shape(`${at}.promptVersionNumber`, `\`${at}.promptVersionNumber\` must be a positive integer when set.`);
      }
    }

    if (raw.when === undefined) {
      hasBase = true;
      return;
    }
    if (typeof raw.when !== 'string' || raw.when.length === 0 || raw.when.length > AGENT_PROMPT_CONDITION_MAX_LENGTH) {
      shape(
        `${at}.when`,
        `\`${at}.when\` must be a non-empty CEL expression of at most ${AGENT_PROMPT_CONDITION_MAX_LENGTH} characters, or absent for "always".`,
      );
      return;
    }
    for (const problem of expressionProblems(raw.when)) {
      out.push({ severity: 'ERROR', path: `${at}.when`, message: `\`${at}.when\` ${problem}.`, code: 'PROMPT_FRAGMENT_CONDITION_SYNTAX' });
    }
    // R1 #2 — the length cap alone let a 244-character, 120-deep condition through to a worker
    // whose parser recurses; bound the nesting at publish so the two runtimes cannot disagree.
    const depth = conditionNestingDepth(raw.when);
    if (depth > AGENT_PROMPT_CONDITION_MAX_DEPTH) {
      out.push({
        severity: 'ERROR',
        path: `${at}.when`,
        message: `\`${at}.when\` is nested ${depth} levels deep; the limit is ${AGENT_PROMPT_CONDITION_MAX_DEPTH}.`,
        code: 'PROMPT_FRAGMENT_CONDITION_SYNTAX',
      });
    }
  });

  if (fragments.length > 0 && !hasBase) {
    out.push({
      severity: 'ERROR',
      path: 'instruction.fragments',
      message:
        'Every fragment carries a `when`, so the runtime could select nothing. At least one fragment must be unconditional (no `when`) — the base the composition can never lose.',
      code: 'PROMPT_COMPOSITION_NO_BASE',
    });
  }
}

/**
 * Every check that is NOT a JSON-Schema keyword: task ↔ model task-type match (primary and
 * fallbacks), the reference-only rule over the agent's own JSON columns, per-task instruction
 * shape, `tools` restricted to TEXT_GENERATION, `responseFormat: json_schema` ⇒ `responseSchema`,
 * and the capability gates (generation hyper-parameters; TTS `ssml`). The keyword checks —
 * types, ranges, enums, `additionalProperties: false` — are `jsonSchemaValueProblems` over
 * `AGENT_PARAMETER_SCHEMAS[task]` / `AGENT_INSTRUCTION_SCHEMAS[task]` in the applications layer.
 *
 * `context` is optional: without a model the model checks are skipped (the console can validate
 * a draft before the model step); without a capability view the gates are skipped, and with a
 * view that declares nothing the gated parameters WARN (unknown ≠ unsupported — the same posture
 * as `hyperparameterCapabilityProblems`).
 */
export function agentConfigProblems(view: AgentConfigView, context: AgentConfigContext = {}): AgentConfigProblem[] {
  const problems: AgentConfigProblem[] = [];
  if (!isAgentTask(view.task)) {
    return [{ severity: 'ERROR', path: 'task', message: `Unknown agent task \`${String(view.task)}\`; expected one of ${AGENT_TASKS.join(', ')}.` }];
  }
  const task = view.task;

  // Reference-only rule over every JSON column the tenant authors.
  forbiddenKeyProblems(view.parameters ?? undefined, 'parameters', problems);
  forbiddenKeyProblems(view.instruction ?? undefined, 'instruction', problems);
  forbiddenKeyProblems(view.tools ?? undefined, 'tools', problems);

  // Model ↔ task.
  if (context.model !== undefined) {
    const problem = modelTaskProblem(task, context.model, 'modelId');
    if (problem) problems.push(problem);
  }
  (context.fallbackModels ?? []).forEach((model, index) => {
    const problem = modelTaskProblem(task, model, `fallbacks[${index}]`);
    if (problem) problems.push(problem);
  });

  // TASK-890 §3.4 — half a context-schema reference is not a reference. The ROW is resolved by
  // the service (it needs the tenant); what the contract owns is that the pair is whole, so a
  // pinned version can never outlive the id that gives it meaning.
  if ((view.contextSchemaVersionNumber ?? null) !== null && (typeof view.contextSchemaId !== 'string' || view.contextSchemaId.length === 0)) {
    problems.push({
      severity: 'ERROR',
      path: 'contextSchemaVersionNumber',
      message: '`contextSchemaVersionNumber` pins a version of `contextSchemaId`; set both or neither.',
    });
  }

  // Instruction shape per task.
  const instruction = isPlainObject(view.instruction) ? view.instruction : undefined;
  if (task === 'TEXT_TO_SPEECH') {
    if (instruction !== undefined && Object.keys(instruction).length > 0) {
      problems.push({ severity: 'ERROR', path: 'instruction', message: 'A TEXT_TO_SPEECH agent carries no instruction.' });
    }
  } else if (task === 'TEXT_GENERATION') {
    if (instruction !== undefined) {
      textGenerationInstructionProblems(instruction, problems);
      if (context.phase === 'publish') promptPinProblems(instruction, problems);
    }
  } else if (task === 'NAMED_ENTITY_RECOGNITION') {
    // TASK-930 — the label set, and nothing else. Named explicitly rather than left to the
    // SPEECH_TO_TEXT fall-through below, which would have told a NER author to write `hotwords`.
    if (instruction !== undefined) {
      const allowed = new Set(Object.keys((NAMED_ENTITY_RECOGNITION_INSTRUCTION.properties as Record<string, unknown>) ?? {}));
      const stray = Object.keys(instruction).filter((key) => !allowed.has(key));
      if (stray.length > 0) {
        problems.push({
          severity: 'ERROR',
          path: 'instruction',
          message: `A NAMED_ENTITY_RECOGNITION instruction carries only \`labels\`; found ${stray.map((key) => `\`${key}\``).join(', ')}.`,
        });
      }
    }
  } else if (instruction !== undefined) {
    const allowed = new Set(Object.keys((SPEECH_TO_TEXT_INSTRUCTION.properties as Record<string, unknown>) ?? {}));
    const stray = Object.keys(instruction).filter((key) => !allowed.has(key));
    if (stray.length > 0) {
      problems.push({
        severity: 'ERROR',
        path: 'instruction',
        message: `A SPEECH_TO_TEXT instruction carries only \`initialPrompt\` / \`hotwords\`; found ${stray.map((key) => `\`${key}\``).join(', ')}.`,
      });
    }
  }

  // Tools are a TEXT_GENERATION concept.
  if (task !== 'TEXT_GENERATION' && Array.isArray(view.tools) && view.tools.length > 0) {
    problems.push({ severity: 'ERROR', path: 'tools', message: `Tool bindings apply to TEXT_GENERATION agents only (this agent is ${task}).` });
  }

  const parameters = isPlainObject(view.parameters) ? view.parameters : undefined;
  if (task === 'TEXT_GENERATION' && parameters !== undefined) {
    if (parameters.responseFormat === 'json_schema' && !isPlainObject(parameters.responseSchema)) {
      problems.push({ severity: 'ERROR', path: 'parameters.responseSchema', message: '`responseFormat: json_schema` requires a `responseSchema`.' });
    }
    // The capability gate runs only when the caller supplied a capability VIEW (the publish
    // path always does). A view with no declared set still WARNS — unknown ≠ unsupported.
    if (context.capabilities !== undefined) {
      const generation = isPlainObject(parameters.generation) ? parameters.generation : undefined;
      for (const finding of hyperparameterCapabilityProblems(generation, context.capabilities)) {
        problems.push({ severity: finding.severity, path: `parameters.generation.${finding.parameter}`, message: finding.message });
      }
    }
  }

  if (task === 'TEXT_TO_SPEECH' && parameters?.ssml === true && context.capabilities !== undefined) {
    const supportsSsml = context.capabilities?.supportsSsml;
    if (supportsSsml === false) {
      problems.push({
        severity: 'ERROR',
        path: 'parameters.ssml',
        message: 'SSML is not supported by the bound provider configuration; it would be spoken as literal markup — refused instead.',
      });
    } else if (supportsSsml === undefined) {
      problems.push({
        severity: 'WARNING',
        path: 'parameters.ssml',
        message: 'SSML support cannot be verified: the bound provider configuration declares no capability set.',
      });
    }
  }

  return problems;
}

export function hasBlockingAgentProblems(problems: readonly AgentConfigProblem[]): boolean {
  return problems.some((problem) => problem.severity === 'ERROR');
}

// =============================================================================================
// TASK-930 §5 — `Agent.outputSchema` is ENFORCED, not decorative
// =============================================================================================

/**
 * The `json_schema` response format a declared `outputSchema` implies — the one thing that turns
 * the column from documentation into a constraint the engine actually honours.
 *
 * Three deliberate silences, each returning `undefined`:
 *   - the declared schema IS the task default (nothing was declared, so nothing is enforced);
 *   - it is not an object schema with at least one property (an engine cannot constrain to it,
 *     and half a constraint is worse than none because it looks like one);
 *   - `parameters.responseFormat` is set — an explicit hyper-parameter is an author's decision
 *     and always wins, including when it says `text`.
 *
 * The three consumers (the gateway invocation service, the harness `_run_text_generation` and the
 * realtime `core.agent` handler) share this ONE rule so that an agent cannot behave differently
 * depending on which lane happens to run it.
 */
export function outputSchemaResponseFormat(
  slug: string,
  outputSchema: unknown,
  parameters: Record<string, unknown> | null | undefined,
): { type: 'json_schema'; json_schema: { name: string; schema: Record<string, unknown>; strict: true } } | undefined {
  if (parameters?.responseFormat !== undefined) return undefined;
  if (!isPlainObject(outputSchema)) return undefined;
  if (outputSchema.type !== 'object') return undefined;
  const properties = outputSchema.properties;
  if (!isPlainObject(properties) || Object.keys(properties).length === 0) return undefined;
  const declared = canonicalJson(outputSchema);
  for (const defaults of Object.values(AGENT_IO_DEFAULTS)) {
    if (canonicalJson(defaults.outputSchema) === declared) return undefined;
  }
  return {
    type: 'json_schema',
    json_schema: { name: `${slug.replace(/[^a-z0-9_]/gi, '_')}_output`, schema: outputSchema, strict: true },
  };
}

// =============================================================================================
// Agent TAGS — the `key:value` alignment vocabulary (TASK-884, owner decision #6)
// =============================================================================================

/**
 * The owner's ruling: there are NO tenant-managed conditions (department, visit type, …).
 * Developers branch inside a workflow; tenant admins ALIGN AGENTS by `key:value` tags, and an
 * `AgentAssignment` may carry a tag SELECTOR so a tier resolves "the TEXT_GENERATION agent
 * tagged `specialty:rheumatology`" rather than a second condition table.
 *
 * That only works if a tag is a PAIR. A bare tag (`rheumatology`) has no key, so two tenants
 * writing `cardiology` and `specialty:cardiology` produce a vocabulary that cannot be grouped,
 * faceted or matched — which is exactly the drift the retired `(task, visitType) -> prompt`
 * binding created. So the grammar is enforced on every WRITE:
 *
 *   key   — 1–32 chars, `[a-z0-9]` then `[a-z0-9_-]`, e.g. `specialty`, `tier`, `task`
 *   value — 1–64 chars, `[a-z0-9]` then `[a-z0-9._-]`, e.g. `rheumatology`, `platform`, `v2.1`
 *
 * Lower-case only, and exactly ONE colon: a tag is compared by equality everywhere (list
 * facets, selector matching, the console filter), and case- or separator-insensitive
 * comparison is the kind of leniency that turns one vocabulary into three.
 *
 * Reads are NOT re-validated. Rows written before this grammar existed keep their bare tags and
 * stay listable; they simply cannot be SELECTED by a selector, which is the honest outcome.
 */
export const AGENT_TAG_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}:[a-z0-9][a-z0-9._-]{0,63}$/;

/** How many tags one agent (or one selector) may carry. A selector longer than this is a query, not an alignment. */
export const AGENT_TAG_MAX_COUNT = 24;

export interface AgentTagPair {
  readonly key: string;
  readonly value: string;
}

/** `'specialty:rheumatology'` → `{ key, value }`; `null` for anything that is not a well-formed tag. */
export function parseAgentTag(tag: unknown): AgentTagPair | null {
  if (typeof tag !== 'string' || !AGENT_TAG_PATTERN.test(tag)) return null;
  const colon = tag.indexOf(':');
  return { key: tag.slice(0, colon), value: tag.slice(colon + 1) };
}

/**
 * Every problem with a tag list: shape, count, and duplicates. ERROR-only — a malformed tag is
 * refused rather than dropped, because silently dropping one changes which agent a selector
 * resolves.
 */
export function agentTagProblems(tags: unknown, path = 'tags'): AgentConfigProblem[] {
  if (tags === undefined || tags === null) return [];
  if (!Array.isArray(tags)) {
    return [{ severity: 'ERROR', path, message: '`tags` must be an array of `key:value` strings.' }];
  }
  const problems: AgentConfigProblem[] = [];
  if (tags.length > AGENT_TAG_MAX_COUNT) {
    problems.push({ severity: 'ERROR', path, message: `At most ${AGENT_TAG_MAX_COUNT} tags; this list has ${tags.length}.` });
  }
  const seen = new Set<string>();
  tags.forEach((tag, index) => {
    const at = `${path}[${index}]`;
    if (parseAgentTag(tag) === null) {
      problems.push({
        severity: 'ERROR',
        path: at,
        message:
          typeof tag === 'string' && !tag.includes(':')
            ? `\`${tag}\` is a bare tag; agent tags are \`key:value\` pairs (e.g. \`specialty:${tag.toLowerCase()}\`).`
            : `\`${String(tag)}\` is not a valid agent tag; expected lower-case \`key:value\` (key 1-32, value 1-64 chars).`,
      });
      return;
    }
    if (seen.has(tag as string)) {
      problems.push({ severity: 'ERROR', path: at, message: `Duplicate tag \`${String(tag)}\`.` });
      return;
    }
    seen.add(tag as string);
  });
  return problems;
}

/**
 * The canonical form of a tag list: de-duplicated and sorted. Used as the STORED form of an
 * assignment's selector so that `{a,b}` and `{b,a}` are one row rather than two competing ones,
 * and so the uniqueness key over a tier is comparable at the database.
 */
export function canonicalAgentTags(tags: readonly string[]): string[] {
  return [...new Set(tags)].sort();
}

/**
 * Does an agent (or a request) carrying `available` satisfy a `selector`?
 *
 * SUBSET semantics, AND-joined: every selector tag must be present. An EMPTY selector matches
 * everything — that is what makes an unqualified assignment the fallback rather than a
 * competitor. Specificity for ordering is simply the selector's length, so a two-tag selector
 * is tried before a one-tag one and both before the unqualified row.
 */
export function agentTagsSatisfy(available: readonly string[], selector: readonly string[]): boolean {
  if (selector.length === 0) return true;
  const have = new Set(available);
  return selector.every((tag) => have.has(tag));
}

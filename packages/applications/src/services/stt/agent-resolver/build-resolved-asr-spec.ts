/**
 * TASK-861 — the ONE producer of `ResolvedAsrSpec` (`@arcaai/types`), the
 * gateway → `apps/stt` runtime contract that replaces `AsrPipeline.configYaml`.
 *
 * PURE: no I/O, no DI. It folds a TASK-863 `ResolvedAgent` (already
 * tenant-scoped, models already materialised, credentials already resolved
 * out-of-band) into the §3.2 blocks `apps/stt` consumes. Anything that needs a
 * repository lives in `AsrAgentResolverService`; anything that decides what the
 * runtime DOES lives here, so the committed contract fixture can pin it.
 *
 * Defaults policy: a tuning field the agent did not set is `null` — the spec
 * carries what the agent SAID. `apps/stt`'s own dataclass defaults remain the
 * single source of engine defaults. The two exceptions are governance knobs the
 * runtime must always receive: `fallback.autoSwitch` (on) and
 * `switchAfterConsecutiveFailures` (2) — the former `TenantSttConfig` code
 * defaults, carried over verbatim.
 */
import type {
  AsrSpecCapture,
  AiModelAsrProfile,
  AiModelAsrProfileDecoding,
  AiModelAsrProfileDecodingPass,
  AsrSpecAudioFrontEnd,
  AsrSpecCore,
  AsrSpecDecoding,
  AsrSpecDecodingPass,
  AsrSpecDecodingSource,
  AsrSpecFallback,
  AsrSpecInstruction,
  AsrSpecModel,
  AsrSpecModelMetadata,
  AsrSpecModelRole,
  AsrSpecModels,
  AsrSpecPostProcessing,
  AsrSpecStreaming,
  AsrSpecStreamingSemantic,
  AsrSessionWarning,
  AsrSpecCandidateKind,
  InferenceRetryPolicy,
  ResolvedAgent,
  ResolvedAgentModel,
  ResolvedAsrSpec,
} from '@arcaai/types';
import {
  AI_MODEL_ASR_PROFILE_DECODING_FLAGS,
  AI_MODEL_ASR_PROFILE_PASSES,
  AI_MODEL_ASR_PROFILE_PASS_FLAG_KEYS,
  AI_MODEL_ASR_PROFILE_PASS_NUMERIC_KEYS,
  ASR_SPEC_ROLE_TASK_TYPE,
  RESOLVED_ASR_SPEC_SCHEMA_VERSION,
  asrEngineLibrary,
  isUnsupportedDecodeKnob,
  parseAiModelAsrProfile,
} from '@arcaai/types';
import { AGENT_FALLBACK_DEFAULTS } from '@arcaai/workflow-contract';

/**
 * The agent `fallback` block's governance defaults.
 *
 * TASK-880 renamed this from the ASR-specific spelling and re-exports the ONE declaration in
 * `@arcaai/workflow-contract` instead of re-typing the literals. TASK-876 moved fallback
 * governance onto the contract (autoSwitch ON, threshold 2 — a platform HA capability, not an
 * ASR opinion) and its comment already said this builder read from there; it did not, and the
 * two copies were free to drift. Re-exported HERE because that is where the ASR call sites
 * import it from.
 */
export { AGENT_FALLBACK_DEFAULTS } from '@arcaai/workflow-contract';

/**
 * Raised when a resolved agent cannot become a runnable spec (fail closed — never a guessed engine).
 *
 * TASK-1048 (owner decision OD-1) — CORE only: no primary ASR model, or a primary that is not a
 * SPEECH_TO_TEXT agent. The three optional-stage codes it used to carry
 * (`ASR_AGENT_DIARIZATION_MODEL_MISSING`, `…_DIARIZATION_BACKEND_UNSUPPORTED`, `…_VAD_MODEL_MISSING`)
 * are now DEGRADATIONS reported through {@link BuildResolvedAsrSpecInput.onWarning}; the session runs.
 */
export class AsrSpecBuildError extends Error {
  /** Machine-readable cause; the resolver surfaces it as the 409 body's `code`. */
  readonly code: 'ASR_AGENT_UNRUNNABLE';

  constructor(message: string, code: AsrSpecBuildError['code'] = 'ASR_AGENT_UNRUNNABLE') {
    super(message);
    this.name = 'AsrSpecBuildError';
    this.code = code;
  }
}

/** What an ASR row's `_metadata.asr` declared that this builder could not act on. */
export interface AsrProfileRejection {
  modelSlug: string;
  /**
   * Dotted paths, from `parseAiModelAsrProfile` — an unknown key, a wrong type or an
   * out-of-range value.
   *
   * TASK-985 (M-14 / QW-3) widened this to a SECOND kind of "could not act on": a knob the
   * row declared correctly, in range, that the engine this row runs **cannot honour at all**
   * (`decoding.beamSize (unsupported by whisper.cpp)`). The caller's existing WARN line —
   * "members this runtime ignored … the engine default applies until then" — is literally
   * true of both, which is why they share one channel rather than growing a second callback
   * nothing is wired to. The value is still CARRIED: `decoding.sources[key]` is stamped
   * `unsupported:<library>` so a dumped session spec says so too.
   */
  rejected: string[];
}

/**
 * TASK-958 D-4 — the identity of the `AiProviderConnection` that serves ONE engine
 * chain, and the key its credential arrives under in `provider_overrides`.
 *
 * Plain DATA rather than a callback, so the committed contract fixture can express
 * it: this module stays PURE, and the resolver (which owns the credential lookup)
 * decides the values.
 */
export interface AsrConnectionBinding {
  connectionId: string;
  /**
   * OPTIONAL since G2a's F7: a binding that FAILED CLOSED still declares itself on the
   * core (id + key), but the tenant's own name for the row may not be readable — the
   * connection plane is optional on the resolver, and the row may be gone. The key is
   * namespaced either way, so a missing slug can never make it collide.
   */
  connectionSlug?: string;
  connectionKey: string;
}

export interface BuildResolvedAsrSpecInput {
  agent: ResolvedAgent;
  /** The resolved `parameters.fallback.agentSlug` agent, when the primary names one. */
  fallbackAgent?: ResolvedAgent | null;
  /**
   * TASK-958 — the connection each of the TWO engine chains authenticates as.
   *
   * Two, because a spec has exactly two cores: the primary and (at most) one
   * fallback. Absent/`null` for a chain whose ASR row names no connection (a SYSTEM
   * catalogue row), in which case the core carries no connection fields at all and
   * `apps/stt` falls back to the provider id — the pre-958 behaviour, byte for byte.
   */
  connections?: {
    primary?: AsrConnectionBinding | null;
    fallback?: AsrConnectionBinding | null;
    /** TASK-1150 — the connection of each own-fallback row by model slug, past the first position. */
    fallbackBySlug?: Readonly<Record<string, AsrConnectionBinding>>;
  };
  /** TASK-1150 — own-fallback rows whose credential was refused: left out, like any other skip. */
  skipFallbackSlugs?: ReadonlySet<string>;
  /**
   * TASK-1150 (OD-4) — the tenant's and the platform's task default, in order, each with the
   * connection it authenticates as. They run on THIS agent's front end and instruction (OD-15).
   */
  taskDefaults?: ReadonlyArray<{ kind: 'tenant-default' | 'platform-default'; model: ResolvedAgentModel; connection?: AsrConnectionBinding | null }>;
  /** TASK-1151 — the audio this session stores, resolved by the caller. Absent, the spec carries none and `apps/stt` stores none. */
  capture?: AsrSpecCapture;
  /** TASK-1150 — the `inference.retry.*` settings. Absent, the runtime keeps its own retries. */
  retry?: InferenceRetryPolicy | null;
  /**
   * TASK-1150 AC-24 — the EFFECTIVE switch, already funding-gated by the resolver, which is what
   * `apps/stt` reads. Absent, the agent's raw toggle stands: this pure module cannot see funding.
   */
  autoSwitch?: boolean;
  /**
   * TASK-934 — called once per engine chain whose ASR row declared something unusable.
   *
   * Tuning is `open-to-default`, so a bad member is dropped and the session proceeds; this
   * is how it stops being SILENT. The callback keeps this module PURE — the caller
   * (`AsrAgentResolverService`) owns the logger.
   */
  onProfileRejection?: (rejection: AsrProfileRejection) => void;
  /**
   * TASK-1048 (OD-2) — the platform default speaker-embedding model
   * (`stt.diarization.defaultEmbeddingModelSlug`, tenant → SYSTEM on absence), already resolved
   * by the caller as a SPEAKER_EMBEDDING row visible to the tenant. Used ONLY by a chain whose
   * agent enables diarization and names no `embeddingModelSlug` (see
   * {@link needsPlatformEmbeddingDefault}); an agent that NAMED a slug never borrows it, because
   * a different model is a different vector space. Absent/`null` ⇒ such a chain degrades.
   */
  defaultEmbeddingModel?: ResolvedAgentModel | null;
  /**
   * TASK-1048 (OD-1) — receives each OPTIONAL stage this build switched off instead of refusing.
   * De-duplicated per build (the model-level fallback chain re-builds the primary's front end).
   * A callback, like `onProfileRejection`, so this module stays pure and the wire spec is
   * untouched — the caller decides where warnings go.
   */
  onWarning?: (warning: AsrSessionWarning) => void;
}

/** TASK-1048 — the per-chain degradation inputs `buildAsrSpecCore` threads through. */
export interface AsrSpecDegradeOptions {
  defaultEmbeddingModel?: ResolvedAgentModel | null;
  onWarning?: (warning: AsrSessionWarning) => void;
}

type Rec = Record<string, unknown>;
const rec = (value: unknown): Rec => (value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Rec) : {});
const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const bool = (value: unknown, fallback: boolean): boolean => (typeof value === 'boolean' ? value : fallback);
const str = (value: unknown): string | null => (typeof value === 'string' && value.length > 0 ? value : null);
const oneOf = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T =>
  typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
/** `[left, right]` context seconds. Anything else is no opinion, never a half-read pair. */
const pair = (value: unknown): readonly [number, number] | null =>
  Array.isArray(value) && value.length === 2 && value.every((v) => typeof v === 'number' && Number.isFinite(v))
    ? [value[0] as number, value[1] as number]
    : null;

/**
 * TASK-880 / TASK-934 — the `AiModel._metadata.asr` profile the runtime may act on, normalised.
 *
 * The parsing (ranges, unknown keys, non-numeric members) belongs to
 * `parseAiModelAsrProfile` in `@arcaai/types`, which is the ONE gate the admin API (the
 * write side) and this builder (the read side) share. What is decided HERE is what reaches
 * the wire:
 *
 * - `maxDecodeWindowSec` — the ROW's, always (OD-3: geometry is a property of the weights);
 * - `partialWindowSec` — the EFFECTIVE value, so an agent-level override (OD-4) arrives where
 *   `apps/stt` already reads it and no consumer had to learn a second path;
 * - `decoding` / `initialPrompt` — the row's recommendation VERBATIM, as provenance. The
 *   effective values live in `decoding` / `instruction`; `decoding.sources` says who won.
 *
 * OMITTED (never `null`, never `{}`) when nothing survives: `apps/stt`'s mirror is
 * `extra='forbid'` and reads an absent key as "no opinion, keep my own default", so an
 * empty object would be a second encoding of one state.
 */
function specModelMetadata(profile: AiModelAsrProfile, partialWindowSecOverride?: number): AsrSpecModelMetadata | undefined {
  const out: AsrSpecModelMetadata = {};
  if (profile.maxDecodeWindowSec !== undefined) out.maxDecodeWindowSec = profile.maxDecodeWindowSec;
  const partialWindowSec = partialWindowSecOverride ?? profile.partialWindowSec;
  if (partialWindowSec !== undefined) out.partialWindowSec = partialWindowSec;
  if (profile.decoding) out.decoding = profile.decoding;
  if (profile.initialPrompt !== undefined) out.initialPrompt = profile.initialPrompt;
  // BUG-058 OD-3 / BUG-088 OD-1 — the ROW's own transport facts, always.
  if (profile.batchPollIntervalSec !== undefined) out.batchPollIntervalSec = profile.batchPollIntervalSec;
  if (profile.batchPollMaxIntervalSec !== undefined) out.batchPollMaxIntervalSec = profile.batchPollMaxIntervalSec;
  if (profile.batchDeadlineMarginSec !== undefined) out.batchDeadlineMarginSec = profile.batchDeadlineMarginSec;
  if (profile.supportsRealtime !== undefined) out.supportsRealtime = profile.supportsRealtime;
  if (profile.criticalTermFlags) out.criticalTermFlags = profile.criticalTermFlags;
  return Object.keys(out).length > 0 ? out : undefined;
}

/** The row's profile, parsed; rejections are REPORTED rather than swallowed (tuning is open-to-default). */
function profileOf(model: ResolvedAgentModel, onProfileRejection?: (rejection: AsrProfileRejection) => void): AiModelAsrProfile {
  const { profile, rejected } = parseAiModelAsrProfile(rec(model.metaData).asr);
  if (rejected.length > 0) onProfileRejection?.({ modelSlug: model.slug, rejected });
  return profile;
}

/**
 * TASK-1010 (OD-6 / OD-8) — the row's SERVING facts (`quantization`, `maxModelLen`), top-level on
 * the wire model and OMITTED (never `null`) when the row states none: every consumer's mirror is
 * `extra='forbid'`, so omit-when-absent is what lets the gateway and a runtime deploy in either
 * order. They are facts about the weights the AGENT bound — never a selection input.
 */
function servingFacts(profile: AiModelAsrProfile): Pick<AsrSpecModel, 'quantization' | 'maxModelLen'> {
  return {
    ...(profile.quantization !== undefined ? { quantization: profile.quantization } : {}),
    ...(profile.maxModelLen !== undefined ? { maxModelLen: profile.maxModelLen } : {}),
  };
}

function toSpecModel(
  model: ResolvedAgentModel,
  role: AsrSpecModelRole,
  profile: AiModelAsrProfile = profileOf(model),
  metadata = specModelMetadata(profile),
): AsrSpecModel {
  return {
    role,
    slug: model.slug,
    taskType: ASR_SPEC_ROLE_TASK_TYPE[role],
    format: model.format,
    // TASK-944 (B2) — the field `apps/stt` selects its loader with; omitted, never
    // `null`, so the two halves stay independently deployable against `extra: forbid`.
    ...(model.libraryName ? { libraryName: model.libraryName } : {}),
    sourceUri: model.sourceUri,
    sourceRevision: model.sourceRevision ?? null,
    // Already DERIVED by `AgentResolverService` (TASK-890 §3.11); forwarded verbatim.
    localPath: model.localPath ?? null,
    checksum: model.checksum ?? null,
    computeType: model.computeType ?? null,
    provider: model.provider ?? null,
    tenantId: model.tenantId,
    ...(metadata ? { metadata } : {}),
    ...servingFacts(profile),
  };
}

/**
 * TASK-1055 wave 3 — the wire projection of ONE model in one role, exported under a distinct name for the
 * residency console's model-only stt load (`{model}`), so a console-loaded model is the same object a
 * session's spec names (same slug key, weights and compute type) and the stt cache reuses it.
 */
export { toSpecModel as toAsrSpecModel };

function primaryOf(agent: ResolvedAgent): ResolvedAgentModel {
  const primary = agent.models.find((m) => m.role === 'primary');
  if (!primary) throw new AsrSpecBuildError(`Agent '${agent.slug}' v${agent.versionNumber} resolved no primary ASR model.`);
  return primary;
}

/**
 * The aux models this spec SHIPS.
 *
 * TASK-977 (owner decision D-4) — `vad`, `denoise` and `embedding` belong to audio
 * front-end STAGES, so a stage the spec declares OFF ships no model for it: `apps/stt`
 * warms and pins whatever `models.*` names (`session_manager._load_optional`,
 * `batch_service._load_models`) on ref presence alone, and "disabled" must cost zero
 * model loads. `punctuation` and `endpointing` are not front-end stages — they are
 * post-ASR services with their own enable flags elsewhere in the spec — so they are
 * copied unconditionally, exactly as before.
 */
function auxModels(agent: ResolvedAgent, front: AsrSpecAudioFrontEnd): Omit<AsrSpecModels, 'asr'> {
  const out: Omit<AsrSpecModels, 'asr'> = {};
  const shipsStage: Partial<Record<AsrSpecModelRole, boolean>> = {
    vad: front.vad.enabled,
    denoise: front.denoise.enabled,
    embedding: front.diarization.enabled,
  };
  for (const role of ['vad', 'denoise', 'embedding', 'punctuation', 'endpointing'] as const) {
    if (shipsStage[role] === false) continue;
    const found = agent.models.find((m) => m.role === role);
    if (found) out[role] = toSpecModel(found, role);
  }
  return out;
}

function audioFrontEnd(parameters: Rec): AsrSpecAudioFrontEnd {
  const afe = rec(parameters.audioFrontEnd);
  const vad = rec(afe.vad);
  const denoise = rec(afe.denoise);
  const diarization = rec(afe.diarization);
  // TASK-977 (D-2) — enablement is DECLARED, never inferred from model binding. `enabled`
  // and `level` are two spellings of one decision, so they are resolved together and can
  // never disagree: off ⇒ `level: 'off'` whatever the agent wrote, and an enabled stage
  // with no level runs at `medium` (the strength binding a model used to imply).
  const level = bool(denoise.enabled, false) ? oneOf(denoise.level, ['off', 'low', 'medium', 'high'] as const, 'medium') : 'off';
  // TASK-880 — `speechPadMs` replaces the platform key `stt.vad.speechPadMs`. OMITTED
  // when the agent said nothing (the omit-when-absent rule the TASK-877 additions use),
  // so `VadConfig.padding_ms` remains the one source of the engine default.
  const speechPadMs = num(vad.speechPadMs);
  const matchThreshold = num(diarization.matchThreshold);
  return {
    vad: {
      // TASK-977 (D-1) — was the literal `true`. The tuning fields beside it are carried
      // whatever the flag says: they are what the agent SAID, and stating a threshold is
      // not consent to run the stage.
      enabled: bool(vad.enabled, false),
      threshold: num(vad.threshold),
      minSpeechMs: num(vad.minSpeechMs),
      minSilenceMs: num(vad.minSilenceMs),
      ...(speechPadMs !== null ? { speechPadMs } : {}),
    },
    denoise: { enabled: level !== 'off', level },
    diarization: {
      enabled: bool(diarization.enabled, false),
      // TASK-980 — `embedding` is the only backend left. Anything else an ENABLED stage stored is
      // switched OFF by `buildAsrSpecCore` (TASK-1048, `unsupportedDiarizationBackend`); a disabled
      // stage runs nothing, so whatever it stored there is nothing to honour.
      backend: 'embedding',
      maxSpeakers: num(diarization.maxSpeakers),
      // TASK-887 — replaces the platform key `stt.voiceProfile.minSimilarity`. OMITTED when the
      // agent said nothing, so `DiarizationConfig.match_threshold` stays the one engine default.
      ...(matchThreshold !== null ? { matchThreshold } : {}),
    },
    resample: bool(afe.resample, true),
    normalize: bool(afe.normalize, true),
  };
}

/**
 * TASK-934 (OD-3) — the knobs BOTH tiers can decide, in the order they are resolved:
 * the agent's `parameters.decoding.<key>` first, the ASR row's profile second, absence
 * third (the engine dataclass default). They are numbers; `conditionOnPrevTokens` and
 * `hotwords` / `initialPrompt` are resolved beside them with the same rule.
 *
 * `beamSize` and `temperature` predate the profile and stay REQUIRED-but-nullable on the
 * wire; everything after them is omit-when-absent.
 *
 * TASK-985 extends the list with `entropyThreshold`, `maxTokens` and `audioCtx` (QW-8/QW-9).
 * The BOOLEAN knobs fold identically and live in `AI_MODEL_ASR_PROFILE_DECODING_FLAGS`, which
 * the row parser reads too — one list, so a knob cannot be known to one half and not the other.
 */
const OPTIONAL_DECODING_KNOBS = [
  'noSpeechThreshold',
  'compressionRatioThreshold',
  'logprobThreshold',
  'noRepeatNgramSize',
  'prevTextContextWords',
  // TASK-985 (QW-9) — `entropy_thold`, whisper.cpp's own degenerate-decode gate. A SEPARATE
  // knob from `compressionRatioThreshold` above and never an alias of it: same default (2.4),
  // opposite direction, different scale.
  'entropyThreshold',
  // TASK-985 (QW-8) — the whisper.cpp decode extras, at the FLAT (both-passes) level.
  'maxTokens',
  'audioCtx',
] as const;

type Sources = Record<string, AsrSpecDecodingSource>;

/**
 * TASK-985 (QW-8) — ONE decode pass (`partial` / `final`), folded agent → row → absent.
 *
 * Returns `undefined` when neither tier narrowed anything, so the caller omits the key: an
 * empty block and an absent one are one state and the wire carries one encoding of it. Every
 * member stamps `sources` under its DOTTED path, so one map explains both levels.
 */
function decodingPass(
  pass: (typeof AI_MODEL_ASR_PROFILE_PASSES)[number],
  agentBlock: Rec,
  profileBlock: AiModelAsrProfileDecodingPass | undefined,
  sources: Sources,
): AsrSpecDecodingPass | undefined {
  const out: Rec = {};
  for (const key of AI_MODEL_ASR_PROFILE_PASS_NUMERIC_KEYS) {
    const agentValue = num(agentBlock[key]);
    if (agentValue !== null) {
      out[key] = agentValue;
      sources[`${pass}.${key}`] = 'agent';
      continue;
    }
    const modelValue = profileBlock?.[key];
    if (typeof modelValue === 'number') {
      out[key] = modelValue;
      sources[`${pass}.${key}`] = 'model';
    }
  }
  for (const key of AI_MODEL_ASR_PROFILE_PASS_FLAG_KEYS) {
    const agentValue = typeof agentBlock[key] === 'boolean' ? (agentBlock[key] as boolean) : undefined;
    const value = agentValue ?? profileBlock?.[key];
    if (value === undefined) continue;
    out[key] = value;
    sources[`${pass}.${key}`] = agentValue !== undefined ? 'agent' : 'model';
  }
  return Object.keys(out).length > 0 ? (out as AsrSpecDecodingPass) : undefined;
}

/**
 * TASK-1176 (RV-11) — `wordTimestamps` is a boolean with no model-row tier (the agent block is
 * its only author), so when somebody ASKED for it the provenance is `agent`. Recording nothing
 * for false/absent keeps specs that never asked unchanged; `stampUnsupportedKnobs` then turns
 * the entry into `unsupported:<library>` on engines that return no word timings.
 */
function wordTimestampsOf(d: Rec, sources: Sources): boolean {
  const value = bool(d.wordTimestamps, false);
  if (value) sources.wordTimestamps = 'agent';
  return value;
}

function decoding(parameters: Rec, profile: AiModelAsrProfile, sources: Sources): AsrSpecDecoding {
  const d = rec(parameters.decoding);
  const p = profile.decoding ?? {};
  /** Agent → profile → `null`. The agent's range gate is the published agent schema; the row's is `parseAiModelAsrProfile`. */
  const pick = (key: keyof AiModelAsrProfileDecoding): number | null => {
    const agentValue = num(d[key]);
    if (agentValue !== null) {
      sources[key] = 'agent';
      return agentValue;
    }
    const modelValue = p[key];
    if (typeof modelValue === 'number') {
      sources[key] = 'model';
      return modelValue;
    }
    return null;
  };
  const block: AsrSpecDecoding = {
    languageMode: str(d.languageMode),
    codeSwitching: bool(d.codeSwitching, false),
    wordTimestamps: wordTimestampsOf(d, sources),
    beamSize: pick('beamSize'),
    temperature: pick('temperature'),
    vadFilter: bool(d.vadFilter, false),
  };
  // Owner decision #9 — per-agent batch chunking. OMITTED, not `null`, when the
  // agent said nothing: `apps/stt`'s mirror is `extra='forbid'`, so the key must be
  // absent until both halves have learned it (they may deploy in either order), and
  // absence is also what tells the batch path to keep the platform values.
  const chunkLengthSec = num(d.chunkLengthSec);
  if (chunkLengthSec !== null) block.chunkLengthSec = chunkLengthSec;
  const strideLengthSec = pair(d.strideLengthSec);
  if (strideLengthSec !== null) block.strideLengthSec = strideLengthSec;
  // TASK-934 (G-2) — the six knobs that were Python literals. Same omit-when-absent rule:
  // neither tier spoke ⇒ the key is absent ⇒ `InferenceConfig`'s default stands.
  for (const key of OPTIONAL_DECODING_KNOBS) {
    const value = pick(key);
    if (value !== null) block[key] = value;
  }
  // The boolean knobs, folded on the same two tiers as the numeric ones. The list is the
  // parser's own (`AI_MODEL_ASR_PROFILE_DECODING_FLAGS`), so a knob the row can store is
  // always a knob this resolver folds. `conditionOnPrevTokens` predates TASK-985; the three
  // after it are QW-8's whisper.cpp extras.
  for (const key of AI_MODEL_ASR_PROFILE_DECODING_FLAGS) {
    const agentValue = typeof d[key] === 'boolean' ? (d[key] as boolean) : undefined;
    const value = agentValue ?? p[key];
    if (value === undefined) continue;
    sources[key] = agentValue !== undefined ? 'agent' : 'model';
    block[key] = value;
  }
  // TASK-985 (QW-8) — the two per-pass narrowings. Precedence INSIDE a pass is the same
  // agent → row → absent; precedence BETWEEN levels (pass over flat) is applied by the
  // runtime, which is the only half that knows which pass it is decoding.
  for (const pass of AI_MODEL_ASR_PROFILE_PASSES) {
    const passBlock = decodingPass(pass, rec(d[pass]), p[pass], sources);
    if (passBlock) block[pass] = passBlock;
  }
  // TASK-946 (OD-1) / TASK-985 (owner decision OD-E) — the hotword-prompt switch is ONE
  // TIER: the model row and nothing else.
  //
  // The agent read that used to sit here was dead by construction — `SPEECH_TO_TEXT`'s
  // `parameters.decoding` schema is `additionalProperties: false` and declares no such key,
  // so a draft carrying it fails publish validation and the branch could never fire. What it
  // DID do was document a precedence the schema forbids, and a unit test asserted it. The
  // exception to TASK-934 OD-4(a) is enforced by this ABSENCE rather than by a comment,
  // because a rule enforced by a removed code path cannot drift: `sources.hotwordsInPrompt`
  // can now only ever be `'model'`.
  //
  // Why one tier: "may this model's prompt carry a vocabulary list" is a fact about the
  // WEIGHTS (measured 2 % Latin on the ml-en fine-tune with the terms appended, 100 %
  // without). An agent may swap `modelId` underneath a switch it set, silently re-enabling
  // that collapse on weights nobody measured with it. Absence still means the engine default,
  // which for whisper.cpp is OFF.
  if (p.hotwordsInPrompt !== undefined) {
    sources.hotwordsInPrompt = 'model';
    block.hotwordsInPrompt = p.hotwordsInPrompt;
  }
  return block;
}

/**
 * TASK-985 (M-14 / QW-3) — re-stamp every knob this chain's ENGINE cannot honour.
 *
 * Runs after the folds above, over the finished `sources` map, so it sees the flat knobs and
 * the per-pass ones in one place and cannot disagree with itself. It rewrites PROVENANCE only:
 * the value still travels verbatim, because it is what the author asked for and dropping it
 * would destroy that. What changes is that `sources[key]` stops naming a tier for a number no
 * code will ever read — the defect that let `sources.beamSize: 'agent'` describe a beam width
 * inert under a greedy whisper.cpp context, and made every A/B on it measure noise.
 *
 * Returns one reportable path per stamped knob, NAMING THE TIER that set it, so the caller's
 * one warning line stays actionable for both: a row-tier value is fixed on the model row, an
 * agent-tier value on the agent. The tier has to ride in the path because this module is pure —
 * it owns no logger and the caller owns no precedence.
 */
function stampUnsupportedKnobs(sources: Sources, library: string): string[] {
  const reported: string[] = [];
  for (const key of Object.keys(sources)) {
    if (!isUnsupportedDecodeKnob(library, key)) continue;
    const where = sources[key] === 'agent' ? 'set by the AGENT, fix it there' : 'set by this model row';
    reported.push(`decoding.${key} (${where}; ${library} never reads it)`);
    sources[key] = `unsupported:${library}`;
  }
  return reported;
}

/**
 * TASK-934 (OD-4) — the partial tail, resolved.
 *
 * The DECODE window is the row's alone (model geometry), but the PARTIAL window is a
 * streaming-behaviour choice the agent may take: §2.2 measured 31 % garbage partials at 6 s
 * against 0 % at 15 s on the same weights. Agent → row → absent.
 */
function partialWindowSecOf(parameters: Rec, profile: AiModelAsrProfile, sources: Sources): number | undefined {
  const agentValue = num(rec(parameters.streaming).partialWindowSec);
  if (agentValue !== null) {
    sources.partialWindowSec = 'agent';
    return agentValue;
  }
  if (profile.partialWindowSec !== undefined) {
    sources.partialWindowSec = 'model';
    return profile.partialWindowSec;
  }
  return undefined;
}

function postProcessing(parameters: Rec): AsrSpecPostProcessing {
  const p = rec(parameters.postProcessing);
  const block: AsrSpecPostProcessing = {
    punctuation: { enabled: bool(rec(p.punctuation).enabled, true) },
    disfluency: bool(p.disfluency, false),
    stabilizer: bool(p.stabilizer, false),
    merge: bool(p.merge, false),
  };
  // TASK-935 (OD-2 a) — the clinical-vocabulary correction stage. OMITTED, not `null` and
  // not defaulted, when the agent said nothing: `apps/stt`'s mirror is `extra='forbid'`,
  // and absence is also what lets the runtime apply the conditional default (ON exactly
  // when the resolved hotwords are non-empty) that no single value here could express.
  // The terms are NOT copied in — they are `instruction.hotwords`, one list (OD-5 a).
  const lexicon = rec(p.lexicon);
  const enabled = typeof lexicon.enabled === 'boolean' ? lexicon.enabled : null;
  const maxDistance = num(lexicon.maxDistance);
  if (enabled !== null || maxDistance !== null) {
    // A bare `maxDistance` is an author tuning a stage they meant to run.
    block.lexicon = { enabled: enabled ?? true, ...(maxDistance !== null ? { maxDistance } : {}) };
  }
  return block;
}

function streaming(parameters: Rec): AsrSpecStreaming {
  const s = rec(parameters.streaming);
  const block: AsrSpecStreaming = {
    partialIntervalMs: num(s.partialIntervalMs),
    endpointing: oneOf(s.endpointing, ['fixed', 'semantic'] as const, 'fixed'),
    maxUtteranceSec: num(s.maxUtteranceSec),
  };
  // The four knobs that replace `stt.semanticEndpoint.*`. Same omit-when-absent
  // rule as the chunking fields; a declared-but-empty block is still omitted, so
  // "the agent set nothing" and "the agent set nothing useful" look identical on
  // the wire rather than producing two encodings of one state.
  const semantic: AsrSpecStreamingSemantic = {
    minSilenceMs: num(rec(s.semantic).minSilenceMs),
    maxSilenceMs: num(rec(s.semantic).maxSilenceMs),
    confidenceThreshold: num(rec(s.semantic).confidenceThreshold),
    minWords: num(rec(s.semantic).minWords),
  };
  if (Object.values(semantic).some((v) => v !== null)) block.semantic = semantic;
  return block;
}

/**
 * The decoder prompt and the hotword set, resolved agent → model profile → absent.
 *
 * OD-11 — a priming prompt is a per-FINE-TUNE property (§2.2: the seeded agent's prompt costs
 * ≈0.06 CER on the Malayalam set while helping long English utterances), so the row may
 * carry one. Both fold into `instruction`, which is where `apps/stt` already reads them:
 * one wire path per engine field, never two.
 *
 * The agent's hotword list wins WHOLE, never merged — a curated set is an author's decision,
 * and a silent union would put terms in the decode that neither tier asked for.
 *
 * TASK-985 (ST-3) — `initialPrompt` OVERRIDES, it never concatenates. One tier supplies the
 * prompt and `sources.initialPrompt` names it. That is what the field has always CLAIMED;
 * `apps/stt` additionally glued a module-level priming template in front of whatever arrived
 * here, so the provenance stamp named one of two prompts actually served (N-2). The template
 * belongs on the ROW (`_metadata.asr.initialPrompt`, resolved below), which is both the honest
 * home for a per-fine-tune property and the instrument that makes the prompt A/B a
 * configuration change instead of a code change.
 *
 * TASK-985 (M-57) — an EXPLICITLY EMPTY agent hotword list is a VETO, not silence. The old
 * first line destroyed the distinction before the precedence branch could see it: `undefined`
 * and `[]` both became `[]`, so a tenant that deliberately cleared its vocabulary silently got
 * the model row's 20 terms back AND the lexicon correction stage they imply (`apps/stt`
 * derives the stage's default from `bool(instruction.hotwords)`). Read the raw value once and
 * branch on `Array.isArray` BEFORE filtering, so "said nothing" and "said none" stay two
 * states all the way to the runtime.
 */
function instruction(agent: ResolvedAgent, profile: AiModelAsrProfile, sources: Sources): AsrSpecInstruction {
  const i = rec(agent.compiledConfig.instruction);
  // `undefined` = the agent expressed no opinion; an ARRAY = it decided, even when empty.
  const declaredHotwords = Array.isArray(i.hotwords)
    ? i.hotwords.filter((w): w is string => typeof w === 'string' && w.length > 0)
    : undefined;
  const agentPrompt = str(i.initialPrompt);
  const profileHotwords = profile.decoding?.hotwords;

  let initialPrompt = agentPrompt;
  if (agentPrompt !== null) sources.initialPrompt = 'agent';
  else if (profile.initialPrompt !== undefined) {
    initialPrompt = profile.initialPrompt;
    sources.initialPrompt = 'model';
  }

  let hotwords: string[] = [];
  if (declaredHotwords !== undefined) {
    hotwords = declaredHotwords;
    sources.hotwords = 'agent';
  } else if (profileHotwords !== undefined && profileHotwords.length > 0) {
    hotwords = [...profileHotwords];
    sources.hotwords = 'model';
  }
  return { initialPrompt, hotwords };
}

/**
 * TASK-980 (owner decision 2026-09-16) — the `sortformer` diarization backend is RETIRED.
 *
 * A published agent version is immutable stored content, so one may still declare
 * `backend: 'sortformer'` (or any other value the schema no longer admits). Coercing that to
 * `embedding` — which is what `oneOf(…, 'embedding')` did — would silently run a diarizer the agent
 * never declared. TASK-980 refused the whole session for it; TASK-1048 (OD-1) switches the STAGE
 * off instead and reports `DIARIZATION_BACKEND_UNSUPPORTED`. A disabled stage runs nothing and is
 * left alone; an absent backend means `embedding`.
 *
 * Read from the RAW parameters, before `audioFrontEnd` normalises them, because that is the only
 * place the stored value still exists. Returns the stored backend when it is unsupported.
 */
function unsupportedDiarizationBackend(parameters: Rec): string | null {
  const diarization = rec(rec(parameters.audioFrontEnd).diarization);
  const backend = diarization.backend;
  if (!bool(diarization.enabled, false) || backend === undefined || backend === 'embedding') return null;
  return typeof backend === 'string' ? backend : JSON.stringify(backend);
}

/**
 * TASK-1048 (OD-2) — does `agent` need the PLATFORM default speaker-embedding model?
 *
 * True only for an ENABLED, supported (`embedding`) diarization stage whose agent names no
 * `audioFrontEnd.diarization.embeddingModelSlug` and therefore materialised no `embedding` row.
 * An agent that NAMED a slug which did not materialise is NOT eligible: the platform default is a
 * different model, hence a different vector space, and enrolled voices would silently stop matching.
 *
 * This is the successor of TASK-887's "an agent that turns diarization ON must NAME the embedding
 * model": the agent still names the space whenever it names one; only an agent that named NONE
 * inherits the platform's, and only because the owner decided so (OD-2) — through a governed,
 * seeded setting, never a code default. Exported so the resolver reads that setting only when some
 * chain will actually use it.
 */
export function needsPlatformEmbeddingDefault(agent: ResolvedAgent): boolean {
  const parameters = rec(agent.compiledConfig.parameters);
  const diarization = rec(rec(parameters.audioFrontEnd).diarization);
  if (!bool(diarization.enabled, false) || unsupportedDiarizationBackend(parameters) !== null) return false;
  if (str(diarization.embeddingModelSlug) !== null) return false;
  return !agent.models.some((m) => m.role === 'embedding');
}

/**
 * TASK-1048 — the fixed, PHI-free sentence per degradation. A UI may show it verbatim; the only
 * variable parts of a warning are the agent identity fields beside it.
 *
 * DENOISE deliberately has no entry, and that asymmetry is a finding of TASK-977, not an
 * oversight: the denoise engines are RUNTIME-owned (`pyrnnoise` / `init_df('DeepFilterNet3')` ship
 * their own weights and are chosen by NAME), so an enabled denoise stage with no `AiModel` row is
 * the default working configuration, not a missing prerequisite.
 */
const DEGRADATION_MESSAGES: Record<AsrSessionWarning['code'], string> = {
  DIARIZATION_MODEL_MISSING:
    'Speaker diarization is off for this session: the agent enables it, but no speaker-embedding model resolves — the agent ' +
    'names no `audioFrontEnd.diarization.embeddingModelSlug` (or names one this tenant cannot see) and the platform default ' +
    '`stt.diarization.defaultEmbeddingModelSlug` is unset or unavailable. Transcription runs without speaker labels.',
  DIARIZATION_BACKEND_UNSUPPORTED:
    'Speaker diarization is off for this session: the agent declares a diarization backend this platform no longer runs ' +
    '(the `sortformer` backend was retired; `embedding` is the only supported backend). Transcription runs without speaker labels.',
  VAD_MODEL_MISSING:
    'Voice-activity detection is off for this session: the agent enables it but binds no VAD model ' +
    '(`audioFrontEnd.vad.modelSlug`), so the runtime segments the audio on energy.',
  FALLBACK_UNRUNNABLE:
    'A configured speech-to-text fallback was skipped for this session: it cannot be built into a runnable engine ' +
    '(it is not a speech-to-text agent, or it resolved no ASR model). The primary engine runs without that fallback.',
};

const STAGE_OF: Record<AsrSessionWarning['code'], AsrSessionWarning['stage']> = {
  DIARIZATION_MODEL_MISSING: 'diarization',
  DIARIZATION_BACKEND_UNSUPPORTED: 'diarization',
  VAD_MODEL_MISSING: 'vad',
  FALLBACK_UNRUNNABLE: 'fallback',
};

/** TASK-1048 — one warning for `agent` (the primary, or the fallback that degraded / was skipped). */
export function asrDegradation(code: AsrSessionWarning['code'], agent: { slug: string; versionNumber?: number | null }): AsrSessionWarning {
  return {
    code,
    stage: STAGE_OF[code],
    severity: 'WARNING',
    message: DEGRADATION_MESSAGES[code],
    agentSlug: agent.slug,
    ...(typeof agent.versionNumber === 'number' ? { agentVersionNumber: agent.versionNumber } : {}),
  };
}

/**
 * One engine chain for `agent`, optionally with its primary ASR model swapped (model-level fallback).
 *
 * TASK-934 — the chain resolves against ITS OWN ASR row's profile, which is the point of
 * putting the profile on the row: a fallback engine gets its own decode parameters instead
 * of inheriting the primary's.
 */
export function buildAsrSpecCore(
  agent: ResolvedAgent,
  override?: { asr: ResolvedAgentModel; runtimeKey: string },
  onProfileRejection?: (rejection: AsrProfileRejection) => void,
  connection?: AsrConnectionBinding | null,
  degrade: AsrSpecDegradeOptions = {},
  candidateKind?: AsrSpecCandidateKind,
): AsrSpecCore {
  const parameters = rec(agent.compiledConfig.parameters);
  const asrModel = override?.asr ?? primaryOf(agent);
  const profile = profileOf(asrModel, onProfileRejection);
  // One map, written by the three resolvers below and attached to `decoding` at the end —
  // observability only, so a live session can be explained without re-deriving precedence.
  const sources: Sources = {};
  const partialWindowSec = partialWindowSecOf(parameters, profile, sources);
  // TASK-977 — the front end is resolved FIRST and then decides which aux models ship.
  // Before D-2 this ran the other way round (the denoise level was read off the bound
  // model), which is why a disabled stage could not drop its model.
  // TASK-980 / TASK-1048 — judged on the STORED backend, before `audioFrontEnd` normalises it away.
  // This core builds every chain (primary, model-level fallback, fallback agent), so all three are
  // covered. An unsupported backend switches the STAGE off (OD-1); it never refuses the session.
  const front = audioFrontEnd(parameters);
  const warn = (code: AsrSessionWarning['code']) => degrade.onWarning?.(asrDegradation(code, agent));
  if (unsupportedDiarizationBackend(parameters) !== null) {
    front.diarization.enabled = false;
    warn('DIARIZATION_BACKEND_UNSUPPORTED');
  }
  const models: AsrSpecModels = {
    asr: toSpecModel(asrModel, 'asr', profile, specModelMetadata(profile, partialWindowSec)),
    ...auxModels(agent, front),
  };
  // TASK-977 D-3 → TASK-1048 — VAD ON with no VAD row is switched OFF (the runtime then segments on
  // energy) rather than resolved from whatever weights a cache holds: still no silent selection.
  if (front.vad.enabled && !models.vad) {
    front.vad.enabled = false;
    warn('VAD_MODEL_MISSING');
  }
  // TASK-887 → TASK-1048 — diarization ON with no agent-bound embedding row: the platform default
  // (OD-2) when the agent named NO slug, else the stage is switched off and reported.
  if (front.diarization.enabled && !models.embedding) {
    if (degrade.defaultEmbeddingModel && needsPlatformEmbeddingDefault(agent)) {
      models.embedding = toSpecModel({ ...degrade.defaultEmbeddingModel, role: 'embedding' }, 'embedding');
    } else {
      front.diarization.enabled = false;
      warn('DIARIZATION_MODEL_MISSING');
    }
  }
  const decodingBlock = decoding(parameters, profile, sources);
  const instructionBlock = instruction(agent, profile, sources);
  // TASK-985 (M-14) — provenance last, and per CHAIN: each chain runs its own engine, so the
  // same knob can be honoured on the fallback and inert on the primary. Row-sourced
  // unsupported knobs are reported through the profile channel; the value itself is untouched.
  const unsupported = stampUnsupportedKnobs(sources, asrEngineLibrary(asrModel));
  if (unsupported.length > 0) onProfileRejection?.({ modelSlug: asrModel.slug, rejected: unsupported });
  if (Object.keys(sources).length > 0) decodingBlock.sources = sources;
  return {
    runtimeKey: override?.runtimeKey ?? agent.agentVersionId,
    // TASK-1150 AC-28 — which tier this chain is. OMITTED on the primary, like the fields below.
    ...(candidateKind ? { candidateKind } : {}),
    // OMITTED, never nulled: `stt.pipeline.spec.AsrSpecCore` is `extra='forbid'` and
    // lists all three in its `OPTIONAL_FIELDS`, so an unset optional has to be absent
    // for the two halves to stay independently deployable.
    ...(connection
      ? {
          connectionId: connection.connectionId,
          ...(connection.connectionSlug ? { connectionSlug: connection.connectionSlug } : {}),
          connectionKey: connection.connectionKey,
        }
      : {}),
    agent: { slug: agent.slug, versionId: agent.agentVersionId, versionNumber: agent.versionNumber, tenantId: agent.tenantId, source: agent.source },
    models,
    audioFrontEnd: front,
    decoding: decodingBlock,
    postProcessing: postProcessing(parameters),
    streaming: streaming(parameters),
    instruction: instructionBlock,
  };
}

/**
 * The ASR model each of the two engine chains runs on — the ONE selection rule, so
 * the resolver (which must know the chains to resolve their credentials, before the
 * spec exists) and `fallbackOf` below cannot disagree about which row is which.
 *
 * `primary` is `undefined` for an agent that resolved none: the builder raises for
 * that, and a caller resolving credentials first must not.
 */
export function asrChainModels(
  agent: ResolvedAgent,
  fallbackAgent?: ResolvedAgent | null,
): {
  primary: ResolvedAgentModel | undefined;
  /** @deprecated TASK-985 — `fallbackChain[0]`, kept so existing callers keep compiling. */
  fallback: ResolvedAgentModel | undefined;
  /**
   * TASK-985 (M-49) — the WHOLE ordered fallback chain, lowest `priority` first.
   *
   * It used to stop at `[0]`, silently: the seeded agent declares two fallbacks and only the
   * first — the q8_0 quantisation of the f16 primary — ever reached the wire. Same weights,
   * same failure modes, so the one live fallback shared every cause that could take the
   * primary down, and the genuinely different engine behind it was unreachable config.
   *
   * A named fallback AGENT supersedes the model chain rather than extending it (it is the
   * explicit choice), so this is exactly one entry in that case.
   */
  fallbackChain: ResolvedAgentModel[];
} {
  const primary = agent.models.find((m) => m.role === 'primary');
  if (fallbackAgent) {
    const agentPrimary = fallbackAgent.models.find((m) => m.role === 'primary');
    return { primary, fallback: agentPrimary, fallbackChain: agentPrimary ? [agentPrimary] : [] };
  }
  const chain = agent.models.filter((m) => m.role === 'fallback').sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0));
  return { primary, fallback: chain[0], fallbackChain: chain };
}

function fallbackOf(
  agent: ResolvedAgent,
  fallbackAgent: ResolvedAgent | null | undefined,
  onProfileRejection?: (rejection: AsrProfileRejection) => void,
  connection?: AsrConnectionBinding | null,
  degrade: AsrSpecDegradeOptions = {},
  input: Pick<BuildResolvedAsrSpecInput, 'connections' | 'skipFallbackSlugs' | 'taskDefaults' | 'retry' | 'autoSwitch'> = {},
): AsrSpecFallback {
  const f = rec(rec(agent.compiledConfig.parameters).fallback);
  const governance = {
    autoSwitch: input.autoSwitch ?? bool(f.autoSwitch, AGENT_FALLBACK_DEFAULTS.autoSwitch),
    switchAfterConsecutiveFailures: num(f.switchAfterConsecutiveFailures) ?? AGENT_FALLBACK_DEFAULTS.switchAfterConsecutiveFailures,
    ...(input.retry ? { retry: input.retry } : {}),
  };
  // TASK-1048 (OD-1) — a fallback that cannot be BUILT (not a speech-to-text agent, no ASR model) is
  // SKIPPED and reported; it never refuses the primary session. Its optional stages degrade in place
  // exactly like the primary's, so only a CORE problem of the fallback lands here.
  const skip = (who: { slug: string; versionNumber?: number | null }) => degrade.onWarning?.(asrDegradation('FALLBACK_UNRUNNABLE', who));
  // TASK-1150 — the task defaults, after whatever the agent itself names. Same agent, so same
  // front end and instruction; only the engine changes.
  const primarySlug = primaryOf(agent).slug;
  const taskDefaultCores = (taken: readonly AsrSpecCore[]): AsrSpecCore[] => {
    const cores: AsrSpecCore[] = [];
    for (const { kind, model, connection: bound } of input.taskDefaults ?? []) {
      const seen = model.slug === primarySlug || [...taken, ...cores].some((core) => core.models.asr.slug === model.slug);
      if (seen) continue;
      try {
        cores.push(buildAsrSpecCore(agent, { asr: model, runtimeKey: `${agent.agentVersionId}:fallback:${model.slug}` }, onProfileRejection, bound, degrade, kind));
      } catch (error) {
        if (!(error instanceof AsrSpecBuildError)) throw error;
        skip(agent);
      }
    }
    return cores;
  };
  let chainConnection = connection;
  if (fallbackAgent) {
    let core: AsrSpecCore | null = null;
    if (fallbackAgent.task !== 'SPEECH_TO_TEXT') skip(fallbackAgent);
    else {
      try {
        core = buildAsrSpecCore(fallbackAgent, undefined, onProfileRejection, connection, degrade);
      } catch (error) {
        if (!(error instanceof AsrSpecBuildError)) throw error;
        skip(fallbackAgent);
      }
    }
    if (core) {
      // TASK-985 (M-49) — a named fallback AGENT is the explicit choice and SUPERSEDES the
      // agent's own `AgentModelFallback` rows; it does not extend them. That precedence is not
      // new, but until now nothing said so out loud, so report the rows it displaces rather
      // than discarding them in silence — the same honesty the chain itself buys.
      const displaced = asrChainModels(agent).fallbackChain;
      if (displaced.length > 0) {
        onProfileRejection?.({
          modelSlug: agent.slug,
          rejected: displaced.map((m) => `fallback.models[${m.slug}] (superseded by parameters.fallback.agentSlug)`),
        });
      }
      return { kind: 'agent', ...governance, chain: [core, ...taskDefaultCores([core])], spec: core };
    }
    // The skipped agent's credential binding belonged to ITS engine. Lending it to the model chain
    // below would spend one account on another engine; unbound keeps the pre-958 provider-id read.
    chainConnection = null;
  }
  const chain: AsrSpecCore[] = [];
  asrChainModels(agent).fallbackChain.forEach((model, index) => {
    if (input.skipFallbackSlugs?.has(model.slug)) return;
    try {
      chain.push(
        buildAsrSpecCore(
          agent,
          { asr: model, runtimeKey: `${agent.agentVersionId}:fallback:${model.slug}` },
          onProfileRejection,
          // TASK-1150 — each entry carries the connection its own row resolved to. Without one (a
          // caller that resolved only the first position) entry 2+ stays unbound: lending entry 1's
          // connection would spend the account that just failed on a different engine.
          input.connections?.fallbackBySlug?.[model.slug] ?? (index === 0 ? chainConnection : null),
          degrade,
        ),
      );
    } catch (error) {
      if (!(error instanceof AsrSpecBuildError)) throw error;
      skip(agent);
    }
  });
  chain.push(...taskDefaultCores(chain));
  if (chain.length > 0) return { kind: 'model', ...governance, chain, spec: chain[0] };
  return { kind: 'none', ...governance, chain: [], spec: null };
}

export function buildResolvedAsrSpec(input: BuildResolvedAsrSpecInput): ResolvedAsrSpec {
  const { agent, fallbackAgent, onProfileRejection, connections, defaultEmbeddingModel, onWarning } = input;
  if (agent.task !== 'SPEECH_TO_TEXT') {
    throw new AsrSpecBuildError(`Agent '${agent.slug}' is a ${agent.task} agent; an ASR spec needs SPEECH_TO_TEXT.`);
  }
  // TASK-1048 — one report per (code, stage, agent version): the model-level fallback chain is built
  // from the SAME agent parameters as the primary, so it would otherwise repeat every degradation.
  const seen = new Set<string>();
  const degrade: AsrSpecDegradeOptions = {
    defaultEmbeddingModel: defaultEmbeddingModel ?? null,
    onWarning: (warning) => {
      const key = `${warning.code}|${warning.stage}|${warning.agentSlug}|${warning.agentVersionNumber ?? ''}`;
      if (seen.has(key)) return;
      seen.add(key);
      onWarning?.(warning);
    },
  };
  return {
    schemaVersion: RESOLVED_ASR_SPEC_SCHEMA_VERSION,
    ...buildAsrSpecCore(agent, undefined, onProfileRejection, connections?.primary, degrade),
    fallback: fallbackOf(agent, fallbackAgent, onProfileRejection, connections?.fallback, degrade, input),
    ...(input.capture ? { capture: input.capture } : {}),
  };
}

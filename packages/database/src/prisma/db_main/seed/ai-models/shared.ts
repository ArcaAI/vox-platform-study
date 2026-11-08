import type { ResourceStatusType } from '../../../../generated/core-prisma-client/client.js';
import type { AiModelCapabilityFlags } from './capabilities';
import type { AiModelAsrProfile, AiModelEngineServingFacts, AiModelServingProfile, GuardrailJudgeLane, JudgeProtocol } from '@arcaai/types';

/**
 * Shared enum mirrors + row shape for the AI-model seed catalog.
 *
 * The enum consts mirror the Prisma enums in `enums.prisma`; only the values
 * actually used by a seed row are mirrored here (house convention carried over
 * from the pre-split `06-stt.ts`). `06-stt.ts` re-exports them so existing
 * imports keep working.
 */

export const AiModelSource = {
  HUGGINGFACE: 'HUGGINGFACE',
  GITHUB: 'GITHUB',
  MLFLOW: 'MLFLOW',
  LOCAL: 'LOCAL',
  // TASK-1030 — deepfilternet3 publishes from an internal s3:// copy of its release.
  S3: 'S3',
} as const;

export const AiModelFormat = {
  SAFETENSOR: 'SAFETENSOR',
  ONNX: 'ONNX',
  NEMO: 'NEMO',
  PYTORCH: 'PYTORCH',
  // Additive formats (foundation migration).
  MLX: 'MLX',
  GGUF: 'GGUF',
  // CTranslate2 (faster-whisper) artifacts.
  CTRANSLATE2: 'CTRANSLATE2',
  // Prisma↔Python enum sync (see migration task_505_stt_engine_enums).
  FASTER_WHISPER: 'FASTER_WHISPER',
  ONNX_OPTIMUM: 'ONNX_OPTIMUM',
  AZURE_SPEECH: 'AZURE_SPEECH',
  AZURE_FOUNDRY: 'AZURE_FOUNDRY',
  PARAKEET_CPP: 'PARAKEET_CPP',
  // Generic cloud-API engine (Sarvam TTS, Azure OpenAI catalog rows).
  CLOUD_API: 'CLOUD_API',
  // whisper.cpp ggml runtime (whisper-large-v3-turbo GGUF).
  WHISPER_CPP: 'WHISPER_CPP',
  // First-class cloud STT engines — a bare-slug pipeline ref binds
  // them like AZURE_SPEECH (no inline engine / provider-shorthand override).
  SARVAM: 'SARVAM',
  OPENAI: 'OPENAI',
} as const;

export const ModelCategory = {
  AUDIO: 'AUDIO',
  NLP: 'NLP',
  // Vision-language models.
  VISION: 'VISION',
} as const;

export const ModelTaskType = {
  AUTOMATIC_SPEECH_RECOGNITION: 'AUTOMATIC_SPEECH_RECOGNITION',
  VOICE_ACTIVITY_DETECTION: 'VOICE_ACTIVITY_DETECTION',
  AUDIO_TO_AUDIO: 'AUDIO_TO_AUDIO',
  SUMMARIZATION: 'SUMMARIZATION',
  TEXT_GENERATION: 'TEXT_GENERATION',
  // Guardrail/safety models (foundation migration).
  GUARDRAIL: 'GUARDRAIL',
  // Diarization stack task types.
  SPEAKER_EMBEDDING: 'SPEAKER_EMBEDDING',
  // NLP task models + TTS engines join the registry.
  TOKEN_CLASSIFICATION: 'TOKEN_CLASSIFICATION',
  TEXT_CLASSIFICATION: 'TEXT_CLASSIFICATION',
  TEXT_TO_SPEECH: 'TEXT_TO_SPEECH',
  // Multimodal image+text → text (vision extraction).
  IMAGE_TEXT_TO_TEXT: 'IMAGE_TEXT_TO_TEXT',
} as const;

export const ModelType = {
  BASE_MODEL: 'BASE_MODEL',
  FINETUNED_MODEL: 'FINETUNED_MODEL',
  QUANTIZED_MODEL: 'QUANTIZED_MODEL',
} as const;

// TASK-860 registry mirrors — again only the members a seed row uses.
export const AiDeploymentKind = {
  SELF_HOSTED: 'SELF_HOSTED',
  CLOUD: 'CLOUD',
} as const;

export const AiModelAvailability = {
  UNKNOWN: 'UNKNOWN',
  NOT_APPLICABLE: 'NOT_APPLICABLE',
} as const;

export const AiTaskKind = {
  TEXT_GENERATION: 'TEXT_GENERATION',
  SPEECH_TO_TEXT: 'SPEECH_TO_TEXT',
  TEXT_TO_SPEECH: 'TEXT_TO_SPEECH',
  NAMED_ENTITY_RECOGNITION: 'NAMED_ENTITY_RECOGNITION',
  CONTENT_SAFETY: 'CONTENT_SAFETY',
  GROUNDEDNESS: 'GROUNDEDNESS',
  PII_DETECTION: 'PII_DETECTION',
} as const;

/**
 * The serving-library vocabulary (`AiModel.libraryName`) — the Hugging Face
 * Hub's `library_name` facet, restricted to what this platform can actually
 * load. A string column (not a Prisma enum) so a tenant BYO engine never needs
 * a migration; the DTO validates with `@IsIn(AI_MODEL_LIBRARIES)`.
 *
 * MUST stay identical to `AI_MODEL_LIBRARIES` in
 * `packages/applications/src/services/ai-model/constants.ts` — this package is
 * a dependency leaf, so the two copies are pinned by
 * `tests/contracts/ai-model-providers.contract.test.ts` rather than imported.
 */
export const AI_MODEL_LIBRARIES = [
  // Self-hosted — apps/stt
  'faster-whisper',
  'whisper.cpp',
  'ctranslate2',
  'parakeet.cpp',
  'nemo',
  'onnxruntime',
  'pyrnnoise',
  'deepfilternet',
  'speechbrain',
  'pyannote-audio',
  'cadence-punctuation',
  // Self-hosted — apps/nlp / apps/tts / shared
  'transformers',
  'gliner2',
  'llama.cpp',
  'kokoro',
  'parler-tts',
  // Engine hosts (OpenAI-compatible `/v1`)
  'lm-studio',
  'ollama',
  'vllm',
  // Cloud vendors
  'azure-speech',
  'azure-foundry',
  'azure-openai',
  'openai',
  'sarvam',
  'bedrock',
  'anthropic',
  'vertex',
  // TASK-1150 — a tenant's own OpenAI-compatible service. Tenant rows only; seeded nowhere.
  'openai-compatible',
] as const;

export type AiModelLibrary = (typeof AI_MODEL_LIBRARIES)[number];

/**
 * The workload that executes a registry row (`AiModel.servedBy`). Cloud rows
 * are GOVERNED by the gateway (credentials, cascade — TASK-862) and EXECUTED by
 * the owning service, so they name that service, not the gateway.
 *
 * Mirrored in `packages/applications/.../ai-model/constants.ts`; same parity pin.
 */
export const AI_MODEL_SERVED_BY = [
  'stt',
  'stt-worker',
  'nlp',
  'tts',
  'tts-worker',
  'lmstudio',
  'text',
  'gateway-proxy',
  // TASK-1010 (OD-9) — the vLLM inference service (`apps/vllm`; `asr-vllm` until TASK-1021).
  'vllm',
] as const;

export type AiModelServedBy = (typeof AI_MODEL_SERVED_BY)[number];

/**
 * Canonical serving-provider identifiers. String column (not a
 * Prisma enum) to match `HarnessPolicy.textProvider` / the guardrail provider
 * switch; the DTO layer validates with `@IsIn(AI_MODEL_PROVIDERS)`.
 *
 * `ollama` is a SELECTABLE provider with NO platform-seeded catalog rows, and
 * that pairing is deliberate (owner decision 2026-08-17: "ollama
 * provider logic must be available, however, model catalog related to ollama
 * must be removed"). It reverses the 2026-08-16 directive that removed the
 * provider outright. The platform ships no Ollama model because it standardises
 * on one LM Studio model; a tenant that brings its own Ollama endpoint supplies
 * its own `AiModel` row and `AiRoutingPolicy`. Pinned by
 * `seed/__tests__/ollama-provider-retained.test.ts`.
 */
export const AI_MODEL_PROVIDERS = [
  'ollama',
  'lm-studio',
  'azure',
  'bedrock',
  'built-in',
  'sarvam',
  'openai',
  // Cloud tenant-BYO ASR vendors. `azure` above is the LLM-plane spelling and
  // it is NOT one of these: an Azure OpenAI resource and an Azure Speech
  // resource are different credentials with different residency postures, and
  // `CLOUD_BYO_PROVIDERS.stt` has always said so. The two cloud ASR catalogue
  // rows nonetheless declared `provider: 'azure'`, so
  // `AsrAgentResolverService.resolveCredentials` — which gates on
  // `isCloudByoProvider('stt', spec.models.asr.provider)` — resolved NO
  // credential for a streaming session on an Azure ASR agent (TASK-880
  // DEFERRED-1, closed by TASK-888). Neither seeds an `llm` connection row;
  // `config-plane-seed.test.ts` excludes them alongside `sarvam`.
  'azure-speech',
  'azure-foundry',
  // Cloud tenant-BYO LLM providers. `openai` above already served
  // the STT OpenAI ASR engine; these two are net-new. Governance lives in
  // `CLOUD_BYO_PROVIDERS.llm` (@arcaai/applications); their TEXT adapters are
  // `apps/text/src/text/providers/{anthropic,vertex}.py`.
  'anthropic',
  'vertex',
  // production self-host
  // engines. OpenAI-compatible `/v1` wire; free-string
  // provider values, no Prisma enum migration (the column is a plain string).
  'vllm',
  'llama-cpp',
  // TASK-1150 — a tenant's own OpenAI-compatible service. Tenant rows only; seeded nowhere.
  'openai-compatible',
] as const;

export type AiModelProvider = (typeof AI_MODEL_PROVIDERS)[number];

/**
 * TTS voice binding stored in `metaData.voices` (admin-selectable catalog).
 * A type alias (not an interface) so it gets an implicit index signature and
 * stays assignable to Prisma's `InputJsonValue`.
 */
export type TtsVoiceBinding = { id: string; locale: string };

/**
 * `metaData.labelTaxonomy` shapes used by the guardrail-plane NLP rows
 * (GLiNER2 PII span detector, GLiNER2 safety moderator). Guardrail reads this
 * through the tenant → SYSTEM cascade (`core/tenant_config.py`), so the shape
 * is load-bearing configuration, not documentation.
 *
 * One classification task, e.g. the six GLiGuard moderation tasks. A type alias
 * (like `TtsVoiceBinding`) so it keeps an implicit index signature and stays
 * assignable to `InputJsonValue`.
 */
/**
 * The CLINICAL TAXONOMY a token-classification (NER) checkpoint executes against
 * . `apps/nlp` used to carry all four of these as Python
 * literals or `TOKEN_CLASSIFIER_*` / `NLP_LINKER_*` env fields; rule 00
 * Principles names a threshold, taxonomy or label set as neither.
 *
 * It rides on the MODEL ROW rather than in a settings key because most of it IS
 * a property of the checkpoint — which labels it emits meaning "nothing", how
 * its subword pieces aggregate, which surface forms its NER can be expected to
 * produce. Re-pointing `nlp.ner` at a different checkpoint therefore swaps the
 * taxonomy with it, instead of leaving a service-keyed knob pointed at the old
 * model's conventions.
 *
 * The gateway resolves it (`resolveNerModelInjection`, SYSTEM-pinned per
 * decision D-4: nlp models are PLATFORM-SHARED) and injects it verbatim as
 * `clinical_taxonomy`. An absent SECTION disables the pass it governs in the
 * executor — it is never backfilled with a literal.
 */
export type OntologyVocabularyEntry = {
  /** Surface forms, matched after normalization (case/punctuation/subword markers). */
  aliases: string[];
  umls_cui?: string;
  snomed_code?: string;
  rxnorm_code?: string;
  icd_code?: string;
  loinc_code?: string;
};

export type VitalsRange = { min: number; max: number };

export type ClinicalTaxonomy = {
  /** The checkpoint's own NER contract. */
  tokenClassifier?: {
    /** HF pipeline aggregation: simple | first | max | average. */
    aggregationStrategy?: string;
    /** Labels this checkpoint emits that mean "nothing" (e.g. the BIO `O` tag). */
    ignoreLabels?: string[];
    /** Whether the ConText/NegEx assertion pass runs over recognized spans. */
    assertionEnabled?: boolean;
  };
  /** Deterministic ontology linker: gate, floor, and the crosswalk itself. */
  linker?: {
    enabled?: boolean;
    confidenceFloor?: number;
    vocabulary?: OntologyVocabularyEntry[];
  };
  /**
   * Physiologic plausibility bands. A parsed vital outside its band is DISCARDED
   * (never clamped); a vital with no band configured is never emitted at all, so
   * a paediatric or neonatal deployment retunes these rather than shipping a
   * fork of the extractor.
   */
  vitals?: {
    systolic?: VitalsRange;
    diastolic?: VitalsRange;
    heartRate?: VitalsRange;
    spo2?: VitalsRange;
    temperatureC?: VitalsRange;
    weightKg?: VitalsRange;
  };
  /** ConText/NegEx pre-trigger lexicon, keyed by the AssertionStatus it implies. */
  assertion?: {
    triggers?: Record<string, string[]>;
    /** Words or punctuation that end a trigger's scope inside a sentence ("No fever but a cough"). */
    terminators?: string[];
    /** Phrases that apply only directly after the mention ("Itching no."), keyed by AssertionStatus. */
    postTriggers?: Record<string, string[]>;
    /** A mention inside a question takes its status from the answer turn. */
    question?: {
      marker?: string;
      answerSpeakers?: string[];
      answers?: Record<string, string[]>;
      unanswered?: string;
    };
  };
  /** Per-label span rules, applied only when a caller asks (`apply_label_validators`). */
  labelValidators?: Record<
    string,
    {
      acceptDigits?: boolean;
      resultWords?: string[];
      cues?: string[];
      cueWindowChars?: number;
      rejectSpans?: string[];
      rejectTerms?: string[];
      rejectCues?: string[];
    }
  >;
};

/**
 * The MiniCheck calibration gate's ground truth , for an NLI
 * entailment checkpoint. `apps/nlp` keeps the ADAPTER (the `'predict: '`
 * template and the 3/209 label-token read) in code — no other value of those
 * makes it work — but refuses to load a row whose declared `adapter` is
 * something else, or which declares no calibration at all. The bounds and the
 * reference pair are configuration because they depend on the specific build
 * AND its quantisation: tolerances measured on a Q6 GGUF are meaningless for a
 * Q4 one, and a re-published model card changes the reference probabilities.
 */
export type EntailmentCalibration = {
  adapter: string;
  labelTokenNo: number;
  labelTokenYes: number;
  supportedMin: number;
  unsupportedMax: number;
  document: string;
  supportedClaim: string;
  unsupportedClaim: string;
};

export type LabelTaxonomyTask = {
  labels: string[];
  multi_label?: boolean;
  cls_threshold?: number;
  /** TASK-1049 R2 — a seq-cls task's "clean" classes (`apps/nlp` `seq_cls_guard.py` refuses a task without them). */
  benign_labels?: string[];
};

/**
 * TASK-1050 — the per-check borderline band `{checkId: {low, high}}` (`judgeBands`, README §3.1 / OD-42),
 * the one object-valued guardrail policy key. `low === high` is an EMPTY band: the judge is never consulted.
 */
export type GuardrailJudgeBandsSeed = Record<string, { low: number; high: number }>;

/** TASK-1150 — `piiStructuredRules`, the deterministic PII rules on the `guardrail.pii` row. */
export type GuardrailPiiRulesSeed = { rules: readonly Record<string, string | number | boolean>[] };

/** One `metaData.policy` value: criteria text, a number, a string list, the band map, or the PII rules. */
export type GuardrailPolicySeedValue = string | number | readonly string[] | GuardrailJudgeBandsSeed | GuardrailPiiRulesSeed;

/**
 * `AiModel._metadata.judge` as the seed writes it — structurally `AiModelJudgeMetadata` of
 * `@arcaai/types` (a type alias, not that interface, so it keeps an implicit index signature and stays
 * assignable to Prisma's `InputJsonValue`, like `AiModelCapabilityFlags`). The seed tests run
 * `judgeMetadataProblems` over every seeded value, so the two cannot drift.
 */
export type AiModelJudgeSeed = {
  protocol: JudgeProtocol;
  lanes: GuardrailJudgeLane[];
  categoryMap?: Record<string, { lane: GuardrailJudgeLane; category: string }>;
  tiers?: { Safe: 'pass'; Controversial: 'pass' | 'warn' | 'block'; Unsafe: 'flag' };
};

/**
 * Extraction rows use `labels`; classification rows use `tasks` (+
 * `benignLabels`); the joint checkpoint carries both, which is exactly what
 * makes it the joint checkpoint. Fields are optional so both shapes are
 * expressible on one type.
 */
export type LabelTaxonomy = {
  threshold?: number;
  labels?: string[];
  benignLabels?: string[];
  tasks?: Record<string, LabelTaxonomyTask>;
  /**
   * TASK-1074 — NER label correction: `{ <TARGET_LABEL>: { terms, from? } }` — a mention whose
   * normalised text is one of `terms`, labelled one of `from` (any label when absent), is shown as
   * `<TARGET_LABEL>` (`readNerLabelRules` → `sanitizeLiveEntities`). Declares no classification, so a
   * lexicon-only taxonomy keeps a NER row a token classifier and carries no `labelTaxonomyDefaults`.
   */
  lexicon?: Record<string, { terms: string[]; from?: string[] }>;
  /**
   * TASK-1075 — NER Key Findings hygiene (`readNerEntityHygiene` → `sanitizeLiveEntities`): generic
   * single tokens that are no finding unless the lexicon labels them, filler words a span may add
   * without becoming more specific, the minimum length of a digit-free span, and which label a text
   * keeps when NER returns it under several (earlier wins). Declares no classification either.
   */
  stoplist?: string[];
  fillerWords?: string[];
  minChars?: number;
  labelPrecedence?: string[];
  /** TASK-1077: labels dropped unless the span carries a lexicon term (e.g. DETAILED_DESCRIPTION). */
  dropLabels?: string[];
  /** TASK-1077: label given to a mention the note states as an allergy, and the cues that mark it. */
  allergyLabel?: string;
  allergyCues?: string[];
  allergyFrom?: string[];
  /** TASK-1077: a ratio (e.g. 150/95) is served only when one of these cues names it. */
  valueContextCues?: string[];
  /** TASK-1078: label of the one vital chip a blood pressure becomes, and the prefix it is shown with ("BP 150/95"). */
  vitalLabel?: string;
  vitalPrefix?: string;
};

/**
 * What `apps/nlp` may ask a checkpoint to DO. Declared here, on the row, so the
 * service never branches on a model id — the capability envelope is
 * configuration, and a selection pointing a `classify_text` task at an
 * extraction-only row is wrong at the catalog, not at inference time.
 * proved this is load-bearing: every checkpoint ANSWERS every verb,
 * so a wrong selection mis-answers confidently instead of failing.
 */
export type AiModelCapability = 'extract_entities' | 'classify_text';

/** Historical alias — same closed set. */
export type NlpModelCapability = AiModelCapability;

/**
 * finding F-32 — which GENERATION hyper-parameters a catalogue row, as served by its
 * provider, actually accepts.
 *
 * The vocabulary is `GENERATION_HYPERPARAMETERS` from `@arcaai/workflow-contract`, restated here
 * for the same reason `AiModelCapability` is a literal union rather than an import: this seed
 * module is a database-package leaf and must not depend on the workflow contract. Parity is
 * asserted by test rather than trusted to this comment.
 *
 * ## Why this is a ROW and not a table in TypeScript
 *
 * Provider capabilities are CONFIG. A per-provider `switch` in application code would be exactly
 * the hardcoded configuration `00-project-context.md` §Configuration Principles rule 1 forbids,
 * and it could never express a tenant's own endpoint — a tenant running vLLM behind
 * `AiProviderConnection` may well accept parameters the platform's managed default does not. It
 * lives on `_metadata` alongside `labelTaxonomy` (guardrail), `clinicalTaxonomy` (nlp) and
 * `entailment`, all of which are model-declared descriptors resolved through the SAME tenant →
 * SYSTEM cascade that chose the model. `_metadata` is a `Json?` column, so carrying one more
 * descriptor needs no migration.
 *
 * ## ABSENT is "unknown", not "unsupported"
 *
 * Omitting the key means nobody has profiled this row. `hyperparameterCapabilityProblems` then
 * emits a WARNING, never an ERROR — refusing every graph bound to an unprofiled configuration
 * would block the platform on data entry rather than on a real conflict. Declaring the key is
 * what makes the gate bite.
 *
 * ## What the platform can actually serve today
 *
 * `apps/text`'s generation plane forwards three parameters to every adapter — `temperature`,
 * `max_tokens`, `top_p` (`apps/text/src/text/core/defaults.py`). Since TASK-1001 (OD-10) it also
 * forwards `frequency_penalty` / `presence_penalty`, but only engines that ACCEPT a penalty may
 * declare `frequencyPenalty` / `presencePenalty` — an engine that refuses them (e.g. an Azure
 * GPT-5 reasoning deployment) would turn a published value into a provider 400. `seed` and
 * `stopSequences` still reach no provider. The seeded sets and the per-engine reasoning live in
 * `llm.ts` (`TEXT_PLANE_GENERATION_PARAMS`, `OPENAI_COMPAT_PENALTY_PARAMS`).
 */
export type GenerationParamName =
  | 'temperature'
  | 'maxTokens'
  | 'topP'
  | 'frequencyPenalty'
  | 'presencePenalty'
  | 'stopSequences'
  | 'seed'
  /** TASK-891's `parameters.generation.reasoning`. It does NOT ride the resolved parameter set —
   *  it travels as its own `GenerateRequest.reasoning` posture (TASK-970) and each adapter
   *  renders it into that engine's own parameter. Declare it on any row whose engine can express
   *  the posture: `tests/contracts/reasoning-posture.fixture.json` `support` is the truth table,
   *  and only `llama_cpp` / `bedrock` are `unsupported` there. (Before TASK-970 this said to
   *  declare it ONLY on OpenAI-compatible rows, because they were the only adapters that
   *  forwarded the old `extra.reasoning_effort` ride-along — that is no longer true and following
   *  it would wrongly exclude Ollama, Anthropic and Vertex.) */
  | 'reasoning';

/** Shape of one `DEFAULT_AI_MODELS` seed row. */
export interface AiModelSeed {
  id: string;
  tenantId: string;
  name: string;
  slug: string;
  description: string;
  category: (typeof ModelCategory)[keyof typeof ModelCategory];
  taskType: (typeof ModelTaskType)[keyof typeof ModelTaskType];
  modelType: (typeof ModelType)[keyof typeof ModelType];
  source: (typeof AiModelSource)[keyof typeof AiModelSource];
  sourceUri: string;
  sourceRevision: string;
  format: (typeof AiModelFormat)[keyof typeof AiModelFormat];
  // ── TASK-860 registry identity ───────────────────────────────────────────
  /** Serving library — the Hub's `library_name` facet; loader selection. */
  libraryName: AiModelLibrary;
  /** Workload that executes the row. */
  servedBy: AiModelServedBy;
  deploymentKind: (typeof AiDeploymentKind)[keyof typeof AiDeploymentKind];
  /**
   * The ROUTED id — what goes on the wire for a CLOUD row or an engine-served
   * (LM Studio / Ollama / vLLM) row. TASK-890 made this the id routing reads;
   * `sourceUri` keeps its LOCATOR meaning (the Hub artifact the publisher
   * fetches, `metaData.hubArtifact` below). Omitted on a SELF_HOSTED row whose
   * identity IS its bucket prefix — there is no wire id to send.
   */
  wireModelId?: string;
  /** Model-card licence identifier (Hub spelling: `apache-2.0`, `mit`, `gemma`, …). */
  license?: string;
  /** Hub gated / click-through repo — the publisher needs the SYSTEM token. */
  gated?: boolean;
  /** Upstream base checkpoint (`snakers4/silero-vad` for a mirror, the un-quantised repo for a GGUF). */
  baseModel?: string;
  /** ISO 639-1 codes, model-card order. */
  languages?: string[];
  /**
   * Single file a single-file loader opens inside the published prefix
   * (whisper.cpp `ggml-*.bin`, llama.cpp `*.gguf`). DELIBERATELY unset in the
   * seed: the publisher discovers the real filename from the repo listing and
   * writes it back; a hand-typed name that drifts from the repo is worse than
   * none. The mount path a resolver reads is DERIVED from this plus
   * `bucketPrefix` — TASK-890 dropped the stored `localPath` column entirely.
   */
  primaryObject?: string;
  /** Rows with nothing in the bucket (cloud, package-bundled weights) seed NOT_APPLICABLE. */
  availability?: (typeof AiModelAvailability)[keyof typeof AiModelAvailability];
  /**
   * Platform-default election per task (README §3.6). At most one enabled row per task. SEED-LOCAL since
   * TASK-1166 OD-16 dropped the `AiModel` column: never persisted; `seedAiRoutingPolicy` turns the three
   * chain kinds (TEXT_GENERATION, SPEECH_TO_TEXT, TEXT_TO_SPEECH) into SYSTEM `AiRoutingPolicy` elections.
   * The other kinds are recorded here for the catalogue tests only; their routing elections are slug-pinned
   * in `SYSTEM_TASK_DEFAULT_ROUTING`.
   */
  isPlatformDefaultFor?: (typeof AiTaskKind)[keyof typeof AiTaskKind][];
  /** Canonical serving provider. */
  provider: AiModelProvider;
  /** Model architecture family (nullable — engines without one use null). */
  architecture: string | null;
  memorySizeMb: number;
  computeType: string;
  tags: string[];
  /**
   * Per-model extras: TTS `{voices}`, Azure LLM `{azureDeployment}`, guardrail
   * `{policy}` — `apps/guardrail/src/guardrail/core/policy.py`'s
   * governed key table, resolved through the same tenant → SYSTEM cascade as
   * model selection; a key declared `failMode: closed` there — e.g.
   * `medicalValidationCriteria` — is NOT a code default and MUST be seeded here
   * or the resolving endpoint fails closed with 503), and — for the NLP safety
   * plane — the capability envelope, languages and label taxonomy
   * that keep model ids and label sets out of Python.
   */
  metaData?: {
    /**
     * The Hub repo the PUBLISHER fetches for an LM Studio row, where
     * `sourceUri` is still the engine-host wire id (see `wireModelId`).
     */
    hubArtifact?: string;
    /**
     * TASK-880 — ASR decode geometry, carried to `apps/stt` on
     * `ResolvedAsrSpec.models.asr.metadata`. It replaces the platform keys
     * `stt.whisperCpp.maxAudioSeconds` and `stt.streaming.partialWindowS`, which
     * applied ONE number to every engine on the box; these describe a MODEL, so a
     * fallback chain now decodes on its own window instead of the primary's.
     *
     * This is `AiModelAsrProfile` from `@arcaai/types` BY REFERENCE, never a copy.
     * It used to be a hand-maintained duplicate carrying only the two window
     * members, and it drifted twice: TASK-934 added `decoding` / `initialPrompt`
     * to the canonical type and TASK-935 seeded `decoding.hotwords`, but neither
     * widened the duplicate — so the seed rows below stopped type-checking against
     * their own row shape. Widen the type in `@arcaai/types`, not here.
     */
    asr?: AiModelAsrProfile;
    /**
     * TASK-880 — speaker-embedding geometry. `dimension` is the vector width the row
     * emits, and it is LOAD-BEARING: `buildResolvedAsrSpec` REFUSES an agent whose
     * `models.embedding` declares a width the deployed `UserVoiceProfile.embedding`
     * column cannot hold, rather than shipping a spec whose every enrollment fails.
     */
    embedding?: { dimension?: number };
    voices?: TtsVoiceBinding[];
    azureDeployment?: string;
    ttsProvider?: string;
    policy?: Record<string, GuardrailPolicySeedValue>;
    /**
     * TASK-1050 (README §11.3 C, OD-33) — the FACTORY DEFAULT of every `policy` key, seed-owned and
     * never written by the API. `POST admin/guardrail/policy-keys/:key/reset` copies default → current.
     * Always an equal, separate object beside `policy` on the rows the seed ships one for.
     */
    policyDefaults?: Record<string, GuardrailPolicySeedValue>;
    /**
     * TASK-1050 (README §12.2) — the judge capability declaration (`AiModelJudgeMetadata` of
     * `@arcaai/types`, validated by `judgeMetadataProblems`): which judge protocol the row speaks,
     * which lanes it may be selected for and, for a native guard, how its verdict maps onto ours.
     */
    judge?: AiModelJudgeSeed;
    /** TASK-1050 — the factory default of `judge`, the same contract as `policyDefaults`. */
    judgeDefaults?: AiModelJudgeSeed;
    languages?: string[];
    /**
     * Two shapes share this key, by row: the NLP verb array (`extract_entities` / `classify_text`,
     * the `apps/nlp` envelope) on the three guardrail / classifier checkpoints, and — from
     * TASK-1036 — the flag descriptor (`ai-models/capabilities.ts`) on every other row.
     */
    capabilities?: AiModelCapability[] | AiModelCapabilityFlags;
    labelTaxonomy?: LabelTaxonomy;
    /**
     * TASK-1050 (W2h round 2) — the factory default of `labelTaxonomy`, seed-owned, the same shape (a deep copy).
     * A platform admin edits `labelTaxonomy.threshold` and `tasks.<task>.cls_threshold`; Reset reads them back
     * from here. Seeded on every row that carries a `labelTaxonomy` (`ai-models/nlp.ts`).
     */
    labelTaxonomyDefaults?: LabelTaxonomy;
    clinicalTaxonomy?: ClinicalTaxonomy;
    entailment?: EntailmentCalibration;
    supportedGenerationParams?: GenerationParamName[];
    /**
     * The context window this row is SERVED with, in tokens (owner directive 2026-09-18:
     * every text-generation task runs against a declared window).
     *
     * A platform declaration, not a vendor maximum: `gemma-4-e2b-it-qat` can load at 131,072,
     * and the number here is the one the deployment actually loads it at
     * (`LMS_CONTEXT` -> `lms load --context-length`). The two must agree, because this is what
     * the live lane budgets against before it dispatches — declaring more than is served turns
     * a pre-dispatch check into a 422 from the engine, which is the failure it exists to
     * prevent.
     */
    contextLength?: number;
    /**
     * TASK-996 (owner decision D-7) — the LOAD-TIME serving profile: the context
     * window and decode slots the engine is loaded with, flash attention,
     * KV-cache quantization, and which GPU(s) this model may use.
     *
     * The other half of the `contextLength` pair above, and the reason they are
     * two fields: `contextLength` is what callers are TOLD they may use,
     * `serving.contextLength` is what the engine is LOADED with. The invariant
     * is one-directional — declaring more than is served turns a pre-dispatch
     * budget check into an `exceed_context_size_error` from the engine. Seeded
     * rows are held to it by `lm-studio-serving-lockstep.task996.test.ts`.
     *
     * This is `AiModelServingProfile` from `@arcaai/types` BY REFERENCE, never a
     * copy — the same rule, and for the same reason, as `asr` above: the
     * hand-maintained duplicate of that type drifted twice. Widen the type in
     * `@arcaai/types`, not here.
     *
     * A row that declares NOTHING here inherits the platform default from the
     * settings registry (`lmStudio.serving.*`), resolved by
     * `resolveServingProfile` — configuration cascades and widens only on
     * absence. Nothing here is ever cloned into a tenant.
     *
     * TASK-1021 (D-11) — a vLLM-served row declares its ENGINE sizing on the same
     * key (`AiModelEngineServingFacts`: `vramGiB`, `maxNumSeqs`, `enforceEager`),
     * also by reference.
     */
    serving?: AiModelServingProfile & AiModelEngineServingFacts;
    /**
     * TASK-1055 (OD-4) — the model's DEFAULT placement: where a residency load with no `device` goes
     * (`gpu<N>` / `multi` / `cpu`; read by `defaultDeviceOf` in the gateway's model-residency service,
     * written there by `makeDefault`). The seed declares the owner's factory layout; a reseed never
     * overwrites a stored value (`ADMIN_EDITABLE_METADATA_KEYS`). For an LM Studio row it names the same
     * card as `serving.gpuSplit`, which is what the boot plan preloads on.
     */
    residency?: { defaultDevice?: `gpu${number}` | 'multi' | 'cpu' };
  };
  /** Only set when a row must seed in a non-default status (indic-f5). */
  resourceStatus?: ResourceStatusType;
}

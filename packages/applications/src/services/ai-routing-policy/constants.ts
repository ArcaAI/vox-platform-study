import { AiTaskKind, ModelTaskType } from '@arcaai/domains';

/**
 * The AI tasks whose provider + model are selected through `AiRoutingPolicy`
 * rows — the ELECTED default (`isDefault`) of the winning tier, resolved
 * request tenant → SYSTEM by `AiRoutingPolicyService.resolveDefault`.
 *
 * TASK-881 re-homed this vocabulary from the retired `AiTaskDefault` facade
 * and REMOVED the five `text.*` keys (`text.live`, `text.finalize`,
 * `text.test` and the two `.fallback` variants): text generation selects
 * through the tenant's assigned `TEXT_GENERATION` agent (TASK-876), so a
 * routing key for it had nothing left to select. The `text.live` /
 * `text.finalize` / `text.test` strings survive elsewhere ONLY as a workflow
 * node's `taskKey` config — a prompt-binding and telemetry role, never a
 * selector.
 *
 * Extensible: a new key is added here AND classified in
 * {@link AI_TASK_KIND_BY_TASK_KEY} (the `Record<AiTaskKey, …>` makes forgetting
 * a compile error), then seeded as a SYSTEM election in
 * `seed/16-ai-routing-policy.ts` or recorded in its exemption list.
 *
 * Per key:
 *   - `guardrail.validate` — the guardian LLM (medical validation screen).
 *   - `guardrail.safety` — the GLiGuard content-safety detector.
 *   - `guardrail.injection` — the prompt-injection classifier guardrail sends
 *     `jailbreak_detection` to (TASK-1049 R1: Prompt Guard 2 86M).
 *   - `guardrail.groundedness` — the MiniCheck NLI fact-checker.
 *   - `guardrail.pii` / `guardrail.pii.spans` — the PII redaction selections
 *     guardrail's own SQL resolves (`core/tenant_config.py`).
 *   - `nlp.ner` — clinical NER (`/classify/tokens`).
 *   - `nlp.classification` / `nlp.diagnosis` / `nlp.sentiment` /
 *     `nlp.toxicity` — the FIXED-taxonomy classifiers served by the same
 *     generic `/classify/text` path.
 *   - `nlp.topic` / `nlp.intent` — the OPEN-taxonomy labels `/classify/topic`
 *     and `/classify/intent` delegate to `text`'s `/generate` (TASK-1016, owner
 *     decision OD-1a). The label list is tenant CONTENT
 *     (`TenantNlpTaskInstructions`); the model is this election.
 *   - `harness.judge` — the LLM-as-judge.
 *   - `vlm.extract` — TEXT's vision capability (image → text). No deployable
 *     vision model is loaded; it stays vocabulary because the seed exemption
 *     records that open owner decision.
 *   - `text.generation` / `stt.transcribe` / `tts.synthesize` — TASK-1150 (OD-4). NOT a selector:
 *     the agent still selects its model. These elect the model a chain falls to after the agent's
 *     own fallback list, tenant first, then platform.
 */
export const AI_TASK_KEYS = [
  'guardrail.validate',
  'guardrail.safety',
  'guardrail.groundedness',
  'guardrail.pii',
  'guardrail.pii.spans',
  // TASK-1049 R1 / TASK-1050 §10.3 — the injection classifier (`jailbreak_detection`).
  'guardrail.injection',
  // TASK-1050 (README §12.2) — the model per safety-judge lane, mirroring `GUARDRAIL_JUDGE_TASK_KEYS`
  // (`@arcaai/types`). A binding is valid only for a model whose `_metadata.judge` declares the lane.
  'guardrail.judge.injection',
  'guardrail.judge.unsafe_content',
  'guardrail.judge.clinical_safety',
  'guardrail.judge.leakage',
  'nlp.ner',
  'nlp.classification',
  'nlp.diagnosis',
  'nlp.sentiment',
  'nlp.toxicity',
  'nlp.topic',
  'nlp.intent',
  'harness.judge',
  'vlm.extract',
  // TASK-1150 (OD-4) — the task defaults a failed agent model falls to.
  'text.generation',
  'stt.transcribe',
  'tts.synthesize',
] as const;

export type AiTaskKey = (typeof AI_TASK_KEYS)[number];

/**
 * taskKey → the CANONICAL TASK TAXONOMY the key belongs to.
 *
 * This is the mapping `AiRoutingPolicy.taskKind` is derived from — DERIVED at
 * write time, never taken from a request, so the two axes cannot drift. The
 * SQL `CASE` in the `task_843_ai_task_taxonomy` migration was its twin at the
 * time; `ai-task-kind.test.ts` reads that migration and fails if the surviving
 * keys disagree.
 *
 * The taxonomy is COARSER than the key vocabulary by design (four `nlp.*`
 * classifiers share one kind), so a "one default per task" constraint keys on
 * `taskKey`, never on `taskKind` alone.
 */
export const AI_TASK_KIND_BY_TASK_KEY: Record<AiTaskKey, AiTaskKind> = {
  // Safety moderation — `guardrail.validate` is the granite-guardian screen,
  // `guardrail.safety` the GLiGuard moderation head. Same task, two models.
  'guardrail.validate': AiTaskKind.CONTENT_SAFETY,
  'guardrail.safety': AiTaskKind.CONTENT_SAFETY,
  // TASK-1049 R1 — prompt-injection detection is content-safety moderation too, on its own model.
  'guardrail.injection': AiTaskKind.CONTENT_SAFETY,
  // NLI/entailment fact-checking is its own task, not a generic classification:
  // it scores a claim AGAINST a source, and no other key does that.
  'guardrail.groundedness': AiTaskKind.GROUNDEDNESS,
  // PII span extraction. Distinct from NER despite sharing
  // `ModelTaskType.TOKEN_CLASSIFICATION` — different models, and PII redaction
  // is a PHI control with platform-shared (never BYO) selection.
  'guardrail.pii': AiTaskKind.PII_DETECTION,
  'guardrail.pii.spans': AiTaskKind.PII_DETECTION,
  // TASK-1050 — the four safety-judge lanes are content-safety moderation, like `guardrail.validate`.
  'guardrail.judge.injection': AiTaskKind.CONTENT_SAFETY,
  'guardrail.judge.unsafe_content': AiTaskKind.CONTENT_SAFETY,
  'guardrail.judge.clinical_safety': AiTaskKind.CONTENT_SAFETY,
  'guardrail.judge.leakage': AiTaskKind.CONTENT_SAFETY,
  'nlp.ner': AiTaskKind.NAMED_ENTITY_RECOGNITION,
  // The four keys served by the same generic `/classify/text` path.
  'nlp.classification': AiTaskKind.TEXT_CLASSIFICATION,
  'nlp.diagnosis': AiTaskKind.TEXT_CLASSIFICATION,
  'nlp.sentiment': AiTaskKind.TEXT_CLASSIFICATION,
  'nlp.toxicity': AiTaskKind.TEXT_CLASSIFICATION,
  // TASK-1016 (OD-1a): the open-taxonomy labels are GENERATED by an LLM through
  // `text` — not an encoder head — so their kind is TEXT_GENERATION. The
  // task_843 backfill recorded TEXT_CLASSIFICATION while they were unregistered;
  // `ai-task-kind.test.ts` names that reclassification explicitly.
  'nlp.topic': AiTaskKind.TEXT_GENERATION,
  'nlp.intent': AiTaskKind.TEXT_GENERATION,
  // A text-generation model doing LLM-as-judge.
  'harness.judge': AiTaskKind.TEXT_GENERATION,
  // Image + text in, text out. Not TEXT_GENERATION: the binding needs a vision
  // model, and a text-only provider cannot serve it.
  'vlm.extract': AiTaskKind.VISION_EXTRACTION,
  'text.generation': AiTaskKind.TEXT_GENERATION,
  'stt.transcribe': AiTaskKind.SPEECH_TO_TEXT,
  'tts.synthesize': AiTaskKind.TEXT_TO_SPEECH,
};

/**
 * taskKey → the `AiModel.taskType`s a model bound to that key may declare.
 *
 * Re-homed by TASK-888 from the retired `AiTaskDefault` facade, whose
 * `upsertRow` refused a slug whose registry row declared an incompatible task
 * type. `AiRoutingPolicyService` inherited the vocabulary but not the check, so
 * for one wave a routing row could elect (say) a span extractor as the
 * `harness.judge` default and the failure surfaced at inference time as an
 * unusable model instead of at write time as a rejected request.
 *
 * A SET per key, not a single value, for two reasons. One task genuinely admits
 * two model shapes: content-safety heads ship both as text classifiers
 * (`gliguard-llm-guardrails-300m`, the seeded `guardrail.safety` default) and as
 * token classifiers (`gliner2-guardrails-*`), and a single-valued map is what
 * made the retired one WRONG — it declared `guardrail.safety` as
 * TOKEN_CLASSIFICATION while the seeded default has been TEXT_CLASSIFICATION.
 * And a set states the widening explicitly at the one place it is decided
 * rather than by relaxing a check at a call site.
 *
 * COARSER than {@link AI_TASK_KIND_BY_TASK_KEY} in a different direction: the
 * kind is the taxonomy an operator reasons in, this is the mechanical
 * compatibility the registry can check. Neither derives the other.
 *
 * Every seeded SYSTEM election satisfies this map, pinned by
 * `tests/contracts/routing-task-model-compatibility.contract.test.ts`.
 */
export const AI_TASK_MODEL_TASK_TYPES: Record<AiTaskKey, readonly ModelTaskType[]> = {
  // The granite-guardian medical-validation screen — a purpose-typed guardian
  // model, not a generic classifier.
  'guardrail.validate': [ModelTaskType.GUARDRAIL],
  // Content-safety moderation, served by either head shape (see above).
  'guardrail.safety': [ModelTaskType.TEXT_CLASSIFICATION, ModelTaskType.TOKEN_CLASSIFICATION],
  // TASK-1049 R1 — a SEQUENCE classifier scoring `jailbreak_detection` (`llama-prompt-guard-2-86m`, seq-cls
  // on `apps/nlp`'s transformers runtime). A span extractor or a generation model cannot answer it.
  'guardrail.injection': [ModelTaskType.TEXT_CLASSIFICATION],
  // NLI entailment: scores a claim against a source. `minicheck-flan-t5-large`.
  'guardrail.groundedness': [ModelTaskType.TEXT_CLASSIFICATION],
  // PII SPAN extraction — a span offset is a token-level output.
  'guardrail.pii': [ModelTaskType.TOKEN_CLASSIFICATION],
  'guardrail.pii.spans': [ModelTaskType.TOKEN_CLASSIFICATION],
  // TASK-1050 — a guardian checkpoint (granite) or a generative guard (Qwen3Guard-Gen). The task type is a
  // coarse first gate; the real one is the lane declared in `_metadata.judge` (`assertModelSupportsLane`).
  'guardrail.judge.injection': [ModelTaskType.GUARDRAIL, ModelTaskType.TEXT_GENERATION],
  'guardrail.judge.unsafe_content': [ModelTaskType.GUARDRAIL, ModelTaskType.TEXT_GENERATION],
  'guardrail.judge.clinical_safety': [ModelTaskType.GUARDRAIL, ModelTaskType.TEXT_GENERATION],
  'guardrail.judge.leakage': [ModelTaskType.GUARDRAIL, ModelTaskType.TEXT_GENERATION],
  'nlp.ner': [ModelTaskType.TOKEN_CLASSIFICATION],
  // The four keys served by the same generic `/classify/text` path.
  'nlp.classification': [ModelTaskType.TEXT_CLASSIFICATION],
  'nlp.diagnosis': [ModelTaskType.TEXT_CLASSIFICATION],
  'nlp.sentiment': [ModelTaskType.TEXT_CLASSIFICATION],
  'nlp.toxicity': [ModelTaskType.TEXT_CLASSIFICATION],
  // TASK-1016 (OD-1a): a generation model answering with one label from the
  // tenant's list — `text` serves it, so it must be a TEXT_GENERATION model.
  'nlp.topic': [ModelTaskType.TEXT_GENERATION],
  'nlp.intent': [ModelTaskType.TEXT_GENERATION],
  // LLM-as-judge: a generation model reading a rubric.
  'harness.judge': [ModelTaskType.TEXT_GENERATION],
  // Image + text in, text out. A text-only model cannot serve it.
  'vlm.extract': [ModelTaskType.IMAGE_TEXT_TO_TEXT],
  'text.generation': [ModelTaskType.TEXT_GENERATION],
  'stt.transcribe': [ModelTaskType.AUTOMATIC_SPEECH_RECOGNITION],
  'tts.synthesize': [ModelTaskType.TEXT_TO_SPEECH],
};

/**
 * The canonical task kind for `taskKey`, or `null` when the key is unknown.
 *
 * Returns `null` rather than guessing: provider/model selection is
 * `failMode: 'closed'` platform-wide, so "nobody classified this" must stay
 * distinguishable from "classified as X".
 */
export function resolveAiTaskKind(taskKey: string): AiTaskKind | null {
  return (AI_TASK_KIND_BY_TASK_KEY as Record<string, AiTaskKind>)[taskKey] ?? null;
}

/**
 * Task-key prefixes whose selection is PLATFORM-ONLY: writes are super-admin
 * only (every `AiRoutingPolicy` write already is), and the runtime READ pins
 * to the SYSTEM tier — a tenant row for one of these never wins and never
 * vetoes (`ResolveDefaultOptions.systemOnly`). Tenants only USE the platform
 * default for these surfaces.
 *
 * - `nlp.` and `harness.` — the platform's own inference and judgement.
 * - `guardrail.` — owner decision #3 of 2026-09-05 (TASK-872): guardrail is
 *   built-in and platform-only. It gates every text-generation request before
 *   send and every response after receive, for built-in and BYO providers
 *   alike, so which model does the gating is a property of the PLATFORM's
 *   safety plane and not a tenant's choice of vendor.
 *
 * `vlm.extract` is deliberately NOT here — it lives in TEXT's own adapter
 * framework, the same governance class the tenant-configurable `text.*` keys
 * had before TASK-876 moved text selection onto the agent.
 */
export const SUPER_ADMIN_ONLY_TASK_PREFIXES = ['nlp.', 'harness.', 'guardrail.'] as const;

/**
 * TASK-1150 AC-38 — the ONLY keys a tenant admin reads and writes, on its OWN tenant. They are the
 * task defaults a chain falls to (OD-4), so a tenant's opinion here selects a model for itself and
 * nothing else. Every other key stays a super-admin write, whatever its prefix (`vlm.extract` too).
 */
export const TENANT_ELECTABLE_TASK_KEYS = ['text.generation', 'stt.transcribe', 'tts.synthesize'] as const;

export function isTenantElectableTaskKey(taskKey: string): boolean {
  return (TENANT_ELECTABLE_TASK_KEYS as readonly string[]).includes(taskKey);
}

/**
 * TASK-1050 (OD-39) — `managedBy` on a listed routing row whose selection is owned by `/guardrails/control`
 * (every `guardrail.*` key). `/ai-providers` renders such a row read-only with a deep link: one authoritative
 * editor per backend resource (rule 13).
 */
export const GUARDRAIL_CONTROL_MANAGED_BY = 'guardrail-control' as const;
export const GUARDRAIL_CONTROL_TASK_PREFIX = 'guardrail.';

/**
 * SUPER_ADMIN-only task keys that do NOT follow a locked PREFIX.
 *
 * EMPTY since TASK-872 and deliberately RETAINED: the shape it expresses (a
 * key-level lock inside an otherwise open prefix) recurs, and adding one here
 * is a one-line change where re-deriving the mechanism is not.
 */
export const SUPER_ADMIN_ONLY_TASK_KEYS: readonly string[] = [];

/**
 * True when `taskKey` is platform-only — by locked PREFIX, or by explicit KEY
 * for the exceptions a prefix cannot express.
 *
 * The single predicate every SYSTEM-only reader pins with
 * (`resolveDefault(…, { systemOnly: isSuperAdminOnlyTaskKey(key) })`), so one
 * edit here reaches all of them.
 */
export function isSuperAdminOnlyTaskKey(taskKey: string): boolean {
  return SUPER_ADMIN_ONLY_TASK_PREFIXES.some((p) => taskKey.startsWith(p)) || SUPER_ADMIN_ONLY_TASK_KEYS.includes(taskKey);
}

import type { AiTaskKind } from './generated/core-prisma-client/enums.js';

/**
 * `AiRoutingPolicy.taskKey` → `AiTaskKind` (TASK-1166 OD-16) — the ONE shared copy.
 *
 * It lives here, in `@arcaai/database`, because both of its readers need it and only this package
 * is below both: the seed (`seed/16-ai-routing-policy.ts`) stamps `taskKind` on the SYSTEM elections
 * it writes, and `@arcaai/domains` re-exports it beside `PLATFORM_DEFAULT_TASK_KEY_BY_KIND` so the
 * registry derives `isPlatformDefaultFor` from SYSTEM default routing rows: a model is the platform
 * default for kind K when it holds a live SYSTEM default row for ANY key that maps to K. The
 * application-layer `AI_TASK_KIND_BY_TASK_KEY` (`ai-routing-policy/constants.ts`) is pinned equal to
 * it by a parity test. A key absent here is unclassified (fail-closed), never guessed.
 */
export const AI_TASK_KIND_BY_ROUTING_TASK_KEY: Readonly<Record<string, AiTaskKind>> = Object.freeze({
  'harness.judge': 'TEXT_GENERATION',
  'vlm.extract': 'VISION_EXTRACTION',
  'nlp.ner': 'NAMED_ENTITY_RECOGNITION',
  'nlp.classification': 'TEXT_CLASSIFICATION',
  'nlp.diagnosis': 'TEXT_CLASSIFICATION',
  'nlp.sentiment': 'TEXT_CLASSIFICATION',
  'nlp.toxicity': 'TEXT_CLASSIFICATION',
  // TASK-1016 (OD-1a) — LLM generations delegated to `text`, not encoder heads.
  'nlp.topic': 'TEXT_GENERATION',
  'nlp.intent': 'TEXT_GENERATION',
  'guardrail.validate': 'CONTENT_SAFETY',
  'guardrail.safety': 'CONTENT_SAFETY',
  'guardrail.groundedness': 'GROUNDEDNESS',
  'guardrail.pii': 'PII_DETECTION',
  'guardrail.pii.spans': 'PII_DETECTION',
  // TASK-1049 R1 / TASK-1050 — the injection classifier and the four safety-judge lanes.
  'guardrail.injection': 'CONTENT_SAFETY',
  'guardrail.judge.injection': 'CONTENT_SAFETY',
  'guardrail.judge.unsafe_content': 'CONTENT_SAFETY',
  'guardrail.judge.clinical_safety': 'CONTENT_SAFETY',
  'guardrail.judge.leakage': 'CONTENT_SAFETY',
  // TASK-1150 (OD-4) — the task defaults a failed agent model falls to (the platform-default election keys).
  'text.generation': 'TEXT_GENERATION',
  'stt.transcribe': 'SPEECH_TO_TEXT',
  'tts.synthesize': 'TEXT_TO_SPEECH',
});

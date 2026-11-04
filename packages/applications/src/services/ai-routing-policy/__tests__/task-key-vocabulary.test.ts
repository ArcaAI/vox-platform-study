/**
 * TASK-881 — the AI task-key vocabulary lives with the routing policy.
 *
 * `AiRoutingPolicy` is the ONLY selection surface for the non-agent tasks
 * (guardrail, NLP, the harness judge). The `AiTaskDefault` facade and its
 * `models.<taskKey>` settings projection are gone, and the five `text.*` keys
 * went with them: text generation selects through the assigned
 * `TEXT_GENERATION` agent (TASK-876), so a routing key for it has nothing to
 * select. What remains is the vocabulary `assertKnownTaskKey` closes over and
 * the governance predicate the SYSTEM-only readers pin with.
 */
import { describe, expect, it } from 'vitest';
import { AiTaskKind, ModelTaskType } from '@arcaai/domains';
import {
  AI_TASK_KEYS,
  AI_TASK_KIND_BY_TASK_KEY,
  AI_TASK_MODEL_TASK_TYPES,
  isSuperAdminOnlyTaskKey,
  SUPER_ADMIN_ONLY_TASK_PREFIXES,
} from '../constants';
import { HOPE_SETTINGS_REGISTRY } from '../../settings-registry/registry';

const RETIRED_TEXT_KEYS = ['text.live', 'text.finalize', 'text.test', 'text.live.fallback', 'text.finalize.fallback'] as const;

const RETIRED_MODELS_DESCRIPTORS = [
  'models.guardrail.validate',
  'models.guardrail.safety',
  'models.guardrail.groundedness',
  'models.guardrail.pii',
  'models.nlp.ner',
  'models.nlp.diagnosis',
  'models.harness.judge',
  'models.text.live',
  'models.text.finalize',
  'models.text.test',
  'models.text.live.fallback',
  'models.text.finalize.fallback',
] as const;

describe('AI_TASK_KEYS — the routing-policy vocabulary', () => {
  it('is guardrail, nlp, harness.judge, vlm.extract and the three chain task defaults (TASK-1150)', () => {
    expect([...AI_TASK_KEYS].sort()).toEqual(
      [
        'guardrail.validate',
        'guardrail.safety',
        'guardrail.groundedness',
        'guardrail.pii',
        'guardrail.pii.spans',
        // TASK-1049 R1 / TASK-1050 §10.3 — the injection classifier (`jailbreak_detection` → Prompt Guard 2 86M).
        'guardrail.injection',
        // TASK-1050 (README §12.2) — the model per safety-judge lane.
        'guardrail.judge.injection',
        'guardrail.judge.unsafe_content',
        'guardrail.judge.clinical_safety',
        'guardrail.judge.leakage',
        'nlp.ner',
        'nlp.classification',
        'nlp.diagnosis',
        'nlp.sentiment',
        'nlp.toxicity',
        // TASK-1016 (OD-1a) — the open-taxonomy generations NLP delegates to text.
        'nlp.topic',
        'nlp.intent',
        'harness.judge',
        'vlm.extract',
        'text.generation',
        'stt.transcribe',
        'tts.synthesize',
      ].sort(),
    );
  });

  it.each(RETIRED_TEXT_KEYS)('%s is retired — text generation selects through the assigned agent', (key) => {
    expect(AI_TASK_KEYS as readonly string[]).not.toContain(key);
    expect(AI_TASK_KIND_BY_TASK_KEY as Record<string, unknown>).not.toHaveProperty(key);
  });

  it('registers no `smr.`-prefixed key (owner directive 2026-08-17), and `text.generation` is the only `text.` key (TASK-1150)', () => {
    expect(AI_TASK_KEYS.filter((k) => k.startsWith('smr.'))).toEqual([]);
    expect(AI_TASK_KEYS.filter((k) => k.startsWith('text.'))).toEqual(['text.generation']);
  });

  it('classifies every declared key', () => {
    expect(AI_TASK_KEYS.filter((k) => !AI_TASK_KIND_BY_TASK_KEY[k])).toEqual([]);
  });
});

describe('governance — who may write, and which tier the runtime reads', () => {
  it('locks the three platform-only prefixes (owner decision #3, 2026-09-05: guardrail is built-in and platform-only)', () => {
    expect([...SUPER_ADMIN_ONLY_TASK_PREFIXES].sort()).toEqual(['guardrail.', 'harness.', 'nlp.']);
  });

  it.each(['guardrail.validate', 'guardrail.safety', 'guardrail.injection', 'guardrail.groundedness', 'guardrail.pii', 'guardrail.pii.spans'])(
    '%s — the whole guardrail prefix is super-admin-only, PII keys included',
    (key) => {
      expect(isSuperAdminOnlyTaskKey(key)).toBe(true);
    },
  );

  it.each(['nlp.ner', 'nlp.classification', 'nlp.diagnosis', 'nlp.sentiment', 'nlp.toxicity', 'nlp.topic', 'nlp.intent', 'harness.judge'])(
    '%s is super-admin-only',
    (key) => {
      expect(isSuperAdminOnlyTaskKey(key)).toBe(true);
    },
  );

  it('vlm.extract is unlocked — TEXT-plane governance, no owner decision on a model yet', () => {
    expect(isSuperAdminOnlyTaskKey('vlm.extract')).toBe(false);
  });

  it.each(['text.generation', 'stt.transcribe', 'tts.synthesize'])('%s is unlocked: a tenant row wins at run time (TASK-1150 OD-4)', (key) => {
    expect(isSuperAdminOnlyTaskKey(key)).toBe(false);
  });
});

describe('guardrail.injection (TASK-1049 R1, TASK-1050 W4)', () => {
  it('is content-safety moderation served by a sequence classifier', () => {
    expect(AI_TASK_KIND_BY_TASK_KEY['guardrail.injection']).toBe(AiTaskKind.CONTENT_SAFETY);
    // Prompt Guard 2 86M is a seq-cls head (`ModelTaskType.TEXT_CLASSIFICATION`); a span extractor or a
    // generation model cannot answer `jailbreak_detection` with a score.
    expect(AI_TASK_MODEL_TASK_TYPES['guardrail.injection']).toEqual([ModelTaskType.TEXT_CLASSIFICATION]);
  });
});

describe('the models.* settings family is gone', () => {
  it.each(RETIRED_MODELS_DESCRIPTORS)('%s is absent from HOPE_SETTINGS_REGISTRY', (key) => {
    expect(HOPE_SETTINGS_REGISTRY.has(key)).toBe(false);
  });

  it('no descriptor under the `models.` prefix survives at all', () => {
    expect(HOPE_SETTINGS_REGISTRY.list().filter((d) => d.key.startsWith('models.'))).toEqual([]);
  });

  // The five keys TASK-872 left uncatalogued (`guardrail.pii.spans`,
  // `nlp.classification`, `nlp.sentiment`, `nlp.toxicity`, `vlm.extract`) had
  // no descriptor before and have none now; they stay vocabulary because the
  // seed's exemption list records the open owner decisions against them.
  it.each(['guardrail.pii.spans', 'nlp.classification', 'nlp.sentiment', 'nlp.toxicity', 'vlm.extract'])(
    '%s never had a descriptor and still has none',
    (key) => {
      expect(HOPE_SETTINGS_REGISTRY.has(`models.${key}`)).toBe(false);
    },
  );
});

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { AiTaskKind } from '@arcaai/domains';
import { describe, expect, it } from 'vitest';

import { AI_TASK_KEYS, AI_TASK_KIND_BY_TASK_KEY, resolveAiTaskKind } from '../constants';

/**
 * The canonical AI task taxonomy (moved from `ai-task-default/__tests__` by
 * TASK-881; the `AiTaskDefault` facade is gone, the taxonomy is the routing
 * policy's).
 *
 * The load-bearing test here is the migration-parity one: the backfill in
 * `task_843_ai_task_taxonomy/migration.sql` hand-writes the same taskKey →
 * kind mapping in SQL, and nothing but this test stops the two copies
 * drifting for the keys that still exist. The five `text.*` keys were retired
 * by TASK-881 (text generation selects through the assigned agent), so the SQL
 * carries arms the vocabulary no longer does — those are named explicitly,
 * never absorbed.
 */

const MIGRATION_SQL = join(
  __dirname,
  '../../../../../database/src/prisma/db_main/migrations/20260901051803_task_843_ai_task_taxonomy/migration.sql',
);

/** Keys the migration classified that TASK-881 retired from the vocabulary. */
const RETIRED_IN_SQL = ['text.live', 'text.finalize', 'text.test', 'text.live.fallback', 'text.finalize.fallback'] as const;

/**
 * Keys the migration classified one way and the vocabulary later RECLASSIFIED, with the kind
 * the SQL recorded. TASK-1016 (OD-1a): `nlp.topic` / `nlp.intent` were backfilled as
 * TEXT_CLASSIFICATION while they were unregistered; registering them as routing keys made them
 * TEXT_GENERATION (the route delegates to an LLM). No row carried either key — none could be
 * written while `assertKnownTaskKey` rejected them — so no data migration follows.
 */
const RECLASSIFIED_SINCE_SQL: Record<string, string> = {
  'nlp.topic': 'TEXT_CLASSIFICATION',
  'nlp.intent': 'TEXT_CLASSIFICATION',
};

/**
 * Keys registered AFTER the task_843 backfill. No row could carry them when it ran, so the SQL has no arm
 * for them and no data migration follows. TASK-1050 (README §12.2): the four safety-judge lanes, and
 * `guardrail.injection` (TASK-1049 R1, §10.3).
 */
const ADDED_SINCE_SQL = [
  'guardrail.injection',
  'guardrail.judge.injection',
  'guardrail.judge.unsafe_content',
  'guardrail.judge.clinical_safety',
  'guardrail.judge.leakage',
  // TASK-1150 (OD-4) — the task defaults a failed agent model falls to.
  'text.generation',
  'stt.transcribe',
  'tts.synthesize',
] as const;

/**
 * Reads the `CASE` arms of the migration's first backfill UPDATE back into a
 * `taskKey → AiTaskKind` map. Both UPDATE statements carry an identical CASE,
 * which the "both backfills agree" test below pins.
 */
function parseMigrationCase(sql: string): Record<string, string> {
  const body = sql.slice(sql.indexOf('UPDATE "core"."AiTaskDefault"'), sql.indexOf('UPDATE "core"."AiRoutingPolicy"'));
  const mapping: Record<string, string> = {};

  for (const line of body.split('\n')) {
    const arm = /^\s*WHEN "taskKey" (?:=|IN) (.+?) THEN '([A-Z_]+)'\s*$/.exec(line);
    if (!arm) continue;
    const [, keysExpr, kind] = arm;
    for (const [, key] of keysExpr.matchAll(/'([^']+)'/g)) {
      mapping[key] = kind;
    }
  }
  return mapping;
}

describe('AI task taxonomy', () => {
  it('classifies every declared task key', () => {
    const unclassified = AI_TASK_KEYS.filter((k) => !AI_TASK_KIND_BY_TASK_KEY[k]);
    expect(unclassified).toEqual([]);
  });

  it('maps only to real AiTaskKind members', () => {
    const members = new Set(Object.values(AiTaskKind));
    for (const kind of Object.values(AI_TASK_KIND_BY_TASK_KEY)) {
      expect(members).toContain(kind);
    }
  });

  it('returns null for an unknown key rather than guessing (selection fails closed)', () => {
    expect(resolveAiTaskKind('not.a.real.key')).toBeNull();
    expect(resolveAiTaskKind('')).toBeNull();
  });

  it('returns null for the retired text keys — they are not vocabulary any more', () => {
    for (const key of RETIRED_IN_SQL) expect(resolveAiTaskKind(key), key).toBeNull();
  });

  it('classifies nlp.topic / nlp.intent as TEXT_GENERATION routing keys (TASK-1016, OD-1a)', () => {
    // Their selection used to be an open governance gap. The route delegates the label to an
    // LLM through `text`, so the kind is TEXT_GENERATION — an encoder classifier cannot serve it.
    expect(AI_TASK_KEYS).toEqual(expect.arrayContaining(['nlp.topic', 'nlp.intent']));
    expect(resolveAiTaskKind('nlp.topic')).toBe(AiTaskKind.TEXT_GENERATION);
    expect(resolveAiTaskKind('nlp.intent')).toBe(AiTaskKind.TEXT_GENERATION);
  });

  it('binds TEXT_GENERATION through the judge, the two delegated NLP generations and the chain default', () => {
    // `text.*` was one KIND and five SELECTIONS until TASK-881; text generation proper selects
    // through the assigned agent. TASK-1150's `text.generation` selects no agent: it elects the
    // model that agent falls to.
    const generationKeys = AI_TASK_KEYS.filter((k) => AI_TASK_KIND_BY_TASK_KEY[k] === AiTaskKind.TEXT_GENERATION);
    expect([...generationKeys].sort()).toEqual(['harness.judge', 'nlp.intent', 'nlp.topic', 'text.generation']);
  });

  it('does not collapse NER and PII, which share a ModelTaskType', () => {
    // Both are `ModelTaskType.TOKEN_CLASSIFICATION`. If the taxonomy were keyed
    // on model shape they would share a binding — they must not.
    expect(AI_TASK_KIND_BY_TASK_KEY['nlp.ner']).not.toBe(AI_TASK_KIND_BY_TASK_KEY['guardrail.pii']);
  });

  it('agrees with the SQL backfill in the task_843 migration for every surviving key, and names exactly the retired ones', () => {
    const sql = readFileSync(MIGRATION_SQL, 'utf8');
    const fromSql = parseMigrationCase(sql);

    const fromTs: Record<string, string> = Object.fromEntries(
      Object.entries({ ...AI_TASK_KIND_BY_TASK_KEY, ...RECLASSIFIED_SINCE_SQL }).filter(([key]) => !(ADDED_SINCE_SQL as readonly string[]).includes(key)),
    );
    for (const key of ADDED_SINCE_SQL) expect(fromSql, `${key} postdates the backfill`).not.toHaveProperty(key);

    const surviving = Object.fromEntries(Object.entries(fromSql).filter(([key]) => !(RETIRED_IN_SQL as readonly string[]).includes(key)));
    expect(surviving).toEqual(fromTs);

    // The arms the SQL still carries but the vocabulary does not are exactly
    // the five text keys — a sixth would be a silent retirement.
    const onlyInSql = Object.keys(fromSql).filter((key) => !(key in fromTs));
    expect(onlyInSql.sort()).toEqual([...RETIRED_IN_SQL].sort());
  });

  it('applied the identical CASE to AiTaskDefault and AiRoutingPolicy', () => {
    const sql = readFileSync(MIGRATION_SQL, 'utf8');
    const arms = [...sql.matchAll(/^\s*WHEN "taskKey" (?:=|IN) (.+?) THEN '([A-Z_]+)'\s*$/gm)].map((m) => `${m[1]}=>${m[2]}`);
    const half = arms.length / 2;
    expect(half).toBeGreaterThan(0);
    expect(arms.slice(0, half)).toEqual(arms.slice(half));
  });

  it('leaves exactly the two unbound kinds unbound, and names them', () => {
    // A new enum member must be either classified against a task key or listed
    // here with a reason — otherwise it can be added and forgotten.
    const bound = new Set<string>(Object.values(AI_TASK_KIND_BY_TASK_KEY));
    const unbound = Object.values(AiTaskKind).filter((k) => !bound.has(k));
    expect(unbound.sort()).toEqual(
      [
        // No routing key: served by a provider's NATIVE endpoint (Sarvam),
        // not by selecting a model. OD-8, 2026-09-01.
        AiTaskKind.TRANSLATION,
        // Selected per-connection (`ProviderService = 'embeddings'`); no task
        // key exists yet.
        AiTaskKind.EMBEDDING,
      ].sort(),
    );
  });
});

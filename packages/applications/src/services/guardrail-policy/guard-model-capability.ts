import { BadRequestException } from '@nestjs/common';
import type { AiModelEntity } from '@arcaai/domains';
import { GUARDRAIL_JUDGE_TASK_KEYS, GUARDRAIL_MEDICAL_JUDGE_TASK_KEY } from '@arcaai/types';
import { AI_TASK_MODEL_TASK_TYPES, type AiTaskKey } from '../ai-routing-policy/constants';
import { assertRoutingModelServesJudgeLane } from '../ai-routing-policy/judge-lane-capability';
import { refFor, residencyServiceOf, type ResidencyServiceName } from '../model-residency/model-residency.types';

/** TASK-1161 OD-1 — the two kinds of guard model. The selectable tasks of each are the frozen contract's. */
export const GUARD_MODEL_KINDS = ['nlp', 'llm'] as const;
export type GuardModelKind = (typeof GUARD_MODEL_KINDS)[number];

export const GUARD_TASKS_BY_KIND: Readonly<Record<GuardModelKind, readonly string[]>> = Object.freeze({
  nlp: ['guardrail.safety', 'guardrail.pii', 'guardrail.pii.spans', 'guardrail.injection'],
  llm: [...Object.values(GUARDRAIL_JUDGE_TASK_KEYS), GUARDRAIL_MEDICAL_JUDGE_TASK_KEY],
});

export const GUARD_TASK_KEYS: readonly string[] = Object.freeze(GUARD_MODEL_KINDS.flatMap((kind) => GUARD_TASKS_BY_KIND[kind]));

export function guardKindOf(taskKey: string): GuardModelKind | null {
  return GUARD_MODEL_KINDS.find((kind) => GUARD_TASKS_BY_KIND[kind].includes(taskKey)) ?? null;
}

/** The workload that serves each kind: `apps/nlp` runs the classifiers, LM Studio the judges. */
const SERVICE_OF_KIND: Readonly<Record<GuardModelKind, ResidencyServiceName>> = Object.freeze({ nlp: 'nlp', llm: 'lm-studio' });

/** The `labelTaxonomy.tasks` name guardrail routes to `guardrail.injection` (`INJECTION_TASKS`). */
const INJECTION_TAXONOMY_TASK = 'jailbreak_detection';

type Rec = Record<string, unknown>;
const isRec = (value: unknown): value is Rec => typeof value === 'object' && value !== null && !Array.isArray(value);

function taxonomyOf(model: Pick<AiModelEntity, 'metaData'>): Rec {
  const taxonomy = (model.metaData as Rec | null | undefined)?.labelTaxonomy;
  return isRec(taxonomy) ? taxonomy : {};
}

/** What guardrail refuses at runtime for this task (`core/dependencies.py`), checked here so the model is not offered. */
function taxonomyProblem(taskKey: string, taxonomy: Rec): string | null {
  const tasks = isRec(taxonomy.tasks) ? taxonomy.tasks : {};
  if (taskKey === 'guardrail.injection') {
    const injection = tasks[INJECTION_TAXONOMY_TASK];
    return isRec(injection) && injection.labels ? null : `declares no \`${INJECTION_TAXONOMY_TASK}\` task`;
  }
  if (taskKey === 'guardrail.safety') return Object.keys(tasks).length > 0 ? null : 'declares no safety tasks';
  return Array.isArray(taxonomy.labels) && taxonomy.labels.length > 0 ? null : 'declares no PII labels';
}

/**
 * Why this model cannot serve this guard task, or `null` when it can (AC-1, AC-15): the routing plane's task type, the
 * judge lane declaration, a workload HOPE runs for this kind, a key to reach it by, and for a classifier the labels
 * guardrail needs. A model with no serving path (a cloud row, or a runtime nothing calls) is refused here, so it is
 * neither offered nor accepted.
 */
export function guardModelRefusal(taskKey: string, model: AiModelEntity): string | null {
  const kind = guardKindOf(taskKey);
  if (!kind) return `'${taskKey}' is not a selectable guard task`;
  const accepted = AI_TASK_MODEL_TASK_TYPES[taskKey as AiTaskKey];
  if (!accepted.includes(model.taskType)) return `declares taskType '${model.taskType}' (expected ${accepted.join(' or ')})`;
  const service = residencyServiceOf(model);
  if (service !== SERVICE_OF_KIND[kind] || !refFor(service, model)) return `has no ${kind} serving path`;
  if (kind === 'nlp') return taxonomyProblem(taskKey, taxonomyOf(model));
  try {
    assertRoutingModelServesJudgeLane(taskKey, model);
    return null;
  } catch (error) {
    if (error instanceof BadRequestException) return 'declares no judge lane for this task';
    throw error;
  }
}

const LABEL_THRESHOLD_KEY = 'labelTaxonomy.threshold';
const clsThresholdKey = (task: string): string => `labelTaxonomy.tasks.${task}.cls_threshold`;

/**
 * The label-threshold keys that decide this task on this row. Extraction (PII) reads the row's `threshold`. A
 * classifier reads each task's `cls_threshold` first (`seq_cls_guard`, gliner2), so `threshold` alone would change
 * nothing: injection owns `jailbreak_detection`, safety owns the row's other tasks. That is what lets one row serve
 * injection and safety at different thresholds, and why two tasks only collide when they share a key.
 */
export function guardThresholdKeys(taskKey: string, model: Pick<AiModelEntity, 'metaData'>): string[] {
  if (taskKey === 'guardrail.injection') return [clsThresholdKey(INJECTION_TAXONOMY_TASK)];
  if (taskKey !== 'guardrail.safety') return [LABEL_THRESHOLD_KEY];
  const { tasks } = taxonomyOf(model);
  return Object.keys(isRec(tasks) ? tasks : {})
    .filter((task) => task !== INJECTION_TAXONOMY_TASK)
    .map(clsThresholdKey);
}

/** `/guard/classify` runs GLiNER2 when a row names no library (`apps/nlp` `_classify_runtime`). */
function runsOnGliner2(model: Pick<AiModelEntity, 'libraryName'>): boolean {
  const library = model.libraryName?.trim().toLowerCase();
  return !library || library === 'gliner2';
}

/**
 * Why a threshold on this task of this row would change nothing, or `null` when the runtime honours it (AC-16). GLiNER2
 * always answers a single-label task with its top label, whatever `cls_threshold` says, so a task holding one cannot
 * take a threshold. On a multi-label task it filters, and a sequence classifier and PII extraction apply it outright.
 */
export function guardThresholdRefusal(taskKey: string, model: Pick<AiModelEntity, 'metaData' | 'libraryName'>): string | null {
  const keys = guardThresholdKeys(taskKey, model);
  if (keys.length === 0) return 'declares no task for a threshold to apply to';
  if (keys[0] === LABEL_THRESHOLD_KEY || !runsOnGliner2(model)) return null;
  const { tasks } = taxonomyOf(model);
  const singleLabel = keys
    .map((key) => key.split('.')[2] as string)
    .filter((task) => {
      const entry = isRec(tasks) ? tasks[task] : undefined;
      return !isRec(entry) || entry.multi_label !== true;
    });
  return singleLabel.length > 0 ? `runs ${singleLabel.join(', ')} as single-label on gliner2, which always answers with its top label` : null;
}

/** The threshold this task runs at on this row: its `cls_threshold`, else the row's `threshold`; `null` when it has neither. */
export function guardModelThreshold(taskKey: string, model: Pick<AiModelEntity, 'metaData'> | null | undefined): number | null {
  if (!model || guardKindOf(taskKey) !== 'nlp') return null;
  const taxonomy = taxonomyOf(model);
  const [first] = guardThresholdKeys(taskKey, model);
  const task = first?.split('.')[2];
  const entry = isRec(taxonomy.tasks) && task ? taxonomy.tasks[task] : undefined;
  const value = isRec(entry) && first !== LABEL_THRESHOLD_KEY ? entry.cls_threshold : undefined;
  if (typeof value === 'number') return value;
  return typeof taxonomy.threshold === 'number' ? taxonomy.threshold : null;
}

/** `_metadata.policy` floors guardrail applies after the model: a label under one is benign, whatever the threshold. */
const FLAG_FLOOR_KEYS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  'guardrail.injection': ['injectionFlagScoreFloor'],
  'guardrail.safety': [
    'promptSafetyFlagScoreFloor',
    'promptToxicityFlagScoreFloor',
    'responseSafetyFlagScoreFloor',
    'responseToxicityFlagScoreFloor',
  ],
});

/** The highest flag floor on this row for this task, with its key; `null` when the row states none. */
export function guardFlagFloor(taskKey: string, model: Pick<AiModelEntity, 'metaData'>): { key: string; value: number } | null {
  const policy = (model.metaData as Rec | null | undefined)?.policy;
  if (!isRec(policy)) return null;
  const floors = (FLAG_FLOOR_KEYS[taskKey] ?? []).flatMap((key) => {
    const value = policy[key];
    return typeof value === 'number' ? [{ key, value }] : [];
  });
  return floors.reduce<{ key: string; value: number } | null>((high, floor) => (high && high.value >= floor.value ? high : floor), null);
}

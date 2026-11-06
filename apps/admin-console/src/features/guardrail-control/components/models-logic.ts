import { GatewayError } from '@/shared/api';
import type { GuardModelDraftSelection, GuardModelKind, GuardModelKindView, GuardModelMode, GuardModelTask } from '../api/types';

export const GUARD_KIND_LABEL: Record<GuardModelKind, string> = { nlp: 'NLP classifiers', llm: 'LLM judges' };

/** Unsaved edits only. The mode the screen reports is always the API's; a switch here is just an edit in progress. */
export interface ModelDraft {
  mode: Partial<Record<GuardModelKind, GuardModelMode>>;
  single: Partial<Record<GuardModelKind, string>>;
  task: Record<string, string>;
  threshold: Record<string, string>;
}

export const EMPTY_DRAFT: ModelDraft = { mode: {}, single: {}, task: {}, threshold: {} };

export function effectiveMode(kind: GuardModelKindView, draft: ModelDraft): GuardModelMode {
  return draft.mode[kind.kind] ?? kind.mode;
}

/** The model every task of the kind holds now, or '' when they differ. */
export function commonModelId(kind: GuardModelKindView): string {
  const ids = new Set(kind.tasks.map((task) => task.modelId ?? ''));
  return ids.size === 1 ? [...ids][0] : '';
}

function parseThreshold(raw: string | undefined): number | undefined {
  if (raw === undefined || raw.trim() === '') return undefined;
  const value = Number(raw);
  return Number.isFinite(value) ? value : undefined;
}

function pick(task: GuardModelTask, modelId: string | undefined, thresholdRaw: string | undefined): GuardModelDraftSelection | null {
  const threshold = parseThreshold(thresholdRaw);
  const model = modelId || task.modelId;
  if (!model) return null;
  const modelChanged = model !== task.modelId;
  const thresholdChanged = threshold !== undefined && threshold !== task.threshold;
  if (!modelChanged && !thresholdChanged) return null;
  return { taskKey: task.taskKey, modelId: model, ...(threshold !== undefined ? { threshold } : {}) };
}

/** Only the tasks the admin actually changed. */
export function draftSelections(kinds: GuardModelKindView[], draft: ModelDraft): GuardModelDraftSelection[] {
  return kinds.flatMap((kind) =>
    kind.tasks.flatMap((task) => {
      const modelId = effectiveMode(kind, draft) === 'single' ? draft.single[kind.kind] : draft.task[task.taskKey];
      const selection = pick(task, modelId, draft.threshold[task.taskKey]);
      return selection ? [selection] : [];
    }),
  );
}

/** One line per selection a model cannot serve, naming the task (AC-2). */
export function selectionProblems(kinds: GuardModelKindView[], selections: GuardModelDraftSelection[]): string[] {
  const tasks = new Map(kinds.flatMap((kind) => kind.tasks).map((task) => [task.taskKey, task]));
  return selections.flatMap((selection) => {
    const task = tasks.get(selection.taskKey);
    if (!task || task.candidates.some((candidate) => candidate.modelId === selection.modelId)) return [];
    const slug = [...tasks.values()].flatMap((t) => t.candidates).find((candidate) => candidate.modelId === selection.modelId)?.slug ?? selection.modelId;
    return [`${slug} cannot serve ${selection.taskKey}.`];
  });
}

export function unionCandidates(kind: GuardModelKindView): { modelId: string; slug: string }[] {
  const seen = new Map<string, string>();
  for (const task of kind.tasks) for (const candidate of task.candidates) seen.set(candidate.modelId, candidate.slug);
  return [...seen].map(([modelId, slug]) => ({ modelId, slug }));
}

/** A check that is off must not read as protection (AC-17); the wording is the TASK-1163 constant. */
export function offChecks(task: GuardModelTask): string[] {
  return task.checks.filter((check) => check.state === 'off').map((check) => check.id);
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined) return 'size unknown';
  const gib = bytes / 1024 ** 3;
  return gib >= 1 ? `${gib.toFixed(1)} GiB` : `${(bytes / 1024 ** 2).toFixed(0)} MiB`;
}

export interface ModelLoadConfirm {
  modelSlug: string;
  sizeBytes: number | null;
  capacityLeftBytes: number | null;
}

/** The 409 `MODEL_NOT_RESIDENT` of the test route: the test stopped before loading anything. */
export function loadConfirmFrom(error: unknown): ModelLoadConfirm | null {
  if (!(error instanceof GatewayError) || error.status !== 409) return null;
  const body = error.details as (Partial<ModelLoadConfirm> & { code?: string }) | undefined;
  if (body?.code !== 'MODEL_NOT_RESIDENT') return null;
  return { modelSlug: body.modelSlug ?? 'the draft model', sizeBytes: body.sizeBytes ?? null, capacityLeftBytes: body.capacityLeftBytes ?? null };
}

export function errorCode(error: unknown): string | undefined {
  return error instanceof GatewayError ? (error.details as { code?: string } | undefined)?.code : undefined;
}

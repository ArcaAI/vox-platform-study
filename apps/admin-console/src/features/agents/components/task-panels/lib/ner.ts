/**
 * TASK-1114 W2 — NER result helpers: the client-side threshold re-filter (OD-13: no new call) and
 * the local trace builder a DRAFT NER test feeds the inspector with (a draft is not a v2 run, so
 * there is no admin stream to watch; a LIVE run's trace is streamed by the studio instead).
 */
import { foldRunTrace, type ModelResponseData, type RunTrace, type TraceEnvelope } from '@/shared/run-inspector';
import type { NerAssertion, NerCodes, NerMetrics, TaskNerEntity } from '../api';

export function scoreOf(entity: TaskNerEntity): number | null {
  return typeof entity.score === 'number' && Number.isFinite(entity.score) ? entity.score : null;
}

/** An entity without a score is never dropped — the threshold has nothing to compare. */
export function partitionByThreshold(entities: readonly TaskNerEntity[], threshold: number): { shown: TaskNerEntity[]; dropped: TaskNerEntity[] } {
  const shown: TaskNerEntity[] = [];
  const dropped: TaskNerEntity[] = [];
  for (const entity of entities) {
    const score = scoreOf(entity);
    (score === null || score >= threshold ? shown : dropped).push(entity);
  }
  return { shown, dropped };
}

export const ASSERTION_LABEL: Record<NerAssertion, string> = {
  PRESENT: 'Present',
  ABSENT: 'Absent',
  HISTORICAL: 'Historical',
  FAMILY: 'Family history',
  HYPOTHETICAL: 'Hypothetical',
};

const CODE_SYSTEM_LABEL: Record<keyof NerCodes, string> = { snomed: 'SNOMED CT', icd: 'ICD', rxnorm: 'RxNorm', loinc: 'LOINC', umls: 'UMLS' };

export function codeLabels(codes: NerCodes | null | undefined): string[] {
  if (!codes) return [];
  return (Object.keys(CODE_SYSTEM_LABEL) as Array<keyof NerCodes>).flatMap((system) => {
    const value = codes[system];
    return typeof value === 'string' && value ? [`${CODE_SYSTEM_LABEL[system]} ${value}`] : [];
  });
}

/** Non-overlapping text pieces for the highlight view, in reading order. */
export function highlightPieces(text: string, entities: readonly TaskNerEntity[]): Array<{ text: string; entity?: TaskNerEntity }> {
  const sorted = [...entities].filter((e) => e.start >= 0 && e.end > e.start && e.end <= text.length).sort((a, b) => a.start - b.start);
  const pieces: Array<{ text: string; entity?: TaskNerEntity }> = [];
  let cursor = 0;
  for (const entity of sorted) {
    if (entity.start < cursor) continue;
    if (entity.start > cursor) pieces.push({ text: text.slice(cursor, entity.start) });
    pieces.push({ text: text.slice(entity.start, entity.end), entity });
    cursor = entity.end;
  }
  if (cursor < text.length) pieces.push({ text: text.slice(cursor) });
  return pieces;
}

export interface NerTraceInput {
  runId: string;
  agentSlug: string;
  versionNumber: number;
  startedAt: number;
  settledAt: number;
  entities: readonly TaskNerEntity[];
  metrics: NerMetrics;
  model?: string | null;
}

/** A settled draft NER test → one run with one classification call on the `ner` node. */
export function fromNerDraftResult(input: NerTraceInput): RunTrace {
  const events: TraceEnvelope[] = [];
  let seq = 0;
  const push = (type: string, at: number, data: unknown, nodeId?: string) =>
    events.push({ seq: ++seq, runId: input.runId, type, ts: new Date(at).toISOString(), ...(nodeId ? { nodeId } : {}), data });
  const metrics = input.metrics;
  const provider = typeof metrics.provider === 'string' ? metrics.provider : 'nlp';
  const model = (typeof metrics.model === 'string' && metrics.model) || input.model || '';
  const latencyMs = Math.max(0, input.settledAt - input.startedAt);
  push('run.started', input.startedAt, { kind: 'agent', slug: input.agentSlug, versionNumber: input.versionNumber });
  push('node.started', input.startedAt, { kind: 'ner', label: 'Named entity recognition', attempt: 1 }, 'ner');
  push('model.request', input.startedAt, { provider, model, attempt: 1, fallback: false, stream: false }, 'ner');
  const response: ModelResponseData = {
    attempt: 1,
    provider,
    model,
    outcome: 'ok',
    latencyMs: typeof metrics.latencyMs === 'number' ? metrics.latencyMs : latencyMs,
    ...(typeof metrics.inferenceMs === 'number' ? { inferenceMs: metrics.inferenceMs } : {}),
    ...(typeof metrics.device === 'string' ? { device: metrics.device } : {}),
    ...(typeof metrics.modelVersion === 'string' ? { modelVersion: metrics.modelVersion } : {}),
    ...(typeof metrics.charCount === 'number' ? { characters: metrics.charCount } : {}),
  };
  push('output.data', input.settledAt, { field: 'entities', value: input.entities.length }, 'ner');
  push('model.response', input.settledAt, response, 'ner');
  push('node.completed', input.settledAt, { status: 'COMPLETED', durationMs: latencyMs }, 'ner');
  push('run.completed', input.settledAt, { status: 'COMPLETED', durationMs: latencyMs });
  const trace = foldRunTrace(events, { runId: input.runId, kind: 'agent' });
  const node = trace.spans['node:ner'];
  if (node) node.name = 'Named entity recognition';
  return trace;
}

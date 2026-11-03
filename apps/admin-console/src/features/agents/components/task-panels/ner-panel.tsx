'use client';

/**
 * TASK-1114 W2 — the NAMED_ENTITY_RECOGNITION test panel (board `Agent-NER`).
 *
 * Draft: `POST admin/agents/:id/test {input:{text}}` → `{kind:'ner', entities, vitals, metrics}`, and
 * the panel builds the inspector trace locally. Live: the studio's `startLiveRun({text})`, whose
 * trace the studio streams itself; the panel renders the output. The confidence threshold is a
 * client-side re-filter of the result in hand (OD-13): it makes no call and is never saved.
 */
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@arcaai/ui/components/shadcn/table';
import { Textarea } from '@arcaai/ui/components/shadcn/textarea';
import { runDraftTaskTest, type NerMetrics, type NerVital, type TaskNerEntity } from './api';
import { duration, errorMessage, isAbort } from './lib/format';
import { ASSERTION_LABEL, codeLabels, fromNerDraftResult, highlightPieces, partitionByThreshold, scoreOf } from './lib/ner';
import { Fact, Facts, TestOnlyBadge } from './test-only';
import type { TaskTestPanelProps } from './types';
import { usePanelWiring } from './use-panel-wiring';

interface NerResult {
  text: string;
  entities: TaskNerEntity[];
  vitals: NerVital[] | null;
  metrics: NerMetrics | null;
}

function agentThreshold(parameters: Record<string, unknown> | null): number {
  const value = parameters?.threshold;
  return typeof value === 'number' && value >= 0 && value <= 1 ? value : 0;
}

function readEntities(output: unknown): TaskNerEntity[] {
  const entities = (output as { entities?: unknown } | null)?.entities;
  return Array.isArray(entities) ? (entities as TaskNerEntity[]) : [];
}

function readVitals(output: unknown): NerVital[] | null {
  const vitals = (output as { vitals?: unknown } | null)?.vitals;
  return Array.isArray(vitals) ? (vitals as NerVital[]) : null;
}

export function NerPanel(props: TaskTestPanelProps) {
  const { agent, target, startLiveRun, onTrace } = props;
  const ids = useId();
  const savedThreshold = agentThreshold(agent.parameters);
  const [text, setText] = useState('');
  const [threshold, setThreshold] = useState(savedThreshold);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<NerResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState('');
  const controller = useRef<AbortController | null>(null);

  useEffect(() => () => controller.current?.abort(), []);

  async function run() {
    const input = text;
    if (!input.trim()) return;
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    setRunning(true);
    setError(null);
    setStatus('Extracting entities.');
    const startedAt = Date.now();
    try {
      if (target === 'draft') {
        onTrace(null);
        const answer = await runDraftTaskTest(agent.id, { input: { text: input } }, current.signal);
        if (answer.kind !== 'ner') throw new Error('The draft test returned a result for another task.');
        setResult({ text: input, entities: answer.entities ?? [], vitals: answer.vitals, metrics: answer.metrics ?? null });
        onTrace(
          fromNerDraftResult({
            runId: `draft-ner-${startedAt}`,
            agentSlug: agent.slug,
            versionNumber: agent.versionNumber,
            startedAt,
            settledAt: Date.now(),
            entities: answer.entities ?? [],
            metrics: answer.metrics ?? {},
            model: agent.modelSlug,
          }),
        );
      } else {
        const outcome = await startLiveRun({ text: input }, current.signal);
        if (outcome.status !== 'COMPLETED') {
          setError(outcome.status === 'CANCELLED' ? null : 'The run failed. The inspector has the details.');
          setStatus(outcome.status === 'CANCELLED' ? 'Stopped.' : 'The run failed.');
          return;
        }
        setResult({ text: input, entities: readEntities(outcome.output), vitals: readVitals(outcome.output), metrics: null });
      }
      setStatus('Extraction finished.');
    } catch (failure) {
      if (isAbort(failure)) setStatus('Stopped.');
      else {
        setError(errorMessage(failure));
        setStatus('The test failed.');
      }
    } finally {
      if (controller.current === current) setRunning(false);
    }
  }

  function stop() {
    controller.current?.abort();
    setRunning(false);
  }

  usePanelWiring(props, { canRun: text.trim().length > 0, running, run: () => void run(), stop });

  const { shown, dropped } = useMemo(() => partitionByThreshold(result?.entities ?? [], threshold), [result, threshold]);
  const labelCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const entity of shown) counts.set(entity.label, (counts.get(entity.label) ?? 0) + 1);
    return [...counts];
  }, [shown]);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${ids}-text`}>Test text</Label>
        <Textarea id={`${ids}-text`} rows={6} value={text} onChange={(event) => setText(event.target.value)} aria-describedby={`${ids}-text-hint`} />
        <p id={`${ids}-text-hint`} className="text-muted-foreground text-xs">
          {text.length.toLocaleString()} characters. Press Ctrl/⌘+Enter or Run to extract.
        </p>
      </div>

      <div className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <Label htmlFor={`${ids}-threshold`}>Confidence threshold</Label>
          <TestOnlyBadge />
          <output htmlFor={`${ids}-threshold`} className="ml-auto text-sm font-medium tabular-nums">
            {threshold.toFixed(2)}
          </output>
        </div>
        <input
          id={`${ids}-threshold`}
          type="range"
          min={0}
          max={1}
          step={0.01}
          value={threshold}
          onChange={(event) => setThreshold(Number(event.target.value))}
          aria-describedby={`${ids}-threshold-hint`}
          className="accent-primary w-full"
        />
        <p id={`${ids}-threshold-hint`} className="text-muted-foreground text-xs">
          Re-filters this result instantly, with no new call. The agent&apos;s own threshold ({savedThreshold.toFixed(2)}) is not changed.
        </p>
      </div>

      <p role="status" aria-live="polite" className="sr-only">
        {status}
      </p>
      {error ? (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      ) : null}
      {running && !result ? (
        <div className="flex flex-col gap-2" aria-hidden>
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-32 w-full" />
        </div>
      ) : null}

      {result ? (
        <>
          <section aria-label="Highlighted text" className="flex flex-col gap-2">
            {labelCounts.length ? (
              <ul aria-label="Entity labels" className="flex flex-wrap gap-1.5">
                {labelCounts.map(([label, count]) => (
                  <li key={label} className="bg-muted rounded px-2 py-0.5 text-xs">
                    {label} · {count}
                  </li>
                ))}
              </ul>
            ) : null}
            <p tabIndex={0} className="bg-muted/40 max-h-72 overflow-auto rounded-md border p-3 text-sm leading-7 whitespace-pre-wrap">
              {highlightPieces(result.text, shown).map((piece, index) =>
                piece.entity ? (
                  <mark key={index} className="bg-primary/15 text-foreground rounded px-0.5 ring-1 ring-primary/40">
                    {piece.text}
                    <span className="text-muted-foreground ml-1 align-super text-[10px] font-semibold">{piece.entity.label}</span>
                  </mark>
                ) : (
                  <span key={index}>{piece.text}</span>
                ),
              )}
            </p>
          </section>

          <section aria-labelledby={`${ids}-entities`} className="flex flex-col gap-2">
            <div className="flex flex-wrap items-baseline gap-2">
              <h3 id={`${ids}-entities`} className="text-sm font-semibold">
                Entities
              </h3>
              <span className="text-muted-foreground text-xs">
                {shown.length} shown · {dropped.length} below threshold
              </span>
            </div>
            {shown.length ? (
              <div className="max-h-80 overflow-y-auto rounded-md border">
                <Table aria-labelledby={`${ids}-entities`}>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Text</TableHead>
                      <TableHead>Label</TableHead>
                      <TableHead>Score</TableHead>
                      <TableHead>Span</TableHead>
                      <TableHead>Assertion</TableHead>
                      <TableHead>Codes</TableHead>
                      <TableHead>Normalized</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {shown.map((entity, index) => {
                      const score = scoreOf(entity);
                      const codes = codeLabels(entity.codes);
                      return (
                        <TableRow key={`${entity.start}-${entity.end}-${index}`}>
                          <TableCell className="font-medium">{entity.text}</TableCell>
                          <TableCell>{entity.label}</TableCell>
                          <TableCell className="tabular-nums">{score === null ? '—' : score.toFixed(2)}</TableCell>
                          <TableCell className="tabular-nums">
                            {entity.start}–{entity.end}
                          </TableCell>
                          <TableCell>{entity.assertion ? ASSERTION_LABEL[entity.assertion] : 'Not checked'}</TableCell>
                          <TableCell>{codes.length ? codes.map((code) => <div key={code}>{code}</div>) : '—'}</TableCell>
                          <TableCell>{entity.normalizedText || '—'}</TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            ) : (
              <p className="text-muted-foreground text-sm">
                {result.entities.length ? 'Every entity is below the threshold.' : 'No entities found in this text.'}
              </p>
            )}
          </section>

          {result.vitals?.length ? (
            <section aria-labelledby={`${ids}-vitals`} className="flex flex-col gap-2">
              <h3 id={`${ids}-vitals`} className="text-sm font-semibold">
                Vitals found
              </h3>
              <Facts label="Vitals">
                {result.vitals.map((vital) => (
                  <Fact key={vital.name} label={vital.name} value={`${vital.value}${vital.unit ? ` ${vital.unit}` : ''}`} />
                ))}
              </Facts>
            </section>
          ) : null}

          {result.metrics ? (
            <Facts label="Run metrics">
              <Fact label="Inference" value={duration(result.metrics.inferenceMs)} />
              <Fact label="Device" value={result.metrics.device || '—'} />
              <Fact label="Characters" value={typeof result.metrics.charCount === 'number' ? result.metrics.charCount.toLocaleString() : '—'} />
              <Fact label="Model version" value={result.metrics.modelVersion || '—'} />
            </Facts>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

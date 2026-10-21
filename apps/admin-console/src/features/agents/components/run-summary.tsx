'use client';

import { formatCostEstimate, hasRunMetrics, type RunCostEstimate, type RunMetrics } from '@/shared/run-metrics';

/**
 * TASK-1080 C1 #3 / #7 — what one test run cost and who served it, in one compact list.
 *
 * Every field is optional because each lane knows a different subset: a blocking invocation
 * answers provider, model, usage and the served version id; a stream reports usage and the finish
 * reason in its frames; a speech job only has timings. Absent facts are left out, never shown as 0.
 */
export interface RunSummaryFacts {
  /** ms to the first streamed text. */
  firstMs?: number | null;
  /** ms to the end of the run. */
  totalMs?: number | null;
  promptTokens?: number | null;
  completionTokens?: number | null;
  provider?: string | null;
  model?: string | null;
  versionNumber?: number | null;
  agentVersionId?: string | null;
  finishReason?: string | null;
  fragments?: readonly string[] | null;
  /** TASK-1083 — the price-book cost ESTIMATE from the server; absent when unrated. */
  costEstimate?: RunCostEstimate | null;
  /** TASK-1083 — true when the time came from the server's own clock rather than this browser's. */
  serverMeasured?: boolean;
}

/**
 * TASK-1083 — overlay the SERVER-measured metrics onto the browser-measured facts. The server's
 * clock is authoritative (it excludes this browser's network and render time), but each value falls
 * back on its own: whatever the server could not measure keeps the browser's reading.
 */
export function withServerMetrics(base: RunSummaryFacts, server: RunMetrics | null | undefined): RunSummaryFacts {
  if (!hasRunMetrics(server)) return base;
  return {
    ...base,
    firstMs: server.ttftMs ?? base.firstMs,
    totalMs: server.latencyMs ?? base.totalMs,
    promptTokens: server.inputTokens ?? base.promptTokens,
    completionTokens: server.outputTokens ?? base.completionTokens,
    provider: server.provider ?? base.provider,
    model: server.model ?? base.model,
    costEstimate: server.costEstimate,
    serverMeasured: server.latencyMs !== null || server.ttftMs !== null,
  };
}

function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)} s`;
}

/** Plain words for the model's own finish reason. */
function finishInWords(reason: string): string {
  if (reason === 'length') return 'length — the output hit the max token limit and was cut off';
  if (reason === 'stop') return 'stop — the model finished';
  if (reason === 'content_filter') return 'content_filter — the provider withheld part of the output';
  return reason;
}

export function RunSummary({ facts, label = 'Run summary' }: { facts: RunSummaryFacts; label?: string }) {
  const rows: Array<[string, React.ReactNode]> = [];
  if (facts.totalMs != null) {
    const time = facts.firstMs != null ? `${seconds(facts.totalMs)} (first text after ${seconds(facts.firstMs)})` : seconds(facts.totalMs);
    rows.push(['Time', facts.serverMeasured ? `${time} · measured by the server` : time]);
  }
  if (facts.promptTokens != null || facts.completionTokens != null) {
    const total = (facts.promptTokens ?? 0) + (facts.completionTokens ?? 0);
    rows.push(['Tokens', `${total} (${facts.promptTokens ?? '—'} in · ${facts.completionTokens ?? '—'} out)`]);
  }
  if (facts.costEstimate) rows.push(['Cost', `${formatCostEstimate(facts.costEstimate)} (estimate, from the price book)`]);
  if (facts.provider || facts.model) rows.push(['Served by', [facts.provider, facts.model].filter(Boolean).join(' / ')]);
  if (facts.versionNumber != null) rows.push(['Version', `v${facts.versionNumber}`]);
  if (facts.agentVersionId) rows.push(['Version id', <span key="id" className="font-mono">{facts.agentVersionId}</span>]);
  if (facts.finishReason) rows.push(['Finish reason', finishInWords(facts.finishReason)]);
  if (facts.fragments?.length) rows.push(['Prompt fragments', <span key="fragments" className="font-mono">{facts.fragments.join(', ')}</span>]);
  if (rows.length === 0) return null;

  return (
    <dl aria-label={label} className="bg-muted/40 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1 rounded-md border p-3 text-xs">
      {rows.map(([term, value]) => (
        <div key={term} className="contents">
          <dt className="text-muted-foreground">{term}</dt>
          <dd className="break-words">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

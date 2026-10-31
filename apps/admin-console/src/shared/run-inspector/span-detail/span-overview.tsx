'use client';

/** TASK-1114 — the Overview tab: what the span is, where it sits, when it ran and what built it. */
import { formatMs, formatOffset, formatTokens } from '../lib/format';
import { spanLabel } from '../lib/labels';
import type { RunTrace, Span } from '../lib/types';
import { SPAN_STATUS_LABEL } from '../span-status';
import { DetailList, type DetailItem } from './detail-list';

const KIND_LABEL: Record<Span['kind'], string> = {
  run: 'Run',
  node: 'Node',
  attempt: 'Node attempt',
  llm: 'LLM call',
  tts: 'Speech synthesis',
  asr: 'Transcription',
  queue: 'Queue wait',
  guardrail: 'Guardrail check',
  prompt: 'Prompt composed',
  binding: 'Input binding',
  validation: 'Output validation',
};

function eventSummary(trace: RunTrace, span: Span): string {
  const counts = new Map<string, number>();
  const seqs = new Set(span.seqs);
  for (const event of trace.events) if (seqs.has(event.seq)) counts.set(event.type, (counts.get(event.type) ?? 0) + 1);
  return [...counts.entries()].map(([type, count]) => (count > 1 ? `${type} ×${count}` : type)).join(' · ') || '—';
}

export function SpanOverview({ trace, span }: { trace: RunTrace; span: Span }) {
  const parent = span.parentId ? trace.spans[span.parentId] : undefined;
  const items: DetailItem[] = [
    { label: 'Span', value: spanLabel(span) },
    { label: 'Kind', value: KIND_LABEL[span.kind] },
    { label: 'Status', value: `${SPAN_STATUS_LABEL[span.status]}${span.willRetry ? ' · will retry' : ''}` },
    { label: 'Started', value: span.startMs !== undefined ? `${formatOffset(span.startMs)} after run start` : '—' },
    { label: 'Duration', value: span.status === 'running' && span.durationMs === undefined ? 'Running' : formatMs(span.durationMs) },
  ];
  if (parent) items.push({ label: 'Parent', value: spanLabel(parent) });
  if (span.nodeId) items.push({ label: 'Node', value: <code className="font-mono text-xs">{span.nodeId}</code> });
  if (span.kind !== 'run' && span.tokens) items.push({ label: 'Tokens in → out', value: formatTokens(span.tokens) });
  if (span.error) items.push({ label: 'Error', value: <span><code className="text-destructive-strong font-mono text-xs">{span.error.code}</code>{span.error.message ? ` — ${span.error.message}` : ''}</span> });
  if (span.kind === 'prompt' && span.prompt) {
    items.push({ label: 'Layers', value: span.prompt.layers.map((layer) => layer.name).join(' · ') || '—' });
    items.push({ label: 'Size', value: `${span.prompt.charsTotal.toLocaleString('en-US')} chars${span.prompt.tokensTotal !== undefined ? ` · ${span.prompt.tokensTotal.toLocaleString('en-US')} tok` : ''}` });
    if (span.prompt.excluded.length > 0) items.push({ label: 'Excluded', value: span.prompt.excluded.map((entry) => `${entry.key} (${entry.reason})`).join(' · ') });
  }
  if (span.kind === 'validation' && span.validation) items.push({ label: 'Problems', value: span.validation.problems.length > 0 ? span.validation.problems.join('; ') : 'None' });
  items.push({ label: 'Events', value: <span className="font-mono text-xs">{eventSummary(trace, span)}</span> });
  return <DetailList items={items} />;
}

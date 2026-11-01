'use client';

/**
 * TASK-1114 AC-3 — the Model tab of a model call: identity, connection and funding, attempt n/N
 * with the fallback chain, parameters, finish reason, timings, tokens, cost (est.) and the request
 * id. Media calls (TTS / NER / ASR, OD-11/12) add their own fields; an LLM call never has them.
 */
import { CopyButton } from '@/shared/copy-button';
import { formatCost, formatCount, formatMs, formatTokens } from '../lib/format';
import { llmCallsOf } from '../lib/run-trace';
import type { RunTrace, Span } from '../lib/types';
import { SpanStatusIcon } from '../span-status';
import { DetailList, type DetailItem } from './detail-list';

export interface SpanModelProps {
  trace: RunTrace;
  span: Span;
  /** Connection id → display name, when the studio knows it. */
  connectionNames?: Readonly<Record<string, string>>;
}

const EM_DASH = '—';

const CHAIN_WORD: Record<string, string> = { ok: 'Served', error: 'Failed', running: 'Running', cancelled: 'Cancelled', pending: 'Pending' };

function modelOf(span: Span): string | undefined {
  return span.model?.response?.model || span.model?.model || undefined;
}

function providerOf(span: Span): string | undefined {
  return span.model?.response?.provider || span.model?.provider || undefined;
}

function parametersOf(span: Span): string {
  const parameters = span.model?.parameters ?? {};
  const parts = [
    parameters.temperature !== undefined ? `temperature ${parameters.temperature}` : undefined,
    parameters.maxTokens !== undefined ? `maxTokens ${parameters.maxTokens}` : undefined,
    span.model?.stream !== undefined ? `stream ${span.model.stream ? 'on' : 'off'}` : undefined,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(' · ') : EM_DASH;
}

export function SpanModel({ trace, span, connectionNames }: SpanModelProps) {
  const response = span.model?.response;
  const siblings = span.parentId ? llmCallsOf(trace, span.parentId) : [span];
  const chain = siblings.length > 0 ? siblings : [span];
  const index = Math.max(0, chain.findIndex((call) => call.id === span.id));
  const previous = index > 0 ? chain[index - 1] : undefined;
  const isLlm = span.kind === 'llm';

  const connectionId = response?.connectionId;
  // "Platform default" only when the event says the platform funded the call (review U-2).
  const connection = connectionId ? (connectionNames?.[connectionId] ?? connectionId) : response?.fundingTier === 'platform' ? 'Platform default' : 'Not reported';
  const funding = response?.fundingTier === 'byok' ? 'Your key (BYOK)' : response?.fundingTier === 'platform' ? 'Platform' : EM_DASH;
  const firstMs = response?.ttftMs ?? (span.firstTokenMs !== undefined && span.startMs !== undefined && span.kind === 'llm' ? span.firstTokenMs - span.startMs : undefined);
  const latency = response?.latencyMs ?? span.durationMs;

  const items: DetailItem[] = [
    { label: 'Provider', value: providerOf(span) ?? EM_DASH },
    { label: 'Model', value: modelOf(span) ?? EM_DASH },
    { label: 'Connection', value: connection },
    { label: 'Funding', value: funding },
    {
      label: 'Attempt',
      value: `${index + 1} of ${chain.length}${span.model?.fallback && previous ? ` · fallback from ${modelOf(previous) ?? `attempt ${index}`}` : ''}`,
    },
  ];
  if (isLlm || span.model?.parameters || span.model?.stream !== undefined) items.push({ label: 'Parameters', value: parametersOf(span) });
  if (isLlm || response?.finishReason) items.push({ label: 'Finish reason', value: response?.finishReason ?? (span.status === 'running' ? 'Arrives with the response' : EM_DASH) });
  if (isLlm || firstMs !== undefined) items.push({ label: 'First token', value: formatMs(firstMs) });
  items.push({ label: 'Total latency', value: span.status === 'running' && latency !== undefined ? `${formatMs(latency)} so far` : formatMs(latency) });
  if (isLlm || span.tokens) items.push({ label: 'Tokens in → out', value: formatTokens(span.tokens) });
  if (isLlm || span.cost) items.push({ label: 'Cost', value: span.cost ? `${formatCost(span.cost)} est.` : EM_DASH });
  if (response?.ttfaMs !== undefined) items.push({ label: 'First audio', value: formatMs(response.ttfaMs) });
  if (response?.audioSeconds !== undefined) items.push({ label: 'Audio', value: `${response.audioSeconds} s` });
  if (response?.characters !== undefined) items.push({ label: 'Characters', value: formatCount(response.characters) });
  if (response?.sampleRate !== undefined) items.push({ label: 'Sample rate', value: `${formatCount(response.sampleRate)} Hz` });
  if (response?.format) items.push({ label: 'Format', value: response.format });
  if (response?.device) items.push({ label: 'Device', value: response.device });
  if (response?.inferenceMs !== undefined) items.push({ label: 'Inference', value: formatMs(response.inferenceMs) });
  if (response?.modelVersion) items.push({ label: 'Model version', value: response.modelVersion });
  items.push({
    label: 'Request id',
    value: response?.requestId ? (
      <span className="flex items-center gap-1">
        <code className="font-mono text-xs">{response.requestId}</code>
        <CopyButton value={response.requestId} label="Copy request id" />
      </span>
    ) : (
      EM_DASH
    ),
  });

  return (
    <div data-slot="span-model" className="flex flex-col gap-4">
      <DetailList items={items} />
      <div className="flex flex-col gap-2">
        <h4 className="text-xs font-semibold">Fallback chain</h4>
        <ol aria-label="Fallback chain" className="flex flex-col gap-1 text-sm">
          {chain.map((call) => (
            <li key={call.id} aria-current={call.id === span.id ? 'true' : undefined} className="flex flex-wrap items-center gap-2 rounded-md border px-2 py-1 aria-[current=true]:border-ring">
              <SpanStatusIcon status={call.status} />
              <span className="font-medium">{CHAIN_WORD[call.status] ?? call.status}</span>
              <span className="font-mono text-xs">{modelOf(call) ?? EM_DASH}</span>
              {call.error?.code ? <code className="text-destructive-strong font-mono text-xs">{call.error.code}</code> : null}
              <span className="text-muted-foreground ms-auto text-xs tabular-nums">{call.durationMs !== undefined ? formatMs(call.durationMs) : ''}</span>
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}

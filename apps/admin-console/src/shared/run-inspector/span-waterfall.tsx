'use client';

/**
 * TASK-1114 — the span waterfall: one row per span on a shared time axis, the first-token marker
 * on model calls, failed attempts striped (pattern, not colour alone, plus the status text), and a
 * legend. Bars are SVG geometry (percent attributes), so no inline styles are needed.
 */
import { useId, useMemo } from 'react';
import { cn } from '@arcaai/ui';
import { formatMs } from './lib/format';
import { spanLabel, visibleSpans } from './lib/labels';
import type { RunTrace, Span } from './lib/types';
import { SPAN_STATUS_LABEL } from './span-status';

export interface SpanWaterfallProps extends Omit<React.ComponentProps<'div'>, 'onSelect'> {
  trace: RunTrace;
  selectedId: string | null;
  onSelect: (spanId: string) => void;
}

const NO_COLLAPSE: ReadonlySet<string> = new Set();
const MIN_WIDTH = 0.6;

type BarTone = 'platform' | 'llm' | 'guardrail';

function toneOf(span: Span): BarTone {
  if (span.kind === 'llm' || span.kind === 'tts' || span.kind === 'asr') return 'llm';
  if (span.kind === 'guardrail') return 'guardrail';
  return 'platform';
}

const FILL: Record<BarTone, string> = { platform: 'fill-muted-foreground/50', llm: 'fill-ai', guardrail: 'fill-info' };

export function SpanWaterfall({ trace, selectedId, onSelect, className, ...props }: SpanWaterfallProps) {
  const patternId = `${useId().replace(/:/g, '')}-failed`;
  const rows = useMemo(() => visibleSpans(trace, NO_COLLAPSE), [trace]);
  const total = Math.max(1, trace.durationMs ?? Math.max(0, ...rows.map(({ span }) => span.endMs ?? span.startMs ?? 0)));
  const pct = (ms: number) => Math.min(100, Math.max(0, (ms / total) * 100));
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((fraction) => formatMs(total * fraction));

  return (
    <div data-slot="span-waterfall" className={cn('flex flex-col gap-2 py-1 text-sm', className)} {...props}>
      <svg aria-hidden width="0" height="0" className="absolute">
        <defs>
          <pattern id={patternId} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="6" height="6" className="fill-destructive/25" />
            <rect width="2" height="6" className="fill-destructive" />
          </pattern>
        </defs>
      </svg>
      <div className="grid grid-cols-[minmax(8rem,14rem)_minmax(0,1fr)_3.5rem] items-center gap-2 px-2">
        <span className="text-muted-foreground text-xs">Span</span>
        <div aria-hidden className="text-muted-foreground flex justify-between text-xs tabular-nums">
          {ticks.map((tick, index) => (
            <span key={index}>{tick}</span>
          ))}
        </div>
        <span className="text-muted-foreground text-end text-xs">Time</span>
      </div>
      <ul aria-label="Span timeline" className="flex flex-col">
        {rows.map(({ span, level }) => {
          const start = span.startMs ?? 0;
          const end = span.endMs ?? (span.status === 'running' ? total : start);
          const x = pct(start);
          const width = Math.max(MIN_WIDTH, pct(end) - x);
          const failed = span.status === 'error';
          const firstToken = span.firstTokenMs !== undefined ? pct(span.firstTokenMs) : undefined;
          return (
            <li key={span.id}>
              <button
                type="button"
                aria-current={span.id === selectedId ? 'true' : undefined}
                onClick={() => onSelect(span.id)}
                data-level={level}
                className={cn(
                  'hover:bg-muted/60 focus-visible:ring-ring grid w-full grid-cols-[minmax(8rem,14rem)_minmax(0,1fr)_3.5rem] items-center gap-2 px-2 py-1 text-start outline-none focus-visible:ring-2 focus-visible:ring-inset aria-[current=true]:bg-accent',
                )}
              >
                <span className="flex min-w-0 items-center gap-1 truncate">
                  <span className={cn('truncate', level === 2 && 'ps-2', level >= 3 && 'ps-4')}>{spanLabel(span)}</span>
                  {span.status !== 'ok' ? <span className="text-muted-foreground shrink-0 text-xs">{SPAN_STATUS_LABEL[span.status]}</span> : <span className="sr-only">{SPAN_STATUS_LABEL.ok}</span>}
                </span>
                <svg aria-hidden className="h-3 w-full overflow-visible" preserveAspectRatio="none">
                  <rect x={`${x}%`} y="0" width={`${width}%`} height="100%" rx="2" className={failed ? undefined : FILL[toneOf(span)]} fill={failed ? `url(#${patternId})` : undefined} />
                  {firstToken !== undefined ? <line x1={`${firstToken}%`} x2={`${firstToken}%`} y1="-2" y2="14" className="stroke-foreground" strokeWidth="2" /> : null}
                </svg>
                <span className="text-muted-foreground text-end text-xs tabular-nums">{span.durationMs !== undefined ? formatMs(span.durationMs) : ''}</span>
              </button>
            </li>
          );
        })}
      </ul>
      <ul aria-label="Waterfall legend" className="text-muted-foreground flex flex-wrap items-center gap-x-4 gap-y-1 px-2 text-xs">
        {(
          [
            ['Platform step', FILL.platform],
            ['LLM call', FILL.llm],
            ['Guardrail', FILL.guardrail],
          ] as const
        ).map(([label, fill]) => (
          <li key={label} className="flex items-center gap-1">
            <svg aria-hidden className="size-3">
              <rect width="100%" height="100%" rx="2" className={fill} />
            </svg>
            {label}
          </li>
        ))}
        <li className="flex items-center gap-1">
          <svg aria-hidden className="size-3">
            <rect width="100%" height="100%" rx="2" fill={`url(#${patternId})`} />
          </svg>
          Failed attempt
        </li>
        <li className="flex items-center gap-1">
          <svg aria-hidden className="h-3 w-1">
            <line x1="50%" x2="50%" y1="0" y2="100%" className="stroke-foreground" strokeWidth="2" />
          </svg>
          First token
        </li>
      </ul>
    </div>
  );
}

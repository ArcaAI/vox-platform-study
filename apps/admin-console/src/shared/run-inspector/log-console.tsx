'use client';

/**
 * TASK-1114 AC-7 — the Run Inspector's log console.
 *
 * - Auto-follows new events; scrolling up pauses it and a "Jump to latest · N new" pill resumes it.
 * - Filters: a minimum level (info and above by default, so token deltas do not drown the run),
 *   categories, and a text search over the row summaries. What the filters hide is counted.
 * - Each row expands to its events as masked JSON with Copy and, when it belongs to a node, a
 *   "Select step" button; expanding a row pauses auto-follow so the row stays put while read.
 *   The whole log downloads as masked JSON.
 *
 * The scroller is a plain overflow container rather than `ScrollArea` because follow / pause need
 * its own `scrollTop` and scroll events.
 */
import { IconArrowDown, IconChevronRight, IconDownload, IconFocus2, IconSearch } from '@tabler/icons-react';
import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { cn } from '@arcaai/ui';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@arcaai/ui/components/shadcn/input-group';
import { NativeSelect, NativeSelectOption } from '@arcaai/ui/components/shadcn/native-select';
import { ToggleGroup, ToggleGroupItem } from '@arcaai/ui/components/shadcn/toggle-group';
import { JsonViewer } from './json-viewer';
import { formatClock, formatOffset } from './lib/format';
import { atLeast, LOG_CATEGORIES, toLogEntries, type LogEntry } from './lib/log';
import { maskPayload } from './lib/mask';
import type { LogCategory, LogLevel, RunTrace } from './lib/types';

const CATEGORY_LABEL: Record<LogCategory, string> = { run: 'Run', node: 'Node', llm: 'LLM', guardrail: 'Guardrail', io: 'I/O', binding: 'Binding' };

const LEVEL_OPTIONS: Array<{ value: LogLevel; label: string }> = [
  { value: 'debug', label: 'All levels' },
  { value: 'info', label: 'Info and above' },
  { value: 'warn', label: 'Warnings and errors' },
  { value: 'error', label: 'Errors only' },
];

const LEVEL_CLASS: Record<LogLevel, string> = {
  debug: 'text-muted-foreground',
  info: 'text-foreground',
  warn: 'text-warning-strong',
  error: 'text-destructive-strong',
};

/** Distance from the bottom (px) still treated as "at the latest event". */
const FOLLOW_SLACK = 24;

export interface LogConsoleProps extends Omit<React.ComponentProps<'section'>, 'children'> {
  trace: RunTrace;
  /** Selecting a row's node (e.g. to select its span). */
  onSelectNode?: (nodeId: string) => void;
  /** File name of the masked download, without extension. */
  downloadName?: string;
  /** Level of the "Log" heading (default 3). */
  headingLevel?: 2 | 3 | 4 | 5 | 6;
}

function matches(entry: LogEntry, query: string): boolean {
  if (!query) return true;
  const needle = query.toLowerCase();
  return `${entry.type} ${entry.nodeId ?? ''} ${entry.summary}`.toLowerCase().includes(needle);
}

export function LogConsole({ trace, onSelectNode, downloadName, headingLevel = 3, className, ...props }: LogConsoleProps) {
  const Heading = `h${headingLevel}` as const;
  const baseId = useId();
  const entries = useMemo(() => toLogEntries(trace), [trace]);
  const [minLevel, setMinLevel] = useState<LogLevel>('info');
  const [categories, setCategories] = useState<LogCategory[]>([]);
  const [query, setQuery] = useState('');
  const [absolute, setAbsolute] = useState(false);
  const [expanded, setExpanded] = useState<ReadonlySet<number>>(() => new Set());
  const [follow, setFollow] = useState(true);
  const [pausedAt, setPausedAt] = useState(0);
  const [pausedBy, setPausedBy] = useState<'scroll' | 'expand'>('scroll');
  const scrollRef = useRef<HTMLDivElement>(null);

  const visible = useMemo(
    () => entries.filter((entry) => atLeast(entry.level, minLevel) && (categories.length === 0 || categories.includes(entry.category)) && matches(entry, query)),
    [entries, minLevel, categories, query],
  );
  const hidden = entries.length - visible.length;
  const newCount = follow ? 0 : Math.max(0, visible.length - pausedAt);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && follow) el.scrollTop = el.scrollHeight;
  }, [follow, trace.events.length, visible.length]);

  function onScroll() {
    const el = scrollRef.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= FOLLOW_SLACK;
    if (atBottom && !follow) setFollow(true);
    else if (!atBottom && follow) pause('scroll');
  }

  function pause(by: 'scroll' | 'expand') {
    if (!follow) return;
    setFollow(false);
    setPausedAt(visible.length);
    setPausedBy(by);
  }

  function jumpToLatest() {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
    setFollow(true);
  }

  function showAll() {
    setMinLevel('debug');
    setCategories([]);
    setQuery('');
  }

  function toggleRow(id: number) {
    if (!expanded.has(id)) pause('expand');
    setExpanded((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function download() {
    const masked = trace.events.map((event) => maskPayload(event));
    const blob = new Blob([JSON.stringify(masked, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${downloadName ?? `run-${trace.runId ?? 'log'}`}.masked.json`;
    anchor.click();
    URL.revokeObjectURL(url);
  }

  return (
    <section data-slot="log-console" aria-label="Run log" className={cn('relative flex min-h-0 flex-col', className)} {...props}>
      <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2">
        <Heading className="text-sm font-semibold">Log</Heading>
        <span className="text-muted-foreground text-xs tabular-nums">
          {visible.length} of {entries.length} events
        </span>
        {hidden > 0 ? (
          <span className="text-muted-foreground flex items-center gap-1 text-xs">
            <span>{hidden} hidden</span>
            <Button type="button" variant="link" size="xs" className="h-auto px-0" onClick={showAll}>
              Show all
            </Button>
          </span>
        ) : null}
        <div className="ms-auto flex flex-wrap items-center gap-2">
          <label htmlFor={`${baseId}-level`} className="sr-only">
            Level
          </label>
          <NativeSelect id={`${baseId}-level`} value={minLevel} onChange={(event) => setMinLevel(event.target.value as LogLevel)} className="h-7 text-xs">
            {LEVEL_OPTIONS.map((option) => (
              <NativeSelectOption key={option.value} value={option.value}>
                {option.label}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <ToggleGroup type="multiple" size="sm" variant="outline" aria-label="Categories" value={categories} onValueChange={(value) => setCategories(value as LogCategory[])}>
            {LOG_CATEGORIES.map((category) => (
              <ToggleGroupItem key={category} value={category} className="px-2 text-xs">
                {CATEGORY_LABEL[category]}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          <InputGroup className="h-7 w-44">
            <InputGroupAddon>
              <IconSearch aria-hidden />
            </InputGroupAddon>
            <InputGroupInput type="search" aria-label="Search events" placeholder="Search events" value={query} onChange={(event) => setQuery(event.target.value)} className="text-xs" />
          </InputGroup>
          <Button type="button" variant="outline" size="xs" aria-pressed={absolute} onClick={() => setAbsolute((value) => !value)}>
            Absolute time
          </Button>
          <Button type="button" variant="outline" size="xs" onClick={download}>
            <IconDownload aria-hidden />
            Download JSON (masked)
          </Button>
        </div>
      </div>

      {!follow ? (
        <div className="bg-muted/50 text-muted-foreground flex items-center gap-2 border-b px-3 py-1 text-xs">
          <span>{pausedBy === 'expand' ? 'Paused while an event is open' : 'Paused because you scrolled up'}</span>
          <Button type="button" variant="link" size="xs" className="h-auto px-0" onClick={jumpToLatest}>
            Resume live
          </Button>
        </div>
      ) : null}

      <div ref={scrollRef} role="region" aria-label="Log events" tabIndex={0} onScroll={onScroll} className="focus-visible:ring-ring min-h-0 flex-1 overflow-auto outline-none focus-visible:ring-2">
        {visible.length === 0 ? (
          <p className="text-muted-foreground px-3 py-4 text-xs">{entries.length === 0 ? 'No events yet.' : 'No events match these filters.'}</p>
        ) : (
          <ul className="divide-y font-mono text-xs">
            {visible.map((entry) => {
              const open = expanded.has(entry.id);
              const panelId = `${baseId}-row-${entry.id}`;
              return (
                <li key={entry.id}>
                  <button
                    type="button"
                    aria-expanded={open}
                    aria-controls={open ? panelId : undefined}
                    onClick={() => toggleRow(entry.id)}
                    className="hover:bg-muted/60 focus-visible:ring-ring grid w-full grid-cols-[6.5rem_3rem_minmax(8rem,12rem)_minmax(0,1fr)_1rem] items-center gap-2 px-3 py-1 text-start outline-none focus-visible:ring-2 focus-visible:ring-inset"
                  >
                    <span className="text-muted-foreground tabular-nums">{absolute ? formatClock(entry.epochMs) : formatOffset(entry.offsetMs)}</span>
                    <span className={cn('font-medium', LEVEL_CLASS[entry.level])}>{entry.level}</span>
                    <span className="truncate">{entry.type}</span>
                    <span className="text-muted-foreground truncate">{entry.summary}</span>
                    <IconChevronRight aria-hidden className={cn('size-3 transition-transform', open && 'rotate-90')} />
                  </button>
                  {open ? (
                    <div id={panelId} className="flex flex-col gap-2 px-3 pb-2">
                      {entry.nodeId && onSelectNode ? (
                        <span>
                          <Button type="button" variant="outline" size="xs" onClick={() => onSelectNode(entry.nodeId!)}>
                            <IconFocus2 aria-hidden />
                            Select step <span className="font-mono">{entry.nodeId}</span>
                          </Button>
                        </span>
                      ) : null}
                      <JsonViewer value={entry.events.length === 1 ? entry.events[0] : entry.events} label={`${entry.type} · seq ${entry.seq}${entry.count > 1 ? ` · ×${entry.count}` : ''}`} />
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {newCount > 0 ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center">
          <Button type="button" size="xs" className="pointer-events-auto rounded-full shadow-md" onClick={jumpToLatest}>
            <IconArrowDown aria-hidden />
            {`Jump to latest · ${newCount} new`}
          </Button>
        </div>
      ) : null}
    </section>
  );
}

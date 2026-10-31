'use client';

/** TASK-1114 — the Raw tab: the span's events as masked JSON (the newest 200 for a large span). */
import { JsonViewer } from '../json-viewer';
import { eventsOfSpan } from '../lib/run-trace';
import type { RunTrace, Span } from '../lib/types';

const RAW_LIMIT = 200;

export function SpanRaw({ trace, span }: { trace: RunTrace; span: Span }) {
  const events = eventsOfSpan(trace, span);
  const shown = events.slice(-RAW_LIMIT);
  return (
    <div data-slot="span-raw" className="flex flex-col gap-2">
      {events.length > shown.length ? <p className="text-muted-foreground text-xs">Showing the newest {RAW_LIMIT} of {events.length} events. Download the log for all of them.</p> : null}
      {shown.length === 0 ? <p className="text-muted-foreground text-xs">No events on this span.</p> : null}
      {shown.map((event) => (
        <JsonViewer key={event.seq} value={event} label={`${event.type} · seq ${event.seq}`} />
      ))}
    </div>
  );
}

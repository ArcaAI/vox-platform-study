'use client';

/** TASK-1114 — the Guardrail tab: each screen's action and per-check verdicts (never content). */
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@arcaai/ui/components/shadcn/table';
import { formatMs } from '../lib/format';
import { descendantsOf } from '../lib/run-trace';
import type { RunTrace, Span } from '../lib/types';
import { SPAN_STATUS_LABEL, SpanStatusIcon } from '../span-status';

const ACTION_WORD: Record<string, string> = { ALLOW: 'Pass', IGNORE: 'Recorded only', WARN: 'Warn', REDACT: 'Redacted', BLOCK: 'Blocked' };

export function guardrailSpansOf(trace: RunTrace, span: Span): Span[] {
  return span.kind === 'guardrail' ? [span] : descendantsOf(trace, span.id).filter((child) => child.kind === 'guardrail');
}

export function SpanGuardrail({ trace, span }: { trace: RunTrace; span: Span }) {
  const screens = guardrailSpansOf(trace, span);
  if (screens.length === 0) return <p className="text-muted-foreground text-xs">No guardrail screens ran on this span.</p>;
  return (
    <div data-slot="span-guardrail" className="flex flex-col gap-4">
      {screens.map((screen) => {
        const guardrail = screen.guardrail!;
        return (
          <section key={screen.id} aria-label={screen.name} className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <SpanStatusIcon status={screen.status} />
              <span className="font-medium">{screen.name}</span>
              <span>{ACTION_WORD[guardrail.action] ?? guardrail.action}</span>
              <span className="sr-only">{SPAN_STATUS_LABEL[screen.status]}</span>
              <span className="text-muted-foreground text-xs">
                {guardrail.detected} detected{guardrail.mode ? ` · ${guardrail.mode}` : ''}
                {guardrail.categories?.length ? ` · ${guardrail.categories.join(', ')}` : ''}
                {guardrail.latencyMs !== undefined ? ` · ${formatMs(guardrail.latencyMs)}` : ''}
              </span>
            </div>
            {guardrail.checks && guardrail.checks.length > 0 ? (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Check</TableHead>
                    <TableHead>Verdict</TableHead>
                    <TableHead>Action</TableHead>
                    <TableHead className="text-end">Latency</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {guardrail.checks.map((check) => (
                    <TableRow key={check.checkId}>
                      <TableCell className="font-mono text-xs">{check.checkId}</TableCell>
                      <TableCell>{check.verdict}</TableCell>
                      <TableCell>{check.actionTaken}</TableCell>
                      <TableCell className="text-end tabular-nums">{check.latencyMs !== undefined ? formatMs(check.latencyMs) : '—'}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            ) : null}
          </section>
        );
      })}
    </div>
  );
}

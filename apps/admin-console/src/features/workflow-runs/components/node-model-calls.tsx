'use client';

import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { CopyButton } from '@/shared/copy-button';
import type { RunCall } from '../api/types';

const integer = new Intl.NumberFormat('en-US');

function formatLatency(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.floor(ms / 60_000)} m ${String(Math.round((ms % 60_000) / 1000)).padStart(2, '0')} s`;
}

function formatCost(cost: NonNullable<RunCall['costEstimate']>): string {
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: cost.currency, minimumFractionDigits: 2, maximumFractionDigits: 4 }).format(cost.amount);
  } catch {
    return `${cost.amount} ${cost.currency}`;
  }
}

const OUTCOME_LABEL: Record<RunCall['outcome'], string> = { ok: 'Ok', error: 'Error', cancelled: 'Cancelled' };

/**
 * TASK-1114 OD-7 — the node's historical model calls (`RunNodeRollup.calls`, read from the usage
 * ledger). The durable record: it stays when the live trace has aged out. Renders nothing when the
 * server sent none (or an older server omitted the field).
 */
export function NodeModelCalls({ calls }: { calls: readonly RunCall[] | undefined }) {
  if (!calls || calls.length === 0) return null;
  return (
    <section aria-label="Model calls" className="flex flex-col gap-2">
      <h3 className="text-sm font-medium">Model calls</h3>
      <ul className="flex flex-col gap-2">
        {calls.map((call, index) => (
          <li key={`${call.attempt}-${call.startedAt}-${index}`} className="flex flex-col gap-1.5 rounded-md border p-3 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-muted-foreground text-xs">Attempt {call.attempt}</span>
              {call.model ? <span className="font-mono">{call.model}</span> : null}
              {call.provider ? <span className="text-muted-foreground text-xs">{call.provider}</span> : null}
              <Badge variant={call.outcome === 'ok' ? 'secondary' : call.outcome === 'error' ? 'destructive' : 'outline'}>{OUTCOME_LABEL[call.outcome]}</Badge>
              {call.errorCode ? <code className="font-mono text-xs">{call.errorCode}</code> : null}
            </div>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
              {call.latencyMs !== undefined ? (
                <>
                  <dt className="text-muted-foreground">Latency</dt>
                  <dd>{formatLatency(call.latencyMs)}</dd>
                </>
              ) : null}
              {call.tokens ? (
                <>
                  <dt className="text-muted-foreground">Tokens in → out</dt>
                  <dd>{`${integer.format(call.tokens.in)} → ${integer.format(call.tokens.out)}`}</dd>
                </>
              ) : null}
              {call.costEstimate ? (
                <>
                  <dt className="text-muted-foreground">Cost</dt>
                  <dd>{`${formatCost(call.costEstimate)} est.`}</dd>
                </>
              ) : null}
              {call.finishReason ? (
                <>
                  <dt className="text-muted-foreground">Finish reason</dt>
                  <dd>{call.finishReason}</dd>
                </>
              ) : null}
              {call.requestId ? (
                <>
                  <dt className="text-muted-foreground">Request id</dt>
                  <dd className="flex items-center gap-1">
                    <code className="font-mono break-all">{call.requestId}</code>
                    <CopyButton value={call.requestId} label={`Copy request id ${call.requestId}`} />
                  </dd>
                </>
              ) : null}
            </dl>
          </li>
        ))}
      </ul>
    </section>
  );
}

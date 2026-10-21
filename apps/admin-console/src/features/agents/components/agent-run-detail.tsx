'use client';

import { useState } from 'react';
import { IconArrowLeft, IconEye, IconEyeOff } from '@tabler/icons-react';
import { toast } from 'sonner';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@arcaai/ui/components/shadcn/alert-dialog';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { formatDateTime } from '@/shared/format';
import { formatCostEstimate, formatLatency } from '@/shared/run-metrics';
import { useAgentRun, useRevealAgentRun } from '../api/hooks';
import type { AgentRunDetail } from '../api/types';
import { AgentRunGuardrailBadge, AgentRunStatusBadge, callerLabel, callerTypeLabel, tokensLabel } from './agent-run-labels';

/**
 * TASK-1086 — one run of the agent: what ran (version, caller, timings, tokens, cost, guardrail) and
 * the input and output it carried.
 *
 * The input and output are PHI. They arrive MASKED (structure and string lengths only); Reveal asks
 * for confirmation first because the gateway writes every unmasked read to the audit log. The
 * revealed copy lives in this component's state only (a mutation, never the shared query cache),
 * and Hide again drops it.
 */
export function AgentRunDetailView({ slug, runId, onBack }: { slug: string; runId: string; onBack: () => void }) {
  const run = useAgentRun(slug, runId);
  const reveal = useRevealAgentRun();
  const [confirming, setConfirming] = useState(false);

  const revealed = reveal.data && reveal.data.runId === runId ? reveal.data : null;
  const shown: AgentRunDetail | null = revealed ?? run.data ?? null;

  function confirmReveal() {
    setConfirming(false);
    reveal.mutate(
      { slug, runId },
      {
        onError: () => toast.error('The run could not be revealed. Try again in a moment.'),
      },
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div>
        <Button variant="ghost" size="sm" onClick={onBack}>
          <IconArrowLeft aria-hidden />
          All runs
        </Button>
      </div>

      {run.isPending ? (
        <DetailSkeleton />
      ) : run.isError || !shown ? (
        <p role="alert" className="text-sm text-destructive">
          This run could not be loaded. It may belong to another agent, or no longer exist.
        </p>
      ) : (
        <>
          <dl className="grid grid-cols-1 gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
            <Fact label="Run id">
              <span className="font-mono text-xs break-all">{shown.runId}</span>
            </Fact>
            <Fact label="Started">{formatDateTime(shown.at)}</Fact>
            <Fact label="Status">
              <span className="flex flex-wrap items-center gap-2">
                <AgentRunStatusBadge status={shown.status} />
                {shown.errorCode ? <span className="font-mono text-xs text-muted-foreground">{shown.errorCode}</span> : null}
              </span>
            </Fact>
            <Fact label="Version">
              <span className="font-mono text-xs">v{shown.versionNumber}</span>
            </Fact>
            <Fact label="Kind">
              <span className="flex items-center gap-2">
                <Badge variant={shown.kind === 'test' ? 'secondary' : 'outline'}>{shown.kind === 'test' ? 'Test' : 'Real'}</Badge>
                <span className="text-muted-foreground">{shown.source === 'run' ? 'Async run' : 'Invocation'}</span>
              </span>
            </Fact>
            <Fact label="Caller">
              {callerLabel(shown.caller)} <span className="text-muted-foreground">({callerTypeLabel(shown.caller)})</span>
            </Fact>
            <Fact label="Latency">{formatLatency(shown.latencyMs)}</Fact>
            <Fact label="First token">{formatLatency(shown.ttftMs)}</Fact>
            <Fact label="Tokens">{tokensLabel(shown.tokens)}</Fact>
            <Fact label="Cost (estimate)">{formatCostEstimate(shown.costEstimate)}</Fact>
            <Fact label="Model">{shown.model ? `${shown.provider ?? '—'} · ${shown.model}` : '—'}</Fact>
            <Fact label="Guardrail">
              <span className="flex flex-wrap items-center gap-2">
                <AgentRunGuardrailBadge outcome={shown.guardrailOutcome} />
                {shown.guardrail?.code ? <span className="font-mono text-xs text-muted-foreground">{shown.guardrail.code}</span> : null}
                {shown.guardrail && shown.guardrail.notices.length > 0 ? (
                  <span className="text-muted-foreground">
                    {shown.guardrail.notices.length} notice{shown.guardrail.notices.length === 1 ? '' : 's'}
                  </span>
                ) : null}
              </span>
            </Fact>
          </dl>

          <section aria-labelledby="agent-run-payload" className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 id="agent-run-payload" className="text-sm font-medium">
                Input and output
              </h3>
              {shown.payload === 'present' ? (
                revealed ? (
                  <Button variant="outline" size="sm" onClick={() => reveal.reset()}>
                    <IconEyeOff aria-hidden />
                    Hide again
                  </Button>
                ) : (
                  <Button
                    variant="outline"
                    size="sm"
                    aria-label="Reveal input and output"
                    disabled={reveal.isPending}
                    onClick={() => setConfirming(true)}
                  >
                    {reveal.isPending ? <Spinner aria-hidden /> : <IconEye aria-hidden />}
                    Reveal
                  </Button>
                )
              ) : null}
            </div>
            {shown.payload === 'expired' ? (
              <p className="text-sm text-muted-foreground">The input and output were removed when the run passed the result-retention window.</p>
            ) : shown.payload === 'absent' ? (
              <p className="text-sm text-muted-foreground">This run was recorded before inputs and outputs were kept, so there is nothing to show.</p>
            ) : (
              <>
                {!revealed ? (
                  <p className="text-sm text-muted-foreground">Hidden because they may contain patient data. Each value shows only its length.</p>
                ) : null}
                <Payload label="Input" value={shown.input} />
                <Payload label="Output" value={shown.output} />
              </>
            )}
          </section>
        </>
      )}

      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Reveal this run’s input and output?</AlertDialogTitle>
            <AlertDialogDescription>
              They may contain patient data. Revealing them is recorded in the audit log under your name.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={confirmReveal}>Reveal</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function Payload({ label, value }: { label: string; value: unknown }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      {value === null || value === undefined ? (
        <span className="text-sm text-muted-foreground">None</span>
      ) : (
        <pre
          className="max-h-72 overflow-auto rounded-md border bg-muted/40 p-3 font-mono text-xs whitespace-pre-wrap break-words"
          tabIndex={0}
          aria-label={label}
        >
          {typeof value === 'string' ? value : JSON.stringify(value, null, 2)}
        </pre>
      )}
    </div>
  );
}

function DetailSkeleton() {
  return (
    <div className="flex flex-col gap-4" aria-hidden>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {Array.from({ length: 8 }, (_, index) => (
          <div key={index} className="flex flex-col gap-1">
            <Skeleton className="h-3 w-16" />
            <Skeleton className="h-4 w-32" />
          </div>
        ))}
      </div>
      <Skeleton className="h-4 w-28" />
      <Skeleton className="h-24 w-full" />
      <Skeleton className="h-24 w-full" />
    </div>
  );
}

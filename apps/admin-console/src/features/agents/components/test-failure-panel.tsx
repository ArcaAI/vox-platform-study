'use client';

/**
 * TASK-1080 C1 #5 / #8 — a failed test run, kept on screen until the next run.
 *
 * A guardrail block reuses the console's shared `GuardrailBlockPanel` (the one the LLM playground
 * renders); everything else is an inline alert that LISTS what the gateway named (input-schema
 * problems, missing prompt values, findings) — and every shape offers the same Retry.
 */
import { IconAlertTriangle, IconRefresh } from '@tabler/icons-react';
import { Alert, AlertDescription, AlertTitle } from '@arcaai/ui/components/shadcn/alert';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { GuardrailBlockPanel } from '@/shared/guardrail';
import type { TestFailure } from '../lib/test-failure';

export function TestFailurePanel({ failure, onRetry }: { failure: TestFailure; onRetry?: () => void }) {
  if (failure.kind === 'guardrail') {
    return <GuardrailBlockPanel notice={failure.outcome.notice} code={failure.outcome.code} onRetry={onRetry} retryLabel="Retry" />;
  }
  return (
    <Alert variant="destructive" role="alert">
      <IconAlertTriangle aria-hidden />
      <AlertTitle>{failure.title}</AlertTitle>
      <AlertDescription>
        <div className="flex flex-col gap-2">
          {failure.detail ? <p>{failure.detail}</p> : null}
          {failure.kind === 'problems' ? (
            <ul className="list-disc pl-5" aria-label="Problems">
              {failure.items.map((item) => (
                <li key={item} className="font-mono text-xs">
                  {item}
                </li>
              ))}
            </ul>
          ) : null}
          {failure.kind === 'findings' ? (
            <ul className="flex flex-col gap-1" aria-label="Findings">
              {failure.findings.map((finding, index) => (
                <li key={`${finding.path}-${index}`} className="flex flex-wrap items-start gap-2">
                  <Badge variant={finding.severity === 'ERROR' ? 'destructive' : 'secondary'}>{finding.severity === 'ERROR' ? 'Must fix' : 'Warning'}</Badge>
                  <span>{finding.message}</span>
                  <span className="text-muted-foreground font-mono text-xs">{finding.code}</span>
                </li>
              ))}
            </ul>
          ) : null}
          {onRetry ? (
            <Button type="button" size="sm" variant="outline" className="self-start" onClick={onRetry}>
              <IconRefresh aria-hidden className="size-4" />
              Retry
            </Button>
          ) : null}
        </div>
      </AlertDescription>
    </Alert>
  );
}

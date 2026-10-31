'use client';

import { IconAlertTriangle, IconRefresh } from '@tabler/icons-react';
import { Button } from '@arcaai/ui/components/shadcn/button';

export interface PlaygroundErrorDetails {
  method: string;
  path: string;
  status?: number;
  requestId?: string;
}

/**
 * TASK-1109 R4 — a plain-language playground error. The title says what
 * failed in the caller's words; the request itself (method, route, status,
 * request id — the caller's own request, no PHI, OD-4) is a debugging aid
 * kept in a collapsed native `<details>` disclosure, never visible copy.
 */
export function PlaygroundError({
  title,
  description,
  onRetry,
  retryLabel = 'Retry',
  details,
}: {
  title: string;
  description?: string;
  onRetry?: () => void;
  /** Accessible name for the Retry button when "Retry" alone is ambiguous. */
  retryLabel?: string;
  details?: PlaygroundErrorDetails;
}) {
  return (
    <div role="alert" data-slot="playground-error" className="border-destructive/40 flex flex-col gap-1.5 rounded-md border px-3 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <IconAlertTriangle aria-hidden className="text-destructive size-4 shrink-0" />
        <span className="text-sm font-medium">{title}</span>
        {onRetry ? (
          <Button variant="outline" size="sm" aria-label={retryLabel} onClick={onRetry} className="ml-auto">
            <IconRefresh aria-hidden />
            Retry
          </Button>
        ) : null}
      </div>
      {description ? <p className="text-muted-foreground text-sm">{description}</p> : null}
      {details ? (
        <details className="text-xs">
          <summary className="text-muted-foreground cursor-pointer">Request details</summary>
          <dl className="mt-1 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 font-mono">
            <dt className="text-muted-foreground">Request</dt>
            <dd className="truncate">{`${details.method} ${details.path}`}</dd>
            {details.status !== undefined ? (
              <>
                <dt className="text-muted-foreground">Status</dt>
                <dd>{details.status}</dd>
              </>
            ) : null}
            {details.requestId ? (
              <>
                <dt className="text-muted-foreground">Request id</dt>
                <dd className="truncate">{details.requestId}</dd>
              </>
            ) : null}
          </dl>
        </details>
      ) : null}
    </div>
  );
}

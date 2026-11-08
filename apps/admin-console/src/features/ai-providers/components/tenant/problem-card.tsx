'use client';

import type { ReactNode } from 'react';
import { IconAlertTriangle, IconInfoCircle } from '@tabler/icons-react';
import { StatusBadge } from '@arcaai/ui/components/shared/status-badge';
import { cn } from '@arcaai/ui';
import type { EndpointProblem } from './endpoint-problems';

/**
 * One problem, the way the Errors board draws it: what went wrong, then how to fix it, then the
 * actions that fix it. A "no model list" result is information, not a failure, so it is a status,
 * not an alert.
 */
export function ProblemCard({ problem, actions, children }: { problem: EndpointProblem; actions?: ReactNode; children?: ReactNode }) {
  const informational = problem.key === 'no-model-list';
  return (
    <div
      role={informational ? 'status' : 'alert'}
      className={cn('flex flex-col gap-3 rounded-md border p-4 text-sm', informational ? 'border-border' : 'border-destructive/40 bg-destructive/5')}
    >
      <div className="flex flex-wrap items-center gap-2">
        {informational ? <IconInfoCircle aria-hidden className="text-muted-foreground size-4" /> : <IconAlertTriangle aria-hidden className="text-destructive size-4" />}
        <p className="font-medium">{problem.title}</p>
        <StatusBadge label={problem.badge} colorRole={informational ? 'success' : 'destructive'} />
      </div>
      <p className="text-muted-foreground">{problem.body}</p>
      <div className="flex flex-col gap-1">
        <p className="font-medium">{problem.fixesTitle}</p>
        <ul className="list-disc space-y-1 pl-5">
          {problem.fixes.map((fix) => (
            <li key={fix}>{fix}</li>
          ))}
        </ul>
      </div>
      {children}
      {actions ? <div className="flex flex-wrap gap-2">{actions}</div> : null}
    </div>
  );
}

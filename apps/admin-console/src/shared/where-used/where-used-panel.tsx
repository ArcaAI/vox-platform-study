'use client';

/**
 * TASK-1081 — "Used by", for delete confirms and detail drawers.
 *
 * Four honest states, because the cost of getting one wrong is an admin deleting something that is
 * in use: CHECKING (skeleton), COULD NOT CHECK (said in words — never rendered as "unused"), UNUSED,
 * and USED (counted, grouped, linked). The lookup is advice, so none of these states ever disables
 * the action the panel sits beside.
 */
import Link from 'next/link';
import { IconRefresh } from '@tabler/icons-react';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import type { WhereUsedGroup } from './groups';

export interface WhereUsedPanelProps {
  /** "this prompt", "this document template" — completes "Couldn't check where … is used". */
  subject: string;
  isPending: boolean;
  /** Any truthy value means the lookup failed. */
  error?: unknown;
  onRetry?: () => void;
  /** Said under the failure line, e.g. "You can still delete it." */
  errorHint?: string;
  count: number | undefined;
  groups: readonly WhereUsedGroup[];
}

export function WhereUsedPanel({ subject, isPending, error, onRetry, errorHint, count, groups }: WhereUsedPanelProps) {
  if (isPending) {
    return (
      <div role="status" aria-busy="true" aria-label={`Checking where ${subject} is used`} className="flex flex-col gap-2">
        <Skeleton className="h-4 w-1/3" />
        <Skeleton className="h-4 w-3/4" />
      </div>
    );
  }

  if (error || count === undefined) {
    return (
      <div role="status" className="flex flex-col items-start gap-1 text-sm">
        <p className="font-medium">Couldn&rsquo;t check where {subject} is used.</p>
        {errorHint ? <p className="text-muted-foreground">{errorHint}</p> : null}
        {onRetry ? (
          <Button type="button" variant="outline" size="sm" onClick={onRetry}>
            <IconRefresh aria-hidden />
            Retry
          </Button>
        ) : null}
      </div>
    );
  }

  const populated = groups.filter((group) => group.items.length > 0);
  if (count === 0 && populated.length === 0) {
    return <p className="text-muted-foreground text-sm">Nothing uses {subject} right now.</p>;
  }

  return (
    <div className="flex flex-col gap-3 text-sm">
      <p className="font-medium">Used by {count}</p>
      {populated.map((group) => (
        <div key={group.key} role="group" aria-label={`${group.title} (${group.items.length})`} className="flex flex-col gap-1">
          <p className="text-muted-foreground text-xs font-medium tracking-wide uppercase" aria-hidden>
            {group.title} ({group.items.length})
          </p>
          <ul className="flex flex-col gap-1">
            {group.items.map((item) => (
              <li key={item.key} className="flex flex-wrap items-baseline gap-x-2">
                {item.href ? (
                  <Link href={item.href} className="text-foreground font-medium underline underline-offset-2">
                    {item.label}
                  </Link>
                ) : (
                  <span className="font-medium">{item.label}</span>
                )}
                {item.detail ? <span className="text-muted-foreground">{item.detail}</span> : null}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

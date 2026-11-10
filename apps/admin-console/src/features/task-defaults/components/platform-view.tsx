'use client';

import { useState } from 'react';
import { IconPencil } from '@tabler/icons-react';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@arcaai/ui/components/shadcn/table';
import { StatusBadge } from '@/shared/ai-platform/badges';
import { useOverridingTenants, usePlatformDefaultsOff, useRetryBudget } from '../api/hooks';
import { chainOf } from '../api/order';
import { TASKS, type RoutingRow, type TaskInfo } from '../api/types';
import { RetryPanel, retrySummary } from './retry-panel';
import { TaskDefaultEditor } from './task-default-editor';
import type { Candidates } from './use-candidates';
import { SYSTEM_TENANT_ID } from '@/shared/catalog';

export function ModelCell({ name, provider }: { name: string; provider: string | null }) {
  return (
    <div className="flex min-w-0 flex-col">
      <span className="truncate font-mono text-sm">{name}</span>
      {provider ? <span className="text-muted-foreground truncate text-xs">{provider}</span> : null}
    </div>
  );
}

/** The platform view: one row per task, the retry panel, and the edit drawer. */
export function PlatformView({ rows, candidates }: { rows: readonly RoutingRow[]; candidates: Candidates }) {
  const retry = useRetryBudget('system');
  const overriding = useOverridingTenants(true);
  const turnedOff = usePlatformDefaultsOff(true);
  const [editing, setEditing] = useState<TaskInfo | null>(null);

  return (
    <div className="flex flex-col gap-4">
      <div className="bg-card overflow-x-auto rounded-lg border">
        <Table aria-label="Platform task defaults" className="[&_td:not(:last-child)]:whitespace-normal [&_th]:whitespace-normal [&_td]:break-words">
          <TableHeader>
            <TableRow>
              <TableHead>Task</TableHead>
              <TableHead>Platform default</TableHead>
              <TableHead>Fallbacks, in order</TableHead>
              <TableHead>Retries by path</TableHead>
              <TableHead>Tenants overriding</TableHead>
              <TableHead>Turned platform defaults off</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="text-right">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {TASKS.map((task) => {
              const chain = chainOf(rows, task.key);
              const [primary, ...fallbacks] = chain;
              return (
                <TableRow key={task.key}>
                  <TableCell>
                    <div className="flex flex-col">
                      <span className="font-medium">{task.label}</span>
                      <span className="text-muted-foreground text-xs">
                        {task.capability} · <span className="font-mono">{task.key}</span>
                      </span>
                    </div>
                  </TableCell>
                  <TableCell>{primary ? <ModelCell {...candidates.describe(primary)} /> : <span className="text-muted-foreground">Not set</span>}</TableCell>
                  <TableCell>
                    {fallbacks.length === 0 ? (
                      <span className="text-muted-foreground">None</span>
                    ) : (
                      <ol className="flex flex-col gap-0.5">
                        {fallbacks.map((row, index) => (
                          <li key={row.id} className="flex items-baseline gap-1.5 text-sm">
                            <span className="text-muted-foreground tabular-nums">{index + 1}.</span>
                            <span className="font-mono">{candidates.describe(row).name}</span>
                          </li>
                        ))}
                      </ol>
                    )}
                  </TableCell>
                  <TableCell className="text-sm">
                    <div>Live {retry.budget.liveRetries} · {Math.round(retry.budget.liveBudgetMs / 1000)} s</div>
                    <div className="text-muted-foreground">Batch {retry.budget.batchRetries} · {Math.round(retry.budget.batchBudgetMs / 1000)} s</div>
                  </TableCell>
                  <TableCell>
                    {overriding.isPending ? (
                      <Skeleton aria-hidden className="h-4 w-12" />
                    ) : (
                      <span title={(overriding.byTask[task.key] ?? []).join(', ')}>
                        {overriding.counts[task.key] ?? 0} of {overriding.tenantCount}
                      </span>
                    )}
                  </TableCell>
                  <TableCell>
                    {turnedOff.isPending ? (
                      <Skeleton aria-hidden className="h-4 w-12" />
                    ) : turnedOff.error ? (
                      <span className="text-muted-foreground" title="Couldn't load the tenants that turned platform defaults off">
                        —
                      </span>
                    ) : (
                      <span title={turnedOff.byTask(task.key).tenants.map((tenant) => tenant.name).join(', ')}>
                        {turnedOff.byTask(task.key).count} of {overriding.tenantCount}
                      </span>
                    )}
                  </TableCell>
                  <TableCell>{primary ? <StatusBadge tone="ok">Ready</StatusBadge> : <StatusBadge tone="warn">No default</StatusBadge>}</TableCell>
                  <TableCell className="text-right whitespace-nowrap">
                    <Button size="sm" variant="outline" onClick={() => setEditing(task)} aria-label={`Edit ${task.label}`}>
                      <IconPencil aria-hidden />
                      Edit
                    </Button>
                  </TableCell>
                </TableRow>
              );
            })}
            <TableRow>
              <TableCell>
                <div className="flex flex-col">
                  <span className="font-medium">Embeddings</span>
                  <span className="text-muted-foreground text-xs">Embeddings</span>
                </div>
              </TableCell>
              <TableCell>
                {candidates.embeddings ? <ModelCell name={candidates.embeddings.name} provider={candidates.embeddings.provider} /> : <span className="text-muted-foreground">Set by HOPE</span>}
              </TableCell>
              <TableCell>
                <span className="text-muted-foreground">None</span>
              </TableCell>
              <TableCell className="text-sm">
                <div className="text-muted-foreground">Batch {retry.budget.batchRetries} · {Math.round(retry.budget.batchBudgetMs / 1000)} s</div>
              </TableCell>
              <TableCell>
                <span className="text-muted-foreground">Tenants can&rsquo;t change</span>
              </TableCell>
              <TableCell>
                <span className="text-muted-foreground">Tenants can&rsquo;t change</span>
              </TableCell>
              <TableCell>
                <div className="flex flex-wrap gap-1">
                  <StatusBadge tone="neutral">Platform only</StatusBadge>
                  {candidates.embeddings && !candidates.embeddings.usable ? <StatusBadge tone="warn">Missing on provider</StatusBadge> : null}
                </div>
              </TableCell>
              <TableCell />
            </TableRow>
          </TableBody>
        </Table>
      </div>

      <RetryPanel scope="system" canEdit />

      {editing ? (
        <TaskDefaultEditor
          open
          onOpenChange={(open) => (open ? undefined : setEditing(null))}
          task={editing}
          tier="platform"
          tenantId={SYSTEM_TENANT_ID}
          candidates={candidates}
          retrySummary={{
            live: retrySummary(retry.budget.liveRetries, retry.budget.liveBudgetMs),
            batch: retrySummary(retry.budget.batchRetries, retry.budget.batchBudgetMs),
          }}
          affected={
            overriding.isPending
              ? null
              : {
                  overriding: overriding.byTask[editing.key] ?? [],
                  inheriting: overriding.tenantNames.filter((name) => !(overriding.byTask[editing.key] ?? []).includes(name)),
                  turnedOff: turnedOff.isPending ? undefined : turnedOff.error ? null : turnedOff.byTask(editing.key).tenants.map((tenant) => tenant.name),
                }
          }
        />
      ) : null}
    </div>
  );
}

// Re-exported for the tenant view.
export { TASKS };

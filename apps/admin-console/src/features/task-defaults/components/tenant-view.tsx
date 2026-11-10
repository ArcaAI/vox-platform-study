'use client';

import { useState } from 'react';
import Link from 'next/link';
import { IconPencil } from '@tabler/icons-react';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@arcaai/ui/components/shadcn/table';
import { StatusBadge } from '@/shared/ai-platform/badges';
import { pluralize } from '@/shared/ai-platform/format';
import { useFallbackOffAgents, usePlatformDefaultsSwitch, useRetryBudget } from '../api/hooks';
import { chainOf } from '../api/order';
import { TASKS, type AgentLite, type PlatformDefaultModel, type PlatformTaskDefaults, type RoutingRow, type TaskInfo } from '../api/types';
import { FollowOverrideSelect, FollowPlatformDefaultsPanel, NotUsedNote } from './follow-platform-defaults';
import { ModelCell } from './platform-view';
import { RetryPanel, retrySummary } from './retry-panel';
import { TaskDefaultEditor } from './task-default-editor';
import type { Candidates } from './use-candidates';

function agentHref(agent: AgentLite): string {
  return `/agents/${encodeURIComponent(agent.id)}/studio`;
}

function AgentsOffCell({ agents, pending }: { agents: AgentLite[]; pending: boolean }) {
  if (pending) return <Skeleton aria-hidden className="h-4 w-16" />;
  if (agents.length === 0) return <span className="text-muted-foreground">None</span>;
  return (
    <Link href={agents.length === 1 ? agentHref(agents[0]!) : '/agents'} className="text-foreground underline-offset-4 hover:underline">
      {pluralize(agents.length, 'agent')}
    </Link>
  );
}

/** The tenant view: own default or the inherited platform default, the full order, agents with fallback off. */
export function TenantView({
  tenantId,
  tenantLabel,
  ownRows,
  platformDefaults,
  candidates,
  readOnlyReason,
}: {
  tenantId: string;
  tenantLabel: string;
  /** TASK-1168 AC-11: set when a platform admin works as the tenant; the switch is then read-only. */
  readOnlyReason: string | null;
  ownRows: readonly RoutingRow[];
  /** The platform defaults by name (`GET …/platform-defaults`); `null` while unknown or unreadable. */
  platformDefaults: readonly PlatformTaskDefaults[] | null;
  candidates: Candidates;
}) {
  const retry = useRetryBudget('tenant');
  const off = useFallbackOffAgents(true);
  const follow = usePlatformDefaultsSwitch('tenant');
  const [openOrder, setOpenOrder] = useState<string | null>(null);
  const [editing, setEditing] = useState<TaskInfo | null>(null);

  const platformChain = (task: TaskInfo): PlatformDefaultModel[] | null =>
    platformDefaults ? (platformDefaults.find((entry) => entry.taskKey === task.key)?.models ?? []) : null;
  const platformText = (task: TaskInfo): string => {
    const chain = platformChain(task);
    if (!chain) return 'Set by HOPE';
    if (chain.length === 0) return 'No platform default';
    return chain.map((model) => (model.providerName ? `${model.modelSlug} · ${model.providerName}` : model.modelSlug)).join(', then ');
  };

  return (
    <div className="flex flex-col gap-4">
      <FollowPlatformDefaultsPanel view={follow} tenantLabel={tenantLabel} readOnlyReason={readOnlyReason} />

      <div className="bg-card overflow-x-auto rounded-lg border">
        <Table aria-label="Your task defaults" className="[&_td:not(:last-child)]:whitespace-normal [&_th]:whitespace-normal [&_td]:break-words">
          <TableHeader>
            <TableRow>
              <TableHead>Task</TableHead>
              <TableHead>Your default</TableHead>
              <TableHead>Platform default</TableHead>
              <TableHead>Uses platform default</TableHead>
              <TableHead>Agents with fallback off</TableHead>
              <TableHead className="text-right">Order</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {TASKS.map((task) => {
              const own = chainOf(ownRows, task.key);
              const [first, ...rest] = own;
              const platform = platformChain(task);
              const shown = openOrder === task.key;
              return (
                <TableRow key={task.key}>
                  <TableCell>
                    <div className="flex flex-col">
                      <span className="font-medium">{task.label}</span>
                      <span className="text-muted-foreground text-xs">{task.capability}</span>
                    </div>
                  </TableCell>
                  <TableCell>
                    {first ? (
                      <div className="flex flex-col gap-0.5">
                        <ModelCell {...candidates.describe(first)} />
                        {rest.length > 0 ? <span className="text-muted-foreground text-xs">then {rest.map((row) => candidates.describe(row).name).join(', then ')}</span> : null}
                      </div>
                    ) : (
                      <StatusBadge tone="neutral">Platform default (inherited)</StatusBadge>
                    )}
                  </TableCell>
                  <TableCell>
                    {!follow.isPending && !follow.effective[task.key] ? (
                      <NotUsedNote task={task} view={follow} />
                    ) : platform && platform.length > 0 ? (
                      <ModelCell name={platform[0]!.modelSlug} provider={platform[0]!.providerName} />
                    ) : (
                      <span className="text-muted-foreground">{platformText(task)}</span>
                    )}
                    {follow.effective[task.key] && platform && platform.length > 1 ? <span className="text-muted-foreground text-xs">then {platform.slice(1).map((model) => model.modelSlug).join(', then ')}</span> : null}
                  </TableCell>
                  <TableCell>
                    <FollowOverrideSelect task={task} view={follow} readOnlyReason={readOnlyReason} />
                  </TableCell>
                  <TableCell>
                    <AgentsOffCell agents={off.byTask[task.key] ?? []} pending={off.isPending} />
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex flex-wrap justify-end gap-1.5">
                      <Button size="sm" variant="outline" aria-expanded={shown} onClick={() => setOpenOrder(shown ? null : task.key)} aria-label={`${shown ? 'Hide' : 'Show'} order for ${task.label}`}>
                        {shown ? 'Hide order' : 'Show order'}
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => setEditing(task)} aria-label={`Edit ${task.label}`}>
                        <IconPencil aria-hidden />
                        Edit
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              );
            })}
            <TableRow>
              <TableCell>
                <div className="flex flex-col">
                  <span className="font-medium">Embeddings</span>
                  <span className="text-muted-foreground text-xs">Set by HOPE</span>
                </div>
              </TableCell>
              <TableCell colSpan={5} className="whitespace-normal">
                <span className="text-muted-foreground text-sm">
                  HOPE chooses and runs the model that powers search in your Knowledge Base
                  {candidates.embeddings ? (
                    <>
                      {' '}
                      (currently <span className="font-mono">{candidates.embeddings.name}</span>)
                    </>
                  ) : null}
                  . You can&rsquo;t change it.
                </span>
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </div>

      {openOrder ? (
        <FullOrder
          task={TASKS.find((task) => task.key === openOrder)!}
          tenantLabel={tenantLabel}
          own={chainOf(ownRows, openOrder)}
          platformText={platformText(TASKS.find((task) => task.key === openOrder)!)}
          agents={off.byTask[openOrder] ?? []}
          candidates={candidates}
          platformDefaultsOff={!follow.isPending && !follow.effective[openOrder as keyof typeof follow.effective]}
        />
      ) : null}

      <section aria-label="Fallback is set on each agent" className="bg-card flex flex-col gap-1.5 rounded-lg border p-4 text-sm">
        <h2 className="text-sm font-medium">Fallback is set on each agent</h2>
        <p className="text-muted-foreground">
          Every agent has a &ldquo;Switch to fallbacks when the model fails&rdquo; setting, on by default. When it is on, a failed request moves down the order above. Turned off, it holds on
          every model, built-in ones included: only the agent&rsquo;s own model runs, its own fallbacks and the task defaults are not tried, and after its retries the doctor sees an error they
          can retry. Change it on the agent.
        </p>
      </section>

      <RetryPanel scope="tenant" canEdit />

      {editing ? (
        <TaskDefaultEditor
          open
          onOpenChange={(open) => (open ? undefined : setEditing(null))}
          task={editing}
          tier="tenant"
          tenantId={tenantId}
          candidates={candidates}
          belowTier={platformText(editing)}
          platformDefaultsOff={!follow.isPending && !follow.effective[editing.key]}
          retrySummary={{
            live: retrySummary(retry.budget.liveRetries, retry.budget.liveBudgetMs),
            batch: retrySummary(retry.budget.batchRetries, retry.budget.batchBudgetMs),
          }}
        />
      ) : null}
    </div>
  );
}

function Stage({ title, detail, badge }: { title: string; detail: string; badge?: React.ReactNode }) {
  return (
    <li className="flex flex-wrap items-start justify-between gap-3 rounded-md border p-3">
      <div className="flex flex-col gap-0.5">
        <span className="text-sm font-medium">{title}</span>
        <span className="text-muted-foreground text-xs">{detail}</span>
      </div>
      {badge}
    </li>
  );
}

function FullOrder({
  task,
  tenantLabel,
  own,
  platformText,
  agents,
  candidates,
  platformDefaultsOff,
}: {
  task: TaskInfo;
  tenantLabel: string;
  own: RoutingRow[];
  platformText: string;
  agents: AgentLite[];
  candidates: Candidates;
  platformDefaultsOff: boolean;
}) {
  return (
    <section aria-label={`${task.label}: the full order`} className="bg-card flex flex-col gap-3 rounded-lg border p-4">
      <div>
        <h2 className="text-sm font-medium">{task.label}: the full order</h2>
        <p className="text-muted-foreground text-xs">Each candidate gets its retries before the next one starts. Your default and the platform default change only the model and provider; the agent&rsquo;s prompt stays.</p>
      </div>
      <ol className="flex flex-col gap-2">
        <Stage title="The agent’s model" detail="Chosen in each agent’s settings." />
        <Stage title="The agent’s fallback models" detail="Tried in order if the agent’s model fails." />
        <Stage
          title="Your default"
          detail={own.length > 0 ? own.map((row) => candidates.describe(row).name).join(', then ') : `${tenantLabel} has no default for ${task.label}.`}
          badge={own.length > 0 ? undefined : <StatusBadge tone="neutral">Skipped</StatusBadge>}
        />
        <Stage
          title="Platform default (inherited)"
          detail={platformDefaultsOff ? 'Platform defaults are off for this task: if everything above fails, the request stops and the doctor can retry.' : platformText}
          badge={platformDefaultsOff ? <StatusBadge tone="neutral">Not used</StatusBadge> : undefined}
        />
      </ol>
      {agents.length > 0 ? (
        <div className="text-sm">
          <p className="text-muted-foreground text-xs">Agents with fallback off</p>
          <ul className="flex flex-wrap gap-x-3">
            {agents.map((agent) => (
              <li key={agent.id}>
                <Link href={agentHref(agent)} className="text-foreground underline-offset-4 hover:underline">
                  {agent.name}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

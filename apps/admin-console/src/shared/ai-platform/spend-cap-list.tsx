'use client';

import type { ReactNode } from 'react';
import { Progress } from '@arcaai/ui/components/shadcn/progress';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@arcaai/ui/components/shadcn/table';
import { formatMicros } from '@/shared/format';
import { StatusBadge } from './badges';
import type { ProviderSpendCap } from './spend-caps';
import { CAPABILITY_LABEL, type DirectoryService, type ProviderEntry } from './use-provider-directory';

export function capabilityOf(service: string): string {
  return CAPABILITY_LABEL[service as DirectoryService] ?? service;
}

/** The provider's display name from the platform directory, else the provider id. */
export function capProviderName(cap: Pick<ProviderSpendCap, 'service' | 'provider'>, entries: readonly ProviderEntry[]): string {
  const match = entries.find((entry) => entry.kind === 'built-in' && entry.service === cap.service && entry.provider === cap.provider && entry.slug === cap.provider);
  return match?.name ?? entries.find((entry) => entry.kind === 'built-in' && entry.service === cap.service && entry.provider === cap.provider)?.name ?? cap.provider;
}

/** "LLM · Azure OpenAI" — how a cap is named in labels and dialog titles. */
export function capLabel(cap: Pick<ProviderSpendCap, 'service' | 'provider'>, entries: readonly ProviderEntry[]): string {
  return `${capabilityOf(cap.service)} · ${capProviderName(cap, entries)}`;
}

function CapState({ cap }: { cap: ProviderSpendCap }) {
  if (cap.resourceStatus === 'DISABLED') return <StatusBadge tone="neutral">Off</StatusBadge>;
  if (cap.reached) return <StatusBadge tone="bad">Reached</StatusBadge>;
  if ((cap.spentPct ?? 0) >= 80) return <StatusBadge tone="warn">Near the cap</StatusBadge>;
  return <StatusBadge tone="ok">Within the cap</StatusBadge>;
}

/**
 * The caps with this month's platform-funded spend against each: a progress bar (labelled with the percent, so
 * never colour alone), the amounts, and the state. `actions` renders per-row controls (the admin view).
 */
export function SpendCapTable({
  caps,
  entries,
  actions,
}: {
  caps: readonly ProviderSpendCap[];
  entries: readonly ProviderEntry[];
  actions?: (cap: ProviderSpendCap) => ReactNode;
}) {
  return (
    <div className="overflow-x-auto">
      <Table aria-label="Monthly spend caps">
        <TableHeader>
          <TableRow>
            <TableHead>Provider</TableHead>
            <TableHead>Applies to</TableHead>
            <TableHead className="min-w-48">This month</TableHead>
            <TableHead>Notify at</TableHead>
            <TableHead>State</TableHead>
            {actions ? (
              <TableHead>
                <span className="sr-only">Actions</span>
              </TableHead>
            ) : null}
          </TableRow>
        </TableHeader>
        <TableBody>
          {caps.map((cap) => {
            const label = capLabel(cap, entries);
            const connection = cap.connectionId ? (entries.find((entry) => entry.id === cap.connectionId)?.name ?? cap.connectionId) : null;
            const pct = cap.spentPct;
            return (
              <TableRow key={cap.id}>
                <TableCell>
                  <div className="flex flex-col">
                    <span>{capProviderName(cap, entries)}</span>
                    <span className="text-muted-foreground text-xs">{capabilityOf(cap.service)}</span>
                  </div>
                </TableCell>
                <TableCell>{connection ? <span>Only {connection}</span> : <span className="text-muted-foreground">All platform connections</span>}</TableCell>
                <TableCell>
                  <div className="flex flex-col gap-1">
                    <span className="text-sm tabular-nums">
                      {cap.spentMicros === null ? '—' : formatMicros(String(cap.spentMicros))} of {formatMicros(String(cap.monthlyCapMicros))}
                      {pct !== null ? <span className="text-muted-foreground"> ({pct}%)</span> : null}
                    </span>
                    {pct !== null ? <Progress aria-label={`${label}: ${pct}% of the monthly cap spent`} value={Math.min(pct, 100)} /> : null}
                  </div>
                </TableCell>
                <TableCell className="tabular-nums">{cap.notifyAtPct.map((value) => `${value}%`).join(', ')}</TableCell>
                <TableCell>
                  <CapState cap={cap} />
                </TableCell>
                {actions ? <TableCell className="text-right">{actions(cap)}</TableCell> : null}
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}

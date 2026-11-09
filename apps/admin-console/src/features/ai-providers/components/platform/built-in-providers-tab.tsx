'use client';

import { IconAlertTriangle, IconPlugConnected } from '@tabler/icons-react';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@arcaai/ui/components/shadcn/empty';
import { Input } from '@arcaai/ui/components/shadcn/input';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { NativeSelect, NativeSelectOption } from '@arcaai/ui/components/shadcn/native-select';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@arcaai/ui/components/shadcn/table';
import { formatNumber, formatRelativeTime } from '@/shared/format';
import {
  CAPABILITY_LABELS,
  INFERENCE_CAPABILITIES,
  PROVIDER_STATUS,
  hostOf,
  providerHref,
  type ProviderGroup,
  type ProviderStatusKey,
} from '../../model/provider-catalogue';
import { CapabilityBadges, ProviderStatusBadge } from '../shared/provider-badges';

export interface BuiltInProvidersTabProps {
  groups: ProviderGroup[];
  isLoading: boolean;
  isError: boolean;
  onRetry: () => void;
  /** Attempts in the last 24 h, by provider id; absent while the activity read is pending. */
  attemptsByProvider: ReadonlyMap<string, number> | undefined;
}

const KIND_OPTIONS = [
  { value: 'all', label: 'Self-hosted and cloud' },
  { value: 'self-hosted', label: 'Self-hosted' },
  { value: 'cloud', label: 'Cloud' },
] as const;

const STATUS_ORDER: readonly ProviderStatusKey[] = ['healthy', 'degraded', 'unreachable', 'not-tested', 'off', 'suspended'];

/** A cloud account with no key yet has nothing to test: its row asks to finish the setup. */
function needsSetup(group: ProviderGroup): boolean {
  return group.kind === 'cloud' && !group.hasKey && group.status === 'not-tested';
}

/** A provider's type and kind on one line: "LM Studio · Self-hosted". */
export function typeAndKind(group: Pick<ProviderGroup, 'typeLabel' | 'kind'>): string {
  return `${group.typeLabel} · ${group.kind === 'cloud' ? 'Cloud' : 'Self-hosted'}`;
}

function TableSkeleton() {
  return (
    <div className="flex flex-col gap-2" aria-hidden>
      {Array.from({ length: 6 }, (_, index) => (
        <Skeleton key={index} data-testid="provider-row-skeleton" className="h-10 w-full" />
      ))}
    </div>
  );
}

export function ListError({ title, onRetry }: { title: string; onRetry: () => void }) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <IconAlertTriangle aria-hidden />
        </EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>The request failed. Check your connection and try again.</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button variant="outline" onClick={onRetry}>
          Try again
        </Button>
      </EmptyContent>
    </Empty>
  );
}

/** The platform's Built-in tab (board `AIProviders`). */
export function BuiltInProvidersTab({ groups, isLoading, isError, onRetry, attemptsByProvider }: BuiltInProvidersTabProps) {
  const [search, setSearch] = useState('');
  const [type, setType] = useState('all');
  const [kind, setKind] = useState<(typeof KIND_OPTIONS)[number]['value']>('all');
  const [capability, setCapability] = useState('all');
  const [status, setStatus] = useState('all');

  const typeOptions = useMemo(() => [...new Set(groups.map((group) => group.typeLabel))].sort(), [groups]);

  const visible = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return groups.filter((group) => {
      if (needle && !`${group.name} ${group.slug} ${group.baseUrl ?? ''}`.toLowerCase().includes(needle)) return false;
      if (type !== 'all' && group.typeLabel !== type) return false;
      if (kind !== 'all' && group.kind !== kind) return false;
      if (capability !== 'all' && !group.capabilities.includes(capability as ProviderGroup['capabilities'][number])) return false;
      if (status !== 'all' && group.status !== status) return false;
      return true;
    });
  }, [groups, search, type, kind, capability, status]);

  if (isError) return <ListError title="Providers didn’t load" onRetry={onRetry} />;
  if (isLoading) return <TableSkeleton />;

  if (groups.length === 0) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <IconPlugConnected aria-hidden />
          </EmptyMedia>
          <EmptyTitle>No built-in providers yet</EmptyTitle>
          <EmptyDescription>Register a server HOPE runs or a vendor account. Models you register from it are built-in for every tenant.</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button asChild>
            <Link href="/ai-providers/new">Register provider</Link>
          </Button>
        </EmptyContent>
      </Empty>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end gap-2" role="group" aria-label="Filters">
        <div className="flex min-w-48 flex-1 flex-col gap-1">
          <Label htmlFor="providers-search" className="sr-only">
            Search providers
          </Label>
          <Input id="providers-search" type="search" placeholder="Search by name or host" value={search} onChange={(event) => setSearch(event.target.value)} />
        </div>
        <FilterSelect id="providers-type" label="Type" value={type} onChange={setType}>
          <NativeSelectOption value="all">All types</NativeSelectOption>
          {typeOptions.map((label) => (
            <NativeSelectOption key={label} value={label}>
              {label}
            </NativeSelectOption>
          ))}
        </FilterSelect>
        <FilterSelect id="providers-kind" label="Kind" value={kind} onChange={(value) => setKind(value as typeof kind)}>
          {KIND_OPTIONS.map((option) => (
            <NativeSelectOption key={option.value} value={option.value}>
              {option.label}
            </NativeSelectOption>
          ))}
        </FilterSelect>
        <FilterSelect id="providers-capability" label="Capability" value={capability} onChange={setCapability}>
          <NativeSelectOption value="all">All capabilities</NativeSelectOption>
          {INFERENCE_CAPABILITIES.map((service) => (
            <NativeSelectOption key={service} value={service}>
              {CAPABILITY_LABELS[service]}
            </NativeSelectOption>
          ))}
        </FilterSelect>
        <FilterSelect id="providers-status" label="Status" value={status} onChange={setStatus}>
          <NativeSelectOption value="all">Any status</NativeSelectOption>
          {STATUS_ORDER.map((key) => (
            <NativeSelectOption key={key} value={key}>
              {PROVIDER_STATUS[key].label}
            </NativeSelectOption>
          ))}
        </FilterSelect>
      </div>

      <div className="overflow-x-auto rounded-md border">
        <Table aria-label="Built-in providers">
          <TableHeader>
            <TableRow>
              <TableHead>Provider</TableHead>
              <TableHead>Capabilities</TableHead>
              <TableHead>Host</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="text-right">Attempts 24 h</TableHead>
              <TableHead>Last checked</TableHead>
              <TableHead>
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {visible.map((group) => (
              <TableRow key={group.id}>
                <TableCell>
                  <div className="flex flex-col">
                    <Link href={providerHref(group.id)} className="font-medium underline-offset-4 hover:underline">
                      {group.name}
                    </Link>
                    <span className="text-muted-foreground text-xs">{typeAndKind(group)}</span>
                  </div>
                </TableCell>
                <TableCell>
                  <CapabilityBadges capabilities={group.capabilities} />
                </TableCell>
                <TableCell>
                  {group.kind === 'cloud' ? (
                    <span className="text-muted-foreground text-sm">Vendor endpoint</span>
                  ) : (
                    <span className="font-mono text-xs">{hostOf(group.baseUrl) ?? '—'}</span>
                  )}
                </TableCell>
                <TableCell>
                  <div className="flex flex-col items-start gap-1">
                    <ProviderStatusBadge status={group.status} />
                    {group.capabilityDetail ? <span className="text-muted-foreground text-xs">{group.capabilityDetail}</span> : null}
                  </div>
                </TableCell>
                <TableCell className="text-right tabular-nums">{attemptsByProvider ? formatNumber(attemptsByProvider.get(group.id) ?? 0) : '—'}</TableCell>
                <TableCell className="text-muted-foreground text-xs">{group.healthCheckedAt ? formatRelativeTime(group.healthCheckedAt) : 'Never'}</TableCell>
                <TableCell>
                  <Button asChild variant="outline" size="sm">
                    <Link href={needsSetup(group) ? `${providerHref(group.id)}?tab=settings` : providerHref(group.id)} aria-label={`${needsSetup(group) ? 'Finish setup for' : 'Open'} ${group.name}`}>
                      {needsSetup(group) ? 'Finish setup' : 'Open'}
                    </Link>
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {visible.length === 0 ? <p className="text-muted-foreground p-6 text-center text-sm">No provider matches these filters</p> : null}
      </div>
      <p className="text-muted-foreground text-xs">
        {visible.length} of {groups.length}
      </p>
    </div>
  );
}

export function FilterSelect({
  id,
  label,
  value,
  onChange,
  children,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor={id} className="sr-only">
        {label}
      </Label>
      <NativeSelect id={id} value={value} onChange={(event) => onChange(event.target.value)}>
        {children}
      </NativeSelect>
    </div>
  );
}

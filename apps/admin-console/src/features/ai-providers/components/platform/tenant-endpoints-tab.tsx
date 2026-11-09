'use client';

import { IconBuildingHospital } from '@tabler/icons-react';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@arcaai/ui/components/shadcn/empty';
import { Input } from '@arcaai/ui/components/shadcn/input';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { NativeSelectOption } from '@arcaai/ui/components/shadcn/native-select';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { StatusBadge } from '@arcaai/ui/components/shared/status-badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@arcaai/ui/components/shadcn/table';
import { formatDurationMs, formatNumber, formatPercent } from '@/shared/format';
import type { ProviderActivity } from '../../api/provider-plane';
import type { ProviderService } from '../../api/types';
import { CAPABILITY_LABELS, INFERENCE_CAPABILITIES, providerHref, providerKindOf, providerTypeLabelOf } from '../../model/provider-catalogue';
import { DeleteEndpointDialog, SuspendEndpointDialog, type GovernedEndpoint } from '../shared/endpoint-governance-dialogs';
import { FilterSelect, ListError } from './built-in-providers-tab';

/** One tenant endpoint, folded from the activity rows of its capabilities. */
export interface TenantEndpointSummary extends GovernedEndpoint {
  key: string;
  slug: string;
  provider: string;
  capabilities: ProviderService[];
  attempts24h: number;
  errors24h: number;
  failedPct: number | null;
  p95LatencyMs: number | null;
}

/**
 * Fold the activity read into endpoints. The inventory comes from the 7-day window (an endpoint that
 * served nothing for a week is not listed — the gateway has no cross-tenant list of endpoints yet);
 * the figures come from the 24-hour window.
 */
export function foldTenantEndpoints(inventory: readonly ProviderActivity[], last24h: readonly ProviderActivity[] | undefined): TenantEndpointSummary[] {
  const byKey = new Map<string, TenantEndpointSummary>();
  const keyOf = (row: ProviderActivity) => `${row.tenantId}\u0000${row.slug ?? row.connectionId ?? row.provider}`;
  for (const row of inventory) {
    if (row.kind !== 'tenant' || !row.tenantId || !row.slug) continue;
    const key = keyOf(row);
    const existing = byKey.get(key);
    const service = (row.service ?? 'llm') as ProviderService;
    if (existing) {
      if (!existing.capabilities.includes(service)) {
        existing.capabilities.push(service);
        (existing.rows as { service: ProviderService; slug: string }[]).push({ service, slug: row.slug });
      }
      continue;
    }
    byKey.set(key, {
      key,
      tenantId: row.tenantId,
      tenantName: row.tenantName ?? row.tenantId,
      name: row.name ?? row.slug,
      slug: row.slug,
      provider: row.provider,
      capabilities: [service],
      rows: [{ service, slug: row.slug }],
      attempts24h: 0,
      errors24h: 0,
      failedPct: null,
      p95LatencyMs: null,
    });
  }
  for (const row of last24h ?? []) {
    const summary = byKey.get(keyOf(row));
    if (!summary) continue;
    summary.attempts24h += row.attempts;
    summary.errors24h += row.errors;
    if (row.p95LatencyMs !== null) summary.p95LatencyMs = Math.max(summary.p95LatencyMs ?? 0, row.p95LatencyMs);
  }
  for (const summary of byKey.values()) {
    summary.failedPct = summary.attempts24h > 0 ? Math.round((summary.errors24h / summary.attempts24h) * 1000) / 10 : null;
  }
  return [...byKey.values()].sort((a, b) => a.tenantName.localeCompare(b.tenantName) || a.name.localeCompare(b.name));
}

/** What the last 24 h say about an endpoint. The gateway has no cross-tenant endpoint state, so this is read from activity only. */
export function endpointServingStatus(endpoint: Pick<TenantEndpointSummary, 'attempts24h' | 'errors24h'>): { label: string; role: 'success' | 'destructive' | 'neutral' } {
  if (endpoint.attempts24h === 0) return { label: 'No requests in 24 h', role: 'neutral' };
  if (endpoint.errors24h >= endpoint.attempts24h) return { label: 'Failing', role: 'destructive' };
  return { label: 'Serving', role: 'success' };
}

/** Vendor ids the shared label table does not name; every other id falls back to `providerTypeLabelOf`. */
const EXTRA_VENDOR_LABELS: Readonly<Record<string, string>> = { 'azure-foundry': 'Azure AI Foundry' };

/** "<type> · Cloud" or "<type> · Self-hosted", from the same `providerKindOf` the other screens use (N-1). */
export function endpointTypeLabel(provider: string): string {
  const kind = providerKindOf({ provider }) === 'cloud' ? 'Cloud' : 'Self-hosted';
  return `${EXTRA_VENDOR_LABELS[provider] ?? providerTypeLabelOf({ provider, providerType: null })} · ${kind}`;
}

export interface TenantEndpointsTabProps {
  endpoints: TenantEndpointSummary[];
  isLoading: boolean;
  isError: boolean;
  onRetry: () => void;
}

/** The platform's Tenant endpoints tab (board `AIProviders-TenantEndpoints`, D-2). */
export function TenantEndpointsTab({ endpoints, isLoading, isError, onRetry }: TenantEndpointsTabProps) {
  const [search, setSearch] = useState('');
  const [tenant, setTenant] = useState('all');
  const [kind, setKind] = useState('all');
  const [capability, setCapability] = useState('all');
  const [suspending, setSuspending] = useState<TenantEndpointSummary | null>(null);
  const [deleting, setDeleting] = useState<TenantEndpointSummary | null>(null);

  const tenants = useMemo(() => [...new Map(endpoints.map((endpoint) => [endpoint.tenantId, endpoint.tenantName])).entries()], [endpoints]);

  const visible = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return endpoints.filter((endpoint) => {
      if (needle && !`${endpoint.tenantName} ${endpoint.name} ${endpoint.slug}`.toLowerCase().includes(needle)) return false;
      if (tenant !== 'all' && endpoint.tenantId !== tenant) return false;
      if (kind !== 'all' && providerKindOf(endpoint) !== kind) return false;
      if (capability !== 'all' && !endpoint.capabilities.includes(capability as ProviderService)) return false;
      return true;
    });
  }, [endpoints, search, tenant, kind, capability]);

  if (isError) return <ListError title="Tenant endpoints didn’t load" onRetry={onRetry} />;
  if (isLoading) {
    return (
      <div className="flex flex-col gap-2" aria-hidden>
        {Array.from({ length: 5 }, (_, index) => (
          <Skeleton key={index} data-testid="endpoint-row-skeleton" className="h-10 w-full" />
        ))}
      </div>
    );
  }

  if (endpoints.length === 0) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <IconBuildingHospital aria-hidden />
          </EmptyMedia>
          <EmptyTitle>No tenant endpoints in the last 7 days</EmptyTitle>
          <EmptyDescription>Tenant endpoints appear here once they serve requests. Tenants add them on their own Providers page.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end gap-2" role="group" aria-label="Filters">
        <div className="flex min-w-48 flex-1 flex-col gap-1">
          <Label htmlFor="endpoints-search" className="sr-only">
            Search tenant endpoints
          </Label>
          <Input id="endpoints-search" type="search" placeholder="Search by tenant, name or slug" value={search} onChange={(event) => setSearch(event.target.value)} />
        </div>
        <FilterSelect id="endpoints-tenant" label="Tenant" value={tenant} onChange={setTenant}>
          <NativeSelectOption value="all">All tenants</NativeSelectOption>
          {tenants.map(([id, name]) => (
            <NativeSelectOption key={id} value={id}>
              {name}
            </NativeSelectOption>
          ))}
        </FilterSelect>
        <FilterSelect id="endpoints-kind" label="Kind" value={kind} onChange={setKind}>
          <NativeSelectOption value="all">Self-hosted and cloud</NativeSelectOption>
          <NativeSelectOption value="self-hosted">Self-hosted</NativeSelectOption>
          <NativeSelectOption value="cloud">Cloud</NativeSelectOption>
        </FilterSelect>
        <FilterSelect id="endpoints-capability" label="Capability" value={capability} onChange={setCapability}>
          <NativeSelectOption value="all">All capabilities</NativeSelectOption>
          {INFERENCE_CAPABILITIES.filter((service) => service !== 'embeddings').map((service) => (
            <NativeSelectOption key={service} value={service}>
              {CAPABILITY_LABELS[service]}
            </NativeSelectOption>
          ))}
        </FilterSelect>
      </div>

      <div className="overflow-x-auto rounded-md border">
        <Table aria-label="Tenant endpoints">
          <TableHeader>
            <TableRow>
              <TableHead>Tenant</TableHead>
              <TableHead>Endpoint</TableHead>
              <TableHead>Type and capability</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="text-right">Attempts 24 h</TableHead>
              <TableHead className="text-right">Failed</TableHead>
              <TableHead className="text-right">p95</TableHead>
              <TableHead>
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {visible.map((endpoint) => (
              <TableRow key={endpoint.key}>
                <TableCell>{endpoint.tenantName}</TableCell>
                <TableCell>
                  <div className="flex flex-col">
                    <Link href={providerHref(endpoint.slug, endpoint.tenantId)} className="font-medium underline-offset-4 hover:underline">
                      {endpoint.name}
                    </Link>
                    <span className="text-muted-foreground font-mono text-xs">{endpoint.slug}</span>
                  </div>
                </TableCell>
                <TableCell>
                  <div className="flex flex-col text-sm">
                    <span>{endpointTypeLabel(endpoint.provider)}</span>
                    <span className="text-muted-foreground text-xs">{endpoint.capabilities.map((service) => CAPABILITY_LABELS[service as keyof typeof CAPABILITY_LABELS] ?? service).join(', ')}</span>
                  </div>
                </TableCell>
                <TableCell>
                  <StatusBadge label={endpointServingStatus(endpoint).label} colorRole={endpointServingStatus(endpoint).role} />
                </TableCell>
                <TableCell className="text-right tabular-nums">{formatNumber(endpoint.attempts24h)}</TableCell>
                <TableCell className="text-right tabular-nums">{formatPercent(endpoint.failedPct)}</TableCell>
                <TableCell className="text-right tabular-nums">{formatDurationMs(endpoint.p95LatencyMs)}</TableCell>
                <TableCell>
                  <div className="flex justify-end gap-1">
                    <Button asChild variant="outline" size="sm">
                      <Link href={providerHref(endpoint.slug, endpoint.tenantId)} aria-label={`Open ${endpoint.name}`}>
                        Open
                      </Link>
                    </Button>
                    <Button variant="outline" size="sm" aria-label={`Suspend ${endpoint.name}`} onClick={() => setSuspending(endpoint)}>
                      Suspend…
                    </Button>
                    <Button variant="ghost" size="sm" className="text-destructive" aria-label={`Delete ${endpoint.name}`} onClick={() => setDeleting(endpoint)}>
                      Delete…
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {visible.length === 0 ? <p className="text-muted-foreground p-6 text-center text-sm">No endpoint matches these filters</p> : null}
      </div>
      <p className="text-muted-foreground text-xs">
        {visible.length} of {endpoints.length} · Endpoints seen in the last 7 days; status and figures cover the last 24 hours. Self-hosted tenant endpoints receive raw patient data with no
        pseudonymization; cloud endpoints receive pseudonymized text.
      </p>

      {suspending ? <SuspendEndpointDialog endpoint={suspending} open onOpenChange={(open) => !open && setSuspending(null)} /> : null}
      {deleting ? <DeleteEndpointDialog endpoint={deleting} open onOpenChange={(open) => !open && setDeleting(null)} /> : null}
    </div>
  );
}

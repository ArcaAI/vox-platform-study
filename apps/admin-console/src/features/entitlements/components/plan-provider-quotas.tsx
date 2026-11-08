'use client';

import { useId } from 'react';
import Link from 'next/link';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Input } from '@arcaai/ui/components/shadcn/input';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@arcaai/ui/components/shadcn/select';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { SYSTEM_TENANT_ID } from '@/shared/catalog';
import { providerKindLabel, useProviderDirectory } from '@/shared/ai-platform/use-provider-directory';
import type { SttProviderQuotas } from '../api/types';

/** One provider's plan-default capacity, as the text the operator typed (blank = no opinion). */
export interface QuotaRow {
  provider: string;
  requestsPerMinute: string;
  maxConcurrentStreams: string;
}

export function rowsFromQuotas(quotas: SttProviderQuotas | null | undefined): QuotaRow[] {
  return Object.entries(quotas ?? {}).map(([provider, limits]) => ({
    provider,
    requestsPerMinute: limits.requestsPerMinute == null ? '' : String(limits.requestsPerMinute),
    maxConcurrentStreams: limits.maxConcurrentStreams == null ? '' : String(limits.maxConcurrentStreams),
  }));
}

/** `null` clears every plan default; a bad number is an error message instead. */
export function quotasFromRows(rows: QuotaRow[]): { quotas: SttProviderQuotas | null; error: string | null } {
  const quotas: SttProviderQuotas = {};
  for (const row of rows) {
    const limits: { requestsPerMinute?: number | null; maxConcurrentStreams?: number | null } = {};
    for (const [key, label] of [
      ['requestsPerMinute', 'Batch requests / min'],
      ['maxConcurrentStreams', 'Live streams'],
    ] as const) {
      const raw = row[key].trim();
      if (raw === '') continue;
      const parsed = Number(raw);
      if (!Number.isInteger(parsed) || parsed < 0) return { quotas: null, error: `${label} for ${row.provider} must be a whole number of 0 or more (or empty for no limit).` };
      limits[key] = parsed;
    }
    quotas[row.provider] = limits;
  }
  return { quotas: Object.keys(quotas).length === 0 ? null : quotas, error: null };
}

/**
 * The plan's platform-default cloud speech-to-text capacity, per registered provider. It replaces the JSON document keyed by a
 * free-typed provider id: the provider is chosen from the registered cloud providers, and a blank limit means no limit.
 */
export function PlanProviderQuotas({ rows, onChange }: { rows: QuotaRow[]; onChange: (rows: QuotaRow[]) => void }) {
  const uid = useId();
  const directory = useProviderDirectory(SYSTEM_TENANT_ID);
  const providers = directory.entries.filter((entry) => entry.service === 'stt' && entry.kind === 'built-in' && providerKindLabel(entry) === 'Cloud');
  const nameOf = (id: string) => providers.find((entry) => entry.provider === id)?.name ?? `${id} (not registered)`;
  const available = providers.filter((entry) => !rows.some((row) => row.provider === entry.provider));

  function setRow(provider: string, patch: Partial<QuotaRow>) {
    onChange(rows.map((row) => (row.provider === provider ? { ...row, ...patch } : row)));
  }

  if (directory.isPending) {
    return (
      <div role="status" aria-label="Loading providers" className="flex flex-col gap-2">
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-9 w-full" />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {rows.length === 0 ? (
        <div className="flex flex-col items-start gap-2 rounded-md border p-4 text-sm">
          <p>{providers.length === 0 ? 'No cloud speech-to-text provider is registered.' : 'No capacity limit is set for any provider.'}</p>
          {providers.length === 0 ? (
            <Button asChild variant="outline" size="sm">
              <Link href="/ai-providers">Open Providers</Link>
            </Button>
          ) : null}
        </div>
      ) : (
        <table aria-label="Cloud speech-to-text capacity, per provider" className="w-full text-sm">
          <thead>
            <tr className="text-muted-foreground text-left text-xs">
              <th className="pb-1 font-medium">Provider</th>
              <th className="pb-1 font-medium">Batch requests / min</th>
              <th className="pb-1 font-medium">Live streams</th>
              <th className="pb-1">
                <span className="sr-only">Remove</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.provider}>
                <td className="py-1 pr-2">{nameOf(row.provider)}</td>
                <td className="py-1 pr-2">
                  <Label htmlFor={`${uid}-${row.provider}-rpm`} className="sr-only">
                    {`Batch requests / min for ${nameOf(row.provider)}`}
                  </Label>
                  <Input
                    id={`${uid}-${row.provider}-rpm`}
                    type="number"
                    min={0}
                    placeholder="No limit"
                    value={row.requestsPerMinute}
                    onChange={(event) => setRow(row.provider, { requestsPerMinute: event.target.value })}
                  />
                </td>
                <td className="py-1 pr-2">
                  <Label htmlFor={`${uid}-${row.provider}-streams`} className="sr-only">
                    {`Live streams for ${nameOf(row.provider)}`}
                  </Label>
                  <Input
                    id={`${uid}-${row.provider}-streams`}
                    type="number"
                    min={0}
                    placeholder="No limit"
                    value={row.maxConcurrentStreams}
                    onChange={(event) => setRow(row.provider, { maxConcurrentStreams: event.target.value })}
                  />
                </td>
                <td className="py-1">
                  <Button type="button" variant="ghost" size="sm" onClick={() => onChange(rows.filter((candidate) => candidate.provider !== row.provider))}>
                    Remove
                    <span className="sr-only">{` ${nameOf(row.provider)}`}</span>
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {available.length > 0 ? (
        <div className="flex flex-col gap-1">
          <Label htmlFor={`${uid}-add`}>Add a provider</Label>
          <Select value="" onValueChange={(provider) => onChange([...rows, { provider, requestsPerMinute: '', maxConcurrentStreams: '' }])}>
            <SelectTrigger id={`${uid}-add`} className="w-72 max-w-full">
              <SelectValue placeholder="Choose a registered provider" />
            </SelectTrigger>
            <SelectContent>
              {available.map((entry) => (
                <SelectItem key={entry.id} value={entry.provider}>
                  {entry.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : null}
      <p className="text-muted-foreground text-xs">
        Pick a registered provider and set its limits. A blank limit means no limit at the plan tier. Batch requests per minute bound batch transcription; live streams bound
        live sessions.
      </p>
    </div>
  );
}

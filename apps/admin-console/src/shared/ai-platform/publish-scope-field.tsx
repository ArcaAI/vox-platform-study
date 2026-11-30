'use client';

import { useId, useMemo, useState, type ReactNode } from 'react';
import { Checkbox } from '@arcaai/ui/components/shadcn/checkbox';
import { Input } from '@arcaai/ui/components/shadcn/input';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { RadioGroup, RadioGroupItem } from '@arcaai/ui/components/shadcn/radio-group';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { SYSTEM_TENANT_ID, useTenantCatalog, useTenantNames } from '@/shared/catalog';
import { pluralize } from './format';
import { EVERY_TENANT, publishChoiceError, type PublishChoice, type PublishImpact, type PublishImpactItem } from './publish-scope';

/** Above this many tenants the list gets a search box. */
const SEARCH_FROM = 8;
/** Items listed per impact list before "and N more". */
const LIST_LIMIT = 20;

/**
 * TASK-1188 C-3 — "Published to": every tenant, or only the ticked ones. The SYSTEM tenant is the platform
 * itself and is never offered (the API refuses it, `TENANT_NOT_PUBLISHABLE`). A ticked id the tenant list does
 * not carry (a list cut at its page size) stays on the list by id, so saving never drops it silently.
 */
export function TenantPublishField({ value, onChange, disabled }: { value: PublishChoice; onChange: (next: PublishChoice) => void; disabled?: boolean }) {
  const uid = useId();
  const catalog = useTenantCatalog();
  const [search, setSearch] = useState('');
  const error = publishChoiceError(value);

  const options = useMemo(() => {
    const listed = (catalog.data ?? []).filter((tenant) => tenant.id !== SYSTEM_TENANT_ID).map((tenant) => ({ id: tenant.id, name: tenant.name || tenant.key || tenant.id }));
    const known = new Set(listed.map((tenant) => tenant.id));
    const unlisted = value.tenantIds.filter((id) => !known.has(id)).map((id) => ({ id, name: id }));
    return [...listed, ...unlisted].sort((a, b) => a.name.localeCompare(b.name));
  }, [catalog.data, value.tenantIds]);
  const needle = search.trim().toLowerCase();
  const shown = needle ? options.filter((tenant) => tenant.name.toLowerCase().includes(needle)) : options;

  function toggle(id: string, checked: boolean) {
    const tenantIds = checked ? [...new Set([...value.tenantIds, id])] : value.tenantIds.filter((candidate) => candidate !== id);
    onChange({ mode: 'chosen', tenantIds });
  }

  return (
    <fieldset className="flex flex-col gap-2" disabled={disabled} data-slot="tenant-publish-field">
      <legend className="text-sm font-medium">Published to</legend>
      <RadioGroup
        value={value.mode}
        onValueChange={(next) => onChange(next === 'all' ? EVERY_TENANT : { mode: 'chosen', tenantIds: value.tenantIds })}
        aria-label="Published to"
        className="gap-2"
      >
        <div className="flex items-center gap-2">
          <RadioGroupItem value="all" id={`${uid}-all`} />
          <Label htmlFor={`${uid}-all`}>Publish to every tenant</Label>
        </div>
        <div className="flex items-center gap-2">
          <RadioGroupItem value="chosen" id={`${uid}-chosen`} />
          <Label htmlFor={`${uid}-chosen`}>Only chosen tenants</Label>
          {value.mode === 'chosen' && value.tenantIds.length > 0 ? <span className="text-muted-foreground text-xs">{value.tenantIds.length} chosen</span> : null}
        </div>
      </RadioGroup>
      {value.mode === 'chosen' ? (
        catalog.isPending ? (
          <div role="status" aria-label="Loading tenants" className="flex flex-col gap-2 pl-6">
            <Skeleton className="h-5 w-1/2" />
            <Skeleton className="h-5 w-2/3" />
          </div>
        ) : catalog.isError ? (
          <p role="alert" className="text-destructive pl-6 text-sm">
            The tenant list could not be loaded: {catalog.error.message}
          </p>
        ) : (
          <div className="flex flex-col gap-2 pl-6">
            {options.length > SEARCH_FROM ? (
              <div className="flex flex-col gap-1">
                <Label htmlFor={`${uid}-search`} className="sr-only">
                  Search tenants
                </Label>
                <Input id={`${uid}-search`} type="search" placeholder="Search tenants" value={search} onChange={(event) => setSearch(event.target.value)} />
              </div>
            ) : null}
            <div role="group" aria-label="Tenants" className="flex max-h-48 flex-col gap-2 overflow-y-auto rounded-md border p-2">
              {shown.length === 0 ? (
                <p className="text-muted-foreground text-sm">{options.length === 0 ? 'No tenants to publish to.' : 'No tenant matches your search.'}</p>
              ) : (
                shown.map((tenant) => (
                  <div key={tenant.id} className="flex items-center gap-2">
                    <Checkbox id={`${uid}-${tenant.id}`} checked={value.tenantIds.includes(tenant.id)} onCheckedChange={(checked) => toggle(tenant.id, checked === true)} />
                    <Label htmlFor={`${uid}-${tenant.id}`} className="font-normal">
                      {tenant.name}
                    </Label>
                  </div>
                ))
              )}
            </div>
          </div>
        )
      ) : null}
      {error ? (
        <p role="alert" className="text-destructive text-xs">
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}

function ImpactList({ label, items, names }: { label: string; items: PublishImpactItem[]; names: Map<string, string> }) {
  if (items.length === 0) return null;
  const extra = items.length - LIST_LIMIT;
  return (
    <div className="flex flex-col gap-1">
      <p className="text-xs font-medium">{label}</p>
      <ul aria-label={label} className="flex list-disc flex-col gap-0.5 pl-5 text-xs">
        {items.slice(0, LIST_LIMIT).map((item) => (
          <li key={`${item.tenantId}:${item.id}`}>
            {item.name} <span className="text-muted-foreground">· {names.get(item.tenantId) ?? item.tenantId}</span>
          </li>
        ))}
        {extra > 0 ? <li className="text-muted-foreground list-none">and {extra} more</li> : null}
      </ul>
    </div>
  );
}

/**
 * J5 — what a narrowing does, from the API's dry run: the tenants that lose the row, and their agents and
 * workflows bound to it. `headline` replaces the first line (the plan wording); `consequence` names what those
 * tenant admins see afterwards.
 */
export function PublishImpactDetails({
  impact,
  subject,
  headline,
  consequence,
  planLabel = (plan) => plan,
  planOrder = [],
}: {
  impact: PublishImpact;
  /** "this model" or "these models". */
  subject: string;
  headline?: ReactNode;
  consequence: string;
  planLabel?: (plan: string) => string;
  /** Plans in display order; the tenants table is grouped by it, unknown plans last. */
  planOrder?: readonly string[];
}) {
  const names = useTenantNames();
  const workflows = impact.workflows ?? [];
  const workflowCount = impact.workflowCount ?? workflows.length;
  if (impact.tenantCount === 0) return <p>No tenant loses access.</p>;
  const rank = (plan: string) => (planOrder.includes(plan) ? planOrder.indexOf(plan) : planOrder.length);
  const tenants = [...impact.tenants].sort((a, b) => rank(a.plan) - rank(b.plan));
  return (
    <>
      <p className="font-medium">
        {headline ?? (
          <>
            {pluralize(impact.tenantCount, 'tenant')} {impact.tenantCount === 1 ? 'loses' : 'lose'} {subject}
          </>
        )}
      </p>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li>
          {pluralize(impact.agentCount, 'agent')} in those tenants use {subject}, as the selected model or a fallback.
        </li>
        <li>
          {pluralize(workflowCount, 'workflow')} in those tenants {workflowCount === 1 ? 'is' : 'are'} bound to {subject}.
        </li>
        <li>Their requests move to the next candidate in the inference order.</li>
        <li>{consequence}</li>
      </ul>
      {tenants.length > 0 ? (
        <table aria-label="Tenants that lose access" className="text-xs">
          <thead>
            <tr className="text-left">
              <th className="pr-4 font-medium">Plan</th>
              <th className="font-medium">Tenant</th>
            </tr>
          </thead>
          <tbody>
            {tenants.map((tenant) => (
              <tr key={tenant.id}>
                <td className="pr-4">{planLabel(tenant.plan)}</td>
                <td>{tenant.name ?? tenant.id}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      <ImpactList label={`Agents bound to ${subject}`} items={impact.agents} names={names} />
      <ImpactList label={`Workflows bound to ${subject}`} items={workflows} names={names} />
    </>
  );
}

'use client';

import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { getJson } from '@/shared/api';
import type { TenantPlan } from '@/features/tenants/api/types';

/** The fields of a built-in model row this list reads (`GET admin/ai-models`). */
interface BuiltInModelRow {
  id: string;
  name: string;
  slug: string;
  taskType: string;
  provider?: string | null;
  servedBy?: string;
  resourceStatus: string;
  availability?: string;
  /** D-3 — the plans the model is limited to; empty = every plan. Absent when the gateway does not report it. */
  limitedToPlans?: string[];
}

const PLAN_NAME: Record<string, string> = { STARTER: 'Starter', PRO: 'Clinical Pro', ENTERPRISE: 'Enterprise' };
const planName = (plan: string) => PLAN_NAME[plan] ?? plan;

/**
 * Read-only: which built-in models are limited to THIS plan (D-3). Plans are changed per model in Model registry, so this
 * list links there and has no controls of its own. When the gateway does not report `limitedToPlans` on the registry list
 * the section says so instead of claiming no model is limited.
 */
export function PlanBuiltInModels({ plan }: { plan: TenantPlan }) {
  const models = useQuery({ queryKey: ['entitlements', 'plan-built-in-models'], queryFn: () => getJson<BuiltInModelRow[]>('admin/ai-models'), retry: false });
  const rows = Array.isArray(models.data) ? models.data : [];
  const reported = rows.some((row) => Array.isArray(row.limitedToPlans));
  const limited = rows.filter((row) => row.limitedToPlans && row.limitedToPlans.length > 0 && row.limitedToPlans.includes(plan));
  const open = rows.length - limited.length;

  return (
    <section aria-labelledby="plan-built-in-models" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 id="plan-built-in-models" className="text-sm font-medium">
          Built-in models limited to this plan
        </h3>
      </div>
      {models.isPending ? (
        <div role="status" aria-label="Loading built-in models" className="flex flex-col gap-2">
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-8 w-full" />
        </div>
      ) : models.isError ? (
        <p role="alert" className="text-destructive text-sm">
          Could not read the built-in models.
        </p>
      ) : !reported ? (
        <p className="text-muted-foreground text-sm">The registry does not report which plans each model is limited to yet. Open Model registry to see each model&apos;s availability.</p>
      ) : limited.length === 0 ? (
        <p className="text-muted-foreground text-sm">No built-in model is limited to this plan. Every built-in model is open to it.</p>
      ) : (
        <table aria-label="Built-in models limited to this plan" className="w-full text-sm">
          <thead>
            <tr className="text-muted-foreground text-left text-xs">
              <th className="pb-1 font-medium">Model</th>
              <th className="pb-1 font-medium">Provider</th>
              <th className="pb-1 font-medium">Also on</th>
              <th className="pb-1 font-medium">Status</th>
            </tr>
          </thead>
          <tbody>
            {limited.map((row) => {
              const others = (row.limitedToPlans ?? []).filter((candidate) => candidate !== plan).map(planName);
              return (
                <tr key={row.id}>
                  <td className="py-1 pr-2">
                    <Link className="font-mono underline" href="/ai-models">
                      {row.slug}
                    </Link>
                  </td>
                  <td className="py-1 pr-2">{row.provider ?? row.servedBy ?? '—'}</td>
                  <td className="py-1 pr-2">{others.length === 0 ? 'Only this plan' : others.join(', ')}</td>
                  <td className="py-1">
                    <Badge variant={row.resourceStatus === 'ENABLED' ? 'secondary' : 'outline'}>{row.resourceStatus === 'ENABLED' ? 'Available' : 'Off'}</Badge>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {reported ? <p className="text-muted-foreground text-xs">{open} more built-in {open === 1 ? 'model is' : 'models are'} open to every plan. Change which plans get a model in Model registry.</p> : null}
      <div>
        <Button asChild variant="outline" size="sm">
          <Link href="/ai-models">Open Model registry</Link>
        </Button>
      </div>
    </section>
  );
}

'use client';

import Link from 'next/link';
import { IconArrowRight } from '@tabler/icons-react';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Card } from '@arcaai/ui/components/shadcn/card';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { ErrorState } from '@/shared/state/error-state';
import { useConsultationWorkflowAssignments, useHouseStyleSummaries } from '../api/hooks';
import type { DepartmentWorkflowAssignment } from '../api/types';

/** The two screens that own these writes. Plain hrefs: features never import each other (rule 13). */
const WORKFLOW_ASSIGNMENTS_HREF = '/workflow-studio/assignments';
const HOUSE_STYLES_HREF = '/dna-writing-styles?tab=house-styles';

function byDefaultFirst(rows: DepartmentWorkflowAssignment[]): DepartmentWorkflowAssignment[] {
  return [...rows].sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.workflowDefinitionSlug.localeCompare(b.workflowDefinitionSlug));
}

function OwnerLink({ href, children }: { href: string; children: string }) {
  return (
    <Link href={href} className="text-foreground inline-flex items-center gap-0.5 text-xs hover:underline">
      {children}
      <IconArrowRight aria-hidden className="size-3" />
    </Link>
  );
}

function SummarySkeleton() {
  return (
    <div className="flex flex-col gap-3" aria-hidden>
      <Skeleton className="h-4 w-32" />
      <Skeleton className="h-8 w-full" />
      <Skeleton className="h-8 w-full" />
      <Skeleton className="h-4 w-32" />
      <Skeleton className="h-8 w-full" />
    </div>
  );
}

/**
 * TASK-1102 — a READ-ONLY summary of the selected department's workflow set (default first) and
 * house style, each with a plain-href deep link to the screen that owns the write. Departments
 * never edit either one (one authoritative editor per resource, rule 13).
 */
export function DepartmentPersonalizationSummary({ departmentId }: { departmentId: string }) {
  const workflows = useConsultationWorkflowAssignments();
  const houseStyles = useHouseStyleSummaries();

  if (workflows.isPending || houseStyles.isPending) {
    return (
      <Card className="gap-3 p-4">
        <SummarySkeleton />
      </Card>
    );
  }
  const loadError = workflows.error ?? houseStyles.error;
  if (loadError) {
    return (
      <Card className="gap-3 p-4">
        <ErrorState
          title="Couldn’t load the workflow set and house style"
          error={loadError}
          onRetry={() => {
            void workflows.refetch();
            void houseStyles.refetch();
          }}
        />
      </Card>
    );
  }

  const departmentRows = (workflows.data ?? []).filter((row) => row.scope === 'DEPARTMENT' && row.scopeId === departmentId);
  const tenantRows = (workflows.data ?? []).filter((row) => row.scope === 'TENANT');
  const inherited = departmentRows.length === 0;
  const set = byDefaultFirst(inherited ? tenantRows : departmentRows);

  const activeStyles = (houseStyles.data ?? []).filter((style) => style.isActive);
  const departmentStyle = activeStyles.find((style) => style.scope === 'DEPARTMENT' && style.departmentId === departmentId);
  const hospitalStyle = activeStyles.find((style) => style.scope === 'TENANT');

  return (
    <Card className="gap-4 p-4">
      <section aria-labelledby={`dept-${departmentId}-workflows`} className="flex flex-col gap-2">
        <div className="flex items-start justify-between gap-2">
          <h2 id={`dept-${departmentId}-workflows`} className="text-sm font-medium">
            Workflow set ({set.length})
          </h2>
          <OwnerLink href={WORKFLOW_ASSIGNMENTS_HREF}>Manage workflow assignments</OwnerLink>
        </div>
        {inherited ? (
          <p className="text-muted-foreground text-xs">
            {set.length > 0
              ? 'No set of its own — this department inherits the hospital workflow set.'
              : 'No workflow assigned — the platform default applies.'}
          </p>
        ) : null}
        {set.length > 0 ? (
          <ul className="flex flex-col divide-y rounded-md border">
            {set.map((row) => (
              <li key={row.id} className="flex flex-wrap items-center gap-2 px-3 py-1.5">
                <span className="min-w-0 flex-1 truncate font-mono text-xs">{row.workflowDefinitionSlug}</span>
                {row.selectorTags.length > 0 ? <span className="text-muted-foreground text-xs">{row.selectorTags.join(', ')}</span> : null}
                {row.isDefault ? <Badge variant="default">Default</Badge> : null}
              </li>
            ))}
          </ul>
        ) : null}
      </section>

      <section aria-labelledby={`dept-${departmentId}-style`} className="flex flex-col gap-2">
        <div className="flex items-start justify-between gap-2">
          <h2 id={`dept-${departmentId}-style`} className="text-sm font-medium">
            House style
          </h2>
          <OwnerLink href={HOUSE_STYLES_HREF}>Manage house styles</OwnerLink>
        </div>
        {departmentStyle ? (
          <p className="flex items-center gap-2 text-sm">
            <span className="min-w-0 flex-1 truncate">{departmentStyle.name}</span>
            <Badge variant="default">Active</Badge>
          </p>
        ) : (
          <p className="text-muted-foreground text-xs">
            No department house style.{' '}
            {hospitalStyle ? (
              <>
                The hospital style applies: <span className="text-foreground font-medium">{hospitalStyle.name}</span>.
              </>
            ) : (
              'No hospital style either, so no house style is applied.'
            )}
          </p>
        )}
      </section>
    </Card>
  );
}

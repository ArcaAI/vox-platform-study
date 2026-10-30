'use client';

/**
 * TASK-1102 (AC-1, AC-13) — the Assignments tab: WHICH document template a tenant, department or doctor
 * prefers, per visit type. Rows are the Tenant, each Department and the doctors that hold bindings; columns are
 * New visit / Revisit / Any visit type; a cell is the bound template or an empty "Add".
 *
 * Reads `GET admin/document-template-assignments`, `admin/departments`, `admin/users` and the catalog; writes
 * go through {@link AssignmentDrawer}. The matrix is a plain table (small, interactive cells) like the workflow
 * assignment matrix.
 */

import { useState } from 'react';
import { IconPlus, IconUserPlus } from '@tabler/icons-react';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { EmptyState } from '@/shared/state/empty-state';
import { ErrorState } from '@/shared/state/error-state';
import { IconListDetails } from '@tabler/icons-react';
import { useAssignmentDepartments, useAssignmentUsers, useDocumentTemplateAssignments, useDocumentTemplates } from '../../api/hooks';
import { buildMatrixRows, cellAssignment, VISIT_COLUMNS, type MatrixRow } from '../../lib/assignment-matrix';
import { AssignmentDrawer, type AssignmentDrawerTarget } from './assignment-drawer';
import { ResolvePreviewPanel } from './resolve-preview-panel';

function AssignmentsSkeleton() {
  return (
    <div className="flex flex-col gap-3" aria-hidden>
      <Skeleton className="h-10 w-full" />
      {Array.from({ length: 4 }, (_, index) => (
        <Skeleton key={index} className="h-14 w-full" />
      ))}
    </div>
  );
}

export function AssignmentsTab() {
  const assignmentsQuery = useDocumentTemplateAssignments();
  const departmentsQuery = useAssignmentDepartments();
  const usersQuery = useAssignmentUsers();
  const templatesQuery = useDocumentTemplates();
  const [target, setTarget] = useState<AssignmentDrawerTarget | null>(null);

  if (assignmentsQuery.isPending || departmentsQuery.isPending || templatesQuery.isPending) return <AssignmentsSkeleton />;
  const failed = assignmentsQuery.error ?? departmentsQuery.error ?? templatesQuery.error;
  if (failed) {
    return (
      <ErrorState
        error={failed}
        onRetry={() => {
          void assignmentsQuery.refetch();
          void departmentsQuery.refetch();
          void templatesQuery.refetch();
        }}
      />
    );
  }

  // The pending and error guards above leave each query with data; the fallbacks only satisfy the types.
  const assignments = assignmentsQuery.data ?? [];
  const departments = departmentsQuery.data ?? [];
  const templates = templatesQuery.data ?? [];
  // Doctor names are a label, not data the matrix needs: a failed users read falls back to the raw id.
  const users = usersQuery.data ?? [];
  const rows = buildMatrixRows(assignments, departments, users);

  function openCell(row: MatrixRow, visitTypeKey: string) {
    setTarget({ row, visitTypeKey, existing: cellAssignment(assignments, row, visitTypeKey) });
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex flex-col gap-1">
          <h2 className="text-base font-medium">Template bindings ({assignments.length})</h2>
          <p className="text-muted-foreground text-sm">
            Bind a published template to the whole hospital, a department or a doctor, for new visits, revisits or any visit type. A doctor’s binding
            wins over the department’s, and the department’s over the tenant’s; an exact visit type wins over “any”.
          </p>
        </div>
        <Button onClick={() => setTarget({ row: null, visitTypeKey: '', existing: null })}>
          <IconUserPlus aria-hidden />
          Add doctor binding
        </Button>
      </div>

      {assignments.length === 0 ? (
        <EmptyState
          icon={IconListDetails}
          title="No bindings yet"
          description="Every consultation currently falls through to the governing workflow’s own template, then the tenant default, then the built-in SOAP note. Pick a cell below to bind a template."
        />
      ) : null}

      <div className="overflow-x-auto rounded-md border">
        <table aria-label="Template bindings" className="w-full border-collapse text-sm">
          <thead>
            <tr className="border-b">
              <th scope="col" className="bg-background sticky left-0 z-10 min-w-48 px-3 py-2 text-left font-medium">
                Who
              </th>
              {VISIT_COLUMNS.map((column) => (
                <th key={column.key || 'any'} scope="col" className="min-w-44 px-3 py-2 text-left font-medium">
                  {column.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const rowName = row.scope === 'DOCTOR' && row.sublabel ? `${row.label} (${row.sublabel})` : row.label;
              return (
                <tr key={row.id} className="border-b last:border-b-0">
                  <th scope="row" className="bg-background sticky left-0 z-10 px-3 py-2 text-left font-normal">
                    <span className="flex flex-col">
                      <span className="truncate">{row.label}</span>
                      {row.sublabel ? <span className="text-muted-foreground text-xs">{row.sublabel}</span> : null}
                    </span>
                  </th>
                  {VISIT_COLUMNS.map((column) => {
                    const bound = cellAssignment(assignments, row, column.key);
                    const template = bound ? templates.find((candidate) => candidate.slug === bound.documentTemplateSlug) : undefined;
                    const boundName = template?.name ?? bound?.documentTemplateSlug;
                    return (
                      <td key={column.key || 'any'} className="p-1">
                        <button
                          type="button"
                          onClick={() => openCell(row, column.key)}
                          aria-label={`${rowName}, ${column.label}: ${bound ? `${boundName} (${bound.documentTemplateSlug})` : 'no binding'}`}
                          className="hover:bg-muted focus-visible:ring-ring flex min-h-11 w-full cursor-pointer flex-col items-start justify-center gap-0.5 rounded-md px-2 py-1.5 text-left focus-visible:ring-2 focus-visible:outline-none"
                        >
                          {bound ? (
                            <>
                              <span className="w-full truncate font-medium">{boundName}</span>
                              <span className="text-muted-foreground w-full truncate font-mono text-xs">{bound.documentTemplateSlug}</span>
                            </>
                          ) : (
                            <span className="text-muted-foreground flex items-center gap-1">
                              <span aria-hidden>&mdash;</span>
                              <IconPlus aria-hidden className="size-3" />
                              <span className="text-xs">Add</span>
                            </span>
                          )}
                        </button>
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <ResolvePreviewPanel departments={departments} users={users} assignments={assignments} />

      {target ? (
        <AssignmentDrawer
          key={`${target.row?.id ?? 'new-doctor'}:${target.visitTypeKey}:${target.existing?.id ?? 'new'}`}
          target={target}
          open
          onOpenChange={(open) => {
            if (!open) setTarget(null);
          }}
          templates={templates}
          departments={departments}
          users={users}
          onReloadLatest={() => void assignmentsQuery.refetch()}
        />
      ) : null}
    </div>
  );
}

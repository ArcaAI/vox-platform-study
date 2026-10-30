'use client';

import { useId, useState } from 'react';
import { IconFileText, IconLock } from '@tabler/icons-react';
import { toast } from 'sonner';
import { Alert, AlertDescription, AlertTitle } from '@arcaai/ui/components/shadcn/alert';
import { Card } from '@arcaai/ui/components/shadcn/card';
import { NativeSelect, NativeSelectOption } from '@arcaai/ui/components/shadcn/native-select';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { GatewayError } from '@/shared/api';
import { EmptyState } from '@/shared/state/empty-state';
import { ErrorState } from '@/shared/state/error-state';
import { gatewayErrorCode } from '../api/error-code';
import { useClearMyNoteTemplateBinding, useMyDepartments, useMyNoteTemplateBindings, useSetMyNoteTemplateBinding, useTenantDocumentTemplates } from '../api/hooks';
import type { MyNoteTemplateBinding, NoteTemplateVisitType } from '../api/types';

const COLUMNS: ReadonlyArray<{ visitTypeKey: NoteTemplateVisitType; label: string }> = [
  { visitTypeKey: 'new-visit', label: 'New visit' },
  { visitTypeKey: 'revisit', label: 'Revisit' },
  { visitTypeKey: '', label: 'Any visit type' },
];

function cellKey(departmentId: string | null, visitTypeKey: string): string {
  return `${departmentId ?? 'general'}::${visitTypeKey}`;
}

/** Wording for the refusals the binding routes answer; anything else shows the gateway message. */
function writeErrorMessage(error: unknown): string {
  switch (gatewayErrorCode(error)) {
    case 'DOCUMENT_TEMPLATE_NOT_SERVABLE':
      return 'That template is not published with a pinned version, so it cannot be bound.';
    case 'DEPARTMENT_NOT_ASSIGNED':
      return 'You are not a member of that department.';
    default:
      break;
  }
  if (error instanceof GatewayError && (error.isVersionConflict || error.isMissingPrecondition)) {
    return 'This binding changed elsewhere. It has been reloaded; try again.';
  }
  return error instanceof GatewayError ? error.message : 'Could not save the binding.';
}

function SectionSkeleton() {
  return (
    <Card className="gap-3 p-4" data-testid="my-note-templates-skeleton" aria-hidden>
      {Array.from({ length: 3 }, (_, index) => (
        <div key={index} className="grid grid-cols-4 gap-3">
          <Skeleton className="h-4 w-28" />
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-9 w-full" />
        </div>
      ))}
    </Card>
  );
}

/**
 * TASK-1102 (AC-13, OD-4 a) — "My note templates": the clinician's own DOCTOR-tier bindings, one cell
 * per (department or "All my departments") x (new visit, revisit, any). A cell set to a template is a
 * PUT (If-Match "0" creates, the row version replaces); set back to "Not set" it is a DELETE and the
 * note falls through to the department, tenant and built-in tiers.
 *
 * A user without a clinical role is refused with 403 `CLINICIAN_ROLE_REQUIRED`; the matrix then goes
 * read-only with the reason instead of leaving editable-looking controls that cannot save.
 */
export function MyNoteTemplatesSection() {
  const uid = useId();
  const bindingsQuery = useMyNoteTemplateBindings();
  const templatesQuery = useTenantDocumentTemplates();
  const departmentsQuery = useMyDepartments();
  const setBinding = useSetMyNoteTemplateBinding();
  const clearBinding = useClearMyNoteTemplateBinding();
  const [readOnlyReason, setReadOnlyReason] = useState<string | null>(null);
  const [busyCell, setBusyCell] = useState<string | null>(null);

  const bindings = bindingsQuery.data ?? [];
  const byCell = new Map<string, MyNoteTemplateBinding>(bindings.map((binding) => [cellKey(binding.departmentId, binding.visitTypeKey), binding]));
  // The built-in default is not a servable catalog template, so it is not offered for binding.
  const templates = (templatesQuery.data?.data ?? []).filter((template) => template.tier !== 'default');
  const departments = departmentsQuery.data ?? [];
  const rows: Array<{ departmentId: string | null; label: string }> = [
    { departmentId: null, label: 'All my departments' },
    ...departments.map((department) => ({ departmentId: department.departmentId, label: department.departmentName ?? department.departmentCode ?? department.departmentId })),
  ];

  function handleError(error: unknown) {
    if (gatewayErrorCode(error) === 'CLINICIAN_ROLE_REQUIRED') {
      setReadOnlyReason('Only users with a clinical role (doctor, specialist or consultant) can keep their own note templates.');
      return;
    }
    toast.error(writeErrorMessage(error));
  }

  function change(departmentId: string | null, visitTypeKey: NoteTemplateVisitType, slug: string) {
    const existing = byCell.get(cellKey(departmentId, visitTypeKey));
    const key = cellKey(departmentId, visitTypeKey);
    if (slug === (existing?.documentTemplateSlug ?? '')) return;
    setBusyCell(key);
    const done = () => setBusyCell(null);
    if (slug === '') {
      if (!existing) return done();
      clearBinding.mutate(
        { visitTypeKey, departmentId, version: existing.version },
        { onSuccess: () => toast.success('Template binding cleared'), onError: handleError, onSettled: done },
      );
      return;
    }
    setBinding.mutate(
      { visitTypeKey, departmentId, documentTemplateSlug: slug, version: existing?.version ?? null },
      { onSuccess: () => toast.success('Note template saved'), onError: handleError, onSettled: done },
    );
  }

  const loading = bindingsQuery.isPending || templatesQuery.isPending || departmentsQuery.isPending;
  const failed = bindingsQuery.error ?? templatesQuery.error ?? departmentsQuery.error;

  return (
    <section aria-labelledby={`${uid}-note-templates`} className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h2 id={`${uid}-note-templates`} className="text-base font-medium">
          My note templates
        </h2>
        <p className="text-muted-foreground text-sm">
          Pick the note template you want per visit type. A department row beats &ldquo;All my departments&rdquo;, and a specific visit type beats &ldquo;Any
          visit type&rdquo;. Where nothing is set, your department and hospital templates apply.
        </p>
      </div>
      {readOnlyReason ? (
        <Alert role="alert">
          <IconLock aria-hidden />
          <AlertTitle>Read-only</AlertTitle>
          <AlertDescription>{readOnlyReason}</AlertDescription>
        </Alert>
      ) : null}
      {loading ? (
        <SectionSkeleton />
      ) : failed ? (
        <ErrorState
          error={failed}
          onRetry={() => {
            void bindingsQuery.refetch();
            void templatesQuery.refetch();
            void departmentsQuery.refetch();
          }}
        />
      ) : templates.length === 0 ? (
        <EmptyState icon={IconFileText} title="No templates to choose from" description="Your hospital has published no note template yet. Ask an administrator to publish one." />
      ) : (
        <Card className="overflow-x-auto p-0">
          <table aria-label="My note templates" className="w-full min-w-[40rem] text-sm">
            <thead>
              <tr className="border-b text-left">
                <th scope="col" className="text-muted-foreground p-3 text-xs font-medium">
                  Department
                </th>
                {COLUMNS.map((column) => (
                  <th key={column.label} scope="col" className="text-muted-foreground p-3 text-xs font-medium">
                    {column.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y">
              {rows.map((row) => (
                <tr key={row.departmentId ?? 'general'}>
                  <th scope="row" className="p-3 text-left font-medium">
                    {row.label}
                  </th>
                  {COLUMNS.map((column) => {
                    const binding = byCell.get(cellKey(row.departmentId, column.visitTypeKey));
                    const key = cellKey(row.departmentId, column.visitTypeKey);
                    const bound = binding?.documentTemplateSlug ?? '';
                    const known = templates.some((template) => template.slug === bound);
                    return (
                      <td key={column.label} className="p-2">
                        <NativeSelect
                          aria-label={`${row.label}, ${column.label}`}
                          value={bound}
                          disabled={!!readOnlyReason || busyCell === key}
                          onChange={(event) => change(row.departmentId, column.visitTypeKey, event.target.value)}
                        >
                          <NativeSelectOption value="">Not set</NativeSelectOption>
                          {bound && !known ? <NativeSelectOption value={bound}>{bound}</NativeSelectOption> : null}
                          {templates.map((template) => (
                            <NativeSelectOption key={template.slug} value={template.slug}>
                              {template.name ?? template.slug}
                            </NativeSelectOption>
                          ))}
                        </NativeSelect>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </section>
  );
}

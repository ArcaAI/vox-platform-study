'use client';

/**
 * TASK-1102 (AC-2) — "Resolve preview": a dry run of the tier chain for a doctor, a department and a visit type
 * (`GET admin/document-template-assignments/resolve`). Nothing is written. A dry run has no consultation, so the
 * explicit choice and the workflow-named steps cannot be evaluated; the ordered list says so rather than
 * implying they were skipped for lack of a match.
 */

import { useId, useState } from 'react';
import { Alert, AlertDescription } from '@arcaai/ui/components/shadcn/alert';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@arcaai/ui/components/shadcn/select';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { useResolveDocumentTemplate } from '../../api/hooks';
import type { AssignmentDepartment, AssignmentUser, DocumentTemplateAssignment, ResolveDocumentTemplateParams } from '../../api/types';
import { assignmentErrorMessage, RESOLUTION_STEPS, VISIT_COLUMNS, winningStep } from '../../lib/assignment-matrix';

const NOT_CHOSEN = '__none__';

function visitLabel(key: string | null | undefined): string {
  if (key === null || key === undefined) return 'no row';
  return key === '' ? 'Any visit type' : (VISIT_COLUMNS.find((column) => column.key === key)?.label ?? key);
}

export function ResolvePreviewPanel({
  departments,
  users,
  assignments,
}: {
  departments: readonly AssignmentDepartment[];
  users: readonly AssignmentUser[];
  assignments: readonly DocumentTemplateAssignment[];
}) {
  const uid = useId();
  const [doctorId, setDoctorId] = useState(NOT_CHOSEN);
  const [departmentId, setDepartmentId] = useState(NOT_CHOSEN);
  const [visitTypeKey, setVisitTypeKey] = useState(NOT_CHOSEN);
  const [asked, setAsked] = useState<ResolveDocumentTemplateParams | null>(null);

  const query = useResolveDocumentTemplate(asked);

  function current(): ResolveDocumentTemplateParams {
    const params: ResolveDocumentTemplateParams = {};
    if (doctorId !== NOT_CHOSEN) params.doctorId = doctorId;
    if (departmentId !== NOT_CHOSEN) params.departmentId = departmentId;
    if (visitTypeKey !== NOT_CHOSEN) params.visitTypeKey = visitTypeKey;
    return params;
  }

  function handleResolve() {
    // The button stays focusable while fetching (aria-disabled, not disabled), so a repeat press is ignored here.
    if (query.isFetching) return;
    const params = current();
    const same = asked !== null && JSON.stringify(asked) === JSON.stringify(params);
    setAsked(params);
    if (same) void query.refetch();
  }

  const resolution = query.data;
  const winner = resolution
    ? winningStep(resolution, assignments, { doctorId: asked?.doctorId ?? '', departmentId: asked?.departmentId ?? '' })
    : null;

  return (
    <section aria-labelledby={`${uid}-title`} className="flex flex-col gap-3 rounded-md border p-4">
      <div className="flex flex-col gap-1">
        <h2 id={`${uid}-title`} className="text-base font-medium">
          Resolve preview
        </h2>
        <p className="text-muted-foreground text-sm">
          See which template a consultation would get for a doctor, department and visit type. Leave a field empty to leave that tier out. Nothing is
          saved.
        </p>
      </div>

      <div className="grid gap-3 md:grid-cols-4 md:items-end">
        <div className="flex flex-col gap-2">
          <Label htmlFor={`${uid}-doctor`}>Doctor (optional)</Label>
          <Select value={doctorId} onValueChange={setDoctorId}>
            <SelectTrigger id={`${uid}-doctor`} className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NOT_CHOSEN}>Not chosen</SelectItem>
              {users.map((user) => (
                <SelectItem key={user.id} value={user.id}>
                  {user.username}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor={`${uid}-department`}>Department (optional)</Label>
          <Select value={departmentId} onValueChange={setDepartmentId}>
            <SelectTrigger id={`${uid}-department`} className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NOT_CHOSEN}>Not chosen</SelectItem>
              {departments.map((department) => (
                <SelectItem key={department.id} value={department.id}>
                  {department.name || department.code || department.id}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor={`${uid}-visit`}>Visit type (optional)</Label>
          <Select value={visitTypeKey} onValueChange={setVisitTypeKey}>
            <SelectTrigger id={`${uid}-visit`} className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NOT_CHOSEN}>Any visit type</SelectItem>
              {VISIT_COLUMNS.filter((column) => column.key !== '').map((column) => (
                <SelectItem key={column.key} value={column.key}>
                  {column.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <Button type="button" onClick={handleResolve} aria-disabled={query.isFetching || undefined} aria-busy={query.isFetching || undefined}>
          Resolve
        </Button>
      </div>

      {/* Always mounted so assistive tech announces the result (WCAG 4.1.3). */}
      <div role="status" aria-live="polite" className="flex flex-col gap-3">
        {query.isFetching ? (
          <div className="flex flex-col gap-2" aria-hidden>
            <Skeleton className="h-6 w-1/2" />
            <Skeleton className="h-24 w-full" />
          </div>
        ) : query.error ? (
          <Alert variant="destructive">
            <AlertDescription>{assignmentErrorMessage(query.error, { tenantTier: false })}</AlertDescription>
          </Alert>
        ) : resolution && winner ? (
          <section aria-label="Resolve preview result" className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{resolution.name ?? resolution.slug}</span>
              <span className="text-muted-foreground font-mono text-xs">{resolution.slug}</span>
              {resolution.versionNumber != null ? <span className="text-muted-foreground font-mono text-xs">v{resolution.versionNumber}</span> : null}
              <Badge>from {resolution.resolvedFrom}</Badge>
              <Badge variant="outline">via {resolution.resolvedVia}</Badge>
            </div>
            <p className="text-muted-foreground text-xs">
              Matched visit type: {visitLabel(resolution.matchedVisitTypeKey)}. Conformance is {resolution.enforced ? 'enforced' : 'not enforced'} for
              this source.
            </p>
            <ol className="flex flex-col gap-1">
              {RESOLUTION_STEPS.map((step, index) => {
                const isWinner = step.id === winner;
                return (
                  <li
                    key={step.id}
                    aria-current={isWinner ? 'step' : undefined}
                    className={`flex flex-wrap items-baseline gap-2 rounded-md border px-3 py-1.5 text-sm ${isWinner ? 'border-primary bg-primary/10 font-medium' : ''}`}
                  >
                    <span className="text-muted-foreground font-mono text-xs">{index + 1}.</span>
                    <span>{step.label}</span>
                    {step.dryRunSkips ? <span className="text-muted-foreground text-xs">(not evaluated in a preview)</span> : null}
                    {isWinner ? <span className="text-xs font-medium">Chosen here</span> : null}
                  </li>
                );
              })}
            </ol>
          </section>
        ) : null}
      </div>
    </section>
  );
}

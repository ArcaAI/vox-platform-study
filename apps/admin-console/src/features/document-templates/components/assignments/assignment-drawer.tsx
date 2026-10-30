'use client';

/**
 * TASK-1102 (AC-1, AC-13) — the binding editor. One `DetailDrawer` for the three writes:
 *  - create:  `POST admin/document-template-assignments` (no If-Match — nothing to compare against yet);
 *  - change:  `PATCH :id`, If-Match from the row version, body = the slug alone (the key is the row's identity);
 *  - remove:  `DELETE :id`, If-Match, behind a confirm — the tier then falls through to the next step.
 *
 * A cell opens the drawer with its key fixed; "Add doctor binding" opens it with the key editable.
 */

import { useId, useState } from 'react';
import { IconInfoCircle, IconTrash } from '@tabler/icons-react';
import { toast } from 'sonner';
import { Alert, AlertDescription, AlertTitle } from '@arcaai/ui/components/shadcn/alert';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@arcaai/ui/components/shadcn/select';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { GatewayError } from '@/shared/api';
import { ConfirmDialog } from '@/shared/confirm/confirm-dialog';
import { DetailDrawer } from '@/shared/detail/detail-drawer';
import { OccConflictAlert } from '@/shared/occ/occ-alert';
import { etagFromAssignmentVersion } from '../../api/client';
import { useCreateDocumentTemplateAssignment, useDeleteDocumentTemplateAssignment, useUpdateDocumentTemplateAssignment } from '../../api/hooks';
import type {
  AssignmentDepartment,
  AssignmentUser,
  CreateDocumentTemplateAssignmentRequest,
  DocumentTemplate,
  DocumentTemplateAssignment,
} from '../../api/types';
import { assignmentErrorMessage, VISIT_COLUMNS, type MatrixRow } from '../../lib/assignment-matrix';
import { isServable } from '../../lib/effective-template';

const GENERAL = '__general__';
const ANY_VISIT = '__any__';

export interface AssignmentDrawerTarget {
  /** The matrix row the cell belongs to; `null` for "Add doctor binding", where the key is picked in the drawer. */
  row: MatrixRow | null;
  visitTypeKey: string;
  existing: DocumentTemplateAssignment | null;
}

export interface AssignmentDrawerProps {
  target: AssignmentDrawerTarget;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  templates: readonly DocumentTemplate[];
  departments: readonly AssignmentDepartment[];
  users: readonly AssignmentUser[];
  /** Re-reads the bindings — after a 412/428 the row the admin is holding is stale. */
  onReloadLatest: () => void;
}

function visitLabel(key: string): string {
  return VISIT_COLUMNS.find((column) => column.key === key)?.label ?? key;
}

export function AssignmentDrawer({ target, open, onOpenChange, templates, departments, users, onReloadLatest }: AssignmentDrawerProps) {
  const uid = useId();
  const create = useCreateDocumentTemplateAssignment();
  const update = useUpdateDocumentTemplateAssignment();
  const remove = useDeleteDocumentTemplateAssignment();

  const { row, existing } = target;
  const keyEditable = row === null;
  const [doctorId, setDoctorId] = useState('');
  const [departmentChoice, setDepartmentChoice] = useState(GENERAL);
  const [visitChoice, setVisitChoice] = useState(target.visitTypeKey === '' ? ANY_VISIT : target.visitTypeKey);
  const [slug, setSlug] = useState(existing?.documentTemplateSlug ?? '');
  const [confirmingRemove, setConfirmingRemove] = useState(false);

  const pending = create.isPending || update.isPending || remove.isPending;
  const error = create.error ?? update.error ?? remove.error;

  // The row being written decides which 403 sentence is true: the hospital tier is a TENANT row or a doctor's general row.
  const scope = row?.scope ?? 'DOCTOR';
  const writtenDepartmentId = keyEditable ? (departmentChoice === GENERAL ? null : departmentChoice) : (row?.departmentId ?? null);
  const tenantTier = scope === 'TENANT' || (scope === 'DOCTOR' && writtenDepartmentId === null);

  const servable = templates.filter(isServable);
  const staleSlug = existing && !servable.some((template) => template.slug === existing.documentTemplateSlug) ? existing.documentTemplateSlug : null;

  const keyComplete = !keyEditable || doctorId !== '';
  const dirty = existing ? slug !== existing.documentTemplateSlug : slug !== '';
  const canSave = keyComplete && dirty && slug !== '' && !pending;
  const disabledReason = !keyComplete
    ? 'Choose a doctor to save.'
    : slug === ''
      ? 'Choose a template to save.'
      : !dirty
        ? 'Change the template to save.'
        : null;

  const isOccError = error instanceof GatewayError && (error.isVersionConflict || error.isMissingPrecondition);
  const errorMessage = error && !isOccError ? assignmentErrorMessage(error, { tenantTier }) : null;

  function fail(err: unknown) {
    if (err instanceof GatewayError && (err.isVersionConflict || err.isMissingPrecondition)) {
      toast.error('This binding was changed by someone else. The latest version has been loaded.');
      onReloadLatest();
      return;
    }
    toast.error(assignmentErrorMessage(err, { tenantTier }));
  }

  function handleReload() {
    create.reset();
    update.reset();
    remove.reset();
    onReloadLatest();
    onOpenChange(false);
  }

  function handleSave() {
    if (!canSave) return;
    if (existing) {
      update.mutate(
        { id: existing.id, body: { documentTemplateSlug: slug }, etag: etagFromAssignmentVersion(existing.version) },
        {
          onSuccess: () => {
            toast.success('Binding updated');
            onOpenChange(false);
          },
          onError: fail,
        },
      );
      return;
    }

    const visitTypeKey = keyEditable ? (visitChoice === ANY_VISIT ? '' : visitChoice) : target.visitTypeKey;
    const body: CreateDocumentTemplateAssignmentRequest = { scope, visitTypeKey, documentTemplateSlug: slug };
    if (keyEditable) {
      body.scopeId = doctorId;
      if (writtenDepartmentId) body.departmentId = writtenDepartmentId;
    } else if (row) {
      if (row.scopeId) body.scopeId = row.scopeId;
      if (row.departmentId) body.departmentId = row.departmentId;
    }
    create.mutate(body, {
      onSuccess: () => {
        toast.success('Binding created');
        onOpenChange(false);
      },
      onError: fail,
    });
  }

  function handleRemove() {
    if (!existing) return;
    remove.mutate(
      { id: existing.id, etag: etagFromAssignmentVersion(existing.version) },
      {
        onSuccess: () => {
          toast.success('Binding removed — this tier now falls through to the next step');
          setConfirmingRemove(false);
          onOpenChange(false);
        },
        onError: (err) => {
          setConfirmingRemove(false);
          fail(err);
        },
      },
    );
  }

  const title = keyEditable ? 'Add doctor binding' : `${row?.label}${row?.scope === 'DOCTOR' && row.sublabel ? ` (${row.sublabel})` : ''}`;

  return (
    <>
      <DetailDrawer
        open={open}
        onOpenChange={onOpenChange}
        size="md"
        title={title}
        badges={<Badge variant={existing ? 'default' : 'outline'}>{existing ? 'Bound' : 'No binding yet'}</Badge>}
        meta={keyEditable ? <span>Pick who and which visit type this applies to.</span> : <span>{visitLabel(target.visitTypeKey)}</span>}
        footer={
          <div className="flex w-full items-center justify-between gap-2">
            {existing ? (
              <Button type="button" variant="destructive" size="sm" disabled={pending} onClick={() => setConfirmingRemove(true)}>
                <IconTrash aria-hidden />
                Remove binding
              </Button>
            ) : (
              <span />
            )}
            <div className="flex items-center gap-2">
              {disabledReason ? <span className="text-muted-foreground text-xs">{disabledReason}</span> : null}
              <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button type="button" size="sm" disabled={!canSave} onClick={handleSave}>
                {pending ? <Spinner /> : null}
                Save
              </Button>
            </div>
          </div>
        }
      >
        <div className="flex flex-col gap-4">
          <OccConflictAlert error={error} onReload={handleReload} />
          {errorMessage ? (
            <Alert variant="destructive">
              <IconInfoCircle aria-hidden />
              <AlertTitle>Could not save the binding</AlertTitle>
              <AlertDescription>{errorMessage}</AlertDescription>
            </Alert>
          ) : null}

          {keyEditable ? (
            <>
              <div className="flex flex-col gap-2">
                <Label htmlFor={`${uid}-doctor`}>Doctor</Label>
                <Select value={doctorId} onValueChange={setDoctorId}>
                  <SelectTrigger id={`${uid}-doctor`} className="w-full">
                    <SelectValue placeholder="Choose a doctor" />
                  </SelectTrigger>
                  <SelectContent>
                    {users.map((user) => (
                      <SelectItem key={user.id} value={user.id}>
                        {user.username}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="flex flex-col gap-2">
                <Label htmlFor={`${uid}-department`}>Department</Label>
                <Select value={departmentChoice} onValueChange={setDepartmentChoice}>
                  <SelectTrigger id={`${uid}-department`} className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={GENERAL}>General — every department of the doctor</SelectItem>
                    {departments.map((department) => (
                      <SelectItem key={department.id} value={department.id}>
                        {department.name || department.code || department.id}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="flex flex-col gap-2">
                <Label htmlFor={`${uid}-visit`}>Visit type</Label>
                <Select value={visitChoice} onValueChange={setVisitChoice}>
                  <SelectTrigger id={`${uid}-visit`} className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {VISIT_COLUMNS.map((column) => (
                      <SelectItem key={column.key || ANY_VISIT} value={column.key === '' ? ANY_VISIT : column.key}>
                        {column.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </>
          ) : null}

          {tenantTier && !keyEditable ? (
            <p className="text-muted-foreground text-sm">This is the hospital tier. Only tenant administrators can change it.</p>
          ) : null}

          <div className="flex flex-col gap-2">
            <Label htmlFor={`${uid}-template`}>Document template</Label>
            <Select value={slug} onValueChange={setSlug}>
              <SelectTrigger id={`${uid}-template`} className="w-full">
                <SelectValue placeholder="Choose a template" />
              </SelectTrigger>
              <SelectContent>
                {servable.map((template) => (
                  <SelectItem key={template.id} value={template.slug}>
                    {template.name} ({template.slug})
                  </SelectItem>
                ))}
                {staleSlug ? (
                  <SelectItem value={staleSlug} disabled>
                    {staleSlug} (no longer servable)
                  </SelectItem>
                ) : null}
              </SelectContent>
            </Select>
            <p className="text-muted-foreground text-xs">Only published templates with a pinned version can be bound. Drafts are not offered.</p>
          </div>
        </div>
      </DetailDrawer>

      <ConfirmDialog
        open={confirmingRemove}
        onOpenChange={setConfirmingRemove}
        title="Remove this binding?"
        description="This row stops applying and the choice falls through to the next step of the resolution order. The template itself is not touched."
        confirmLabel="Remove binding"
        destructive
        onConfirm={handleRemove}
        isPending={remove.isPending}
      />
    </>
  );
}

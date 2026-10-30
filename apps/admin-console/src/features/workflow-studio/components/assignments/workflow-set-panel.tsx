'use client';

/**
 * TASK-1102 (OD-12) — the workflow SET of one tier (a department, or the tenant). A tier may offer
 * several workflows for a palette; exactly one is the default (the one the cascade serves), the
 * others are selectable by slug when a consultation opens. This panel lists the set and owns the
 * three set writes: add a workflow (POST), make one the default (PATCH :id/default), remove one
 * (DELETE) — each OCC-guarded where the route is versioned.
 */
import { useId, useState } from 'react';
import { IconListDetails, IconStar, IconStarFilled, IconTrash } from '@tabler/icons-react';
import { toast } from 'sonner';
import { Badge, Button, Label, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, Spinner } from '@arcaai/ui';
import { ReasonField } from '@/shared/action-confirmations/reason-field';
import { useActionConfirmation } from '@/shared/action-confirmations/use-action-confirmation';
import { GatewayError } from '@/shared/api';
import { ConfirmDialog } from '@/shared/confirm/confirm-dialog';
import { OccConflictAlert } from '@/shared/occ/occ-alert';
import { EmptyState } from '@/shared/state/empty-state';
import { etagFromVersion, useCreateWorkflowAssignment, useDeleteWorkflowAssignment, useSetDefaultWorkflowAssignment } from '../../api';
import type { WorkflowAssignment, WorkflowAssignmentScope } from '../../api/types';
import { tierSet } from '../../lib/assignment-cascade';
import type { AssignmentDefinitionOption } from './assignment-edit-drawer';

/** The domain code a 409 carries (`WORKFLOW_ASSIGNMENT_DUPLICATE`, `WORKFLOW_DEFAULT_IN_USE`). */
export function workflowAssignmentErrorCode(error: unknown): string | undefined {
  if (!(error instanceof GatewayError)) return undefined;
  const body = error.details as { code?: unknown } | undefined;
  return typeof body?.code === 'string' ? body.code : error.code;
}

function isOccError(error: unknown): boolean {
  return error instanceof GatewayError && (error.isVersionConflict || error.isMissingPrecondition);
}

/** Plain-language copy for the two set-specific 409s; anything else falls back to the server message. */
export function setErrorMessage(error: unknown, fallback: string): string {
  const code = workflowAssignmentErrorCode(error);
  if (code === 'WORKFLOW_DEFAULT_IN_USE')
    return 'This is the default workflow of the set. Make another workflow the default first, then remove this one.';
  if (code === 'WORKFLOW_ASSIGNMENT_DUPLICATE') return 'That workflow is already in this set. Make it the default instead of adding it again.';
  return error instanceof GatewayError ? error.message : fallback;
}

export interface WorkflowSetPanelProps {
  scope: WorkflowAssignmentScope;
  scopeId: string | null;
  paletteKey: string;
  /** The palette's assignment rows (any tier); the panel narrows them to its own tier. */
  rows: readonly WorkflowAssignment[];
  /** PUBLISHED + active definitions on this palette, eligible for the set. */
  definitionOptions: AssignmentDefinitionOption[];
  /** Called after a write so the owner can refetch the palette's rows. */
  onChanged?: () => void;
}

export function WorkflowSetPanel({ scope, scopeId, paletteKey, rows, definitionOptions, onChanged }: WorkflowSetPanelProps) {
  const uid = useId();
  const create = useCreateWorkflowAssignment();
  const setDefault = useSetDefaultWorkflowAssignment();
  const remove = useDeleteWorkflowAssignment();
  const reasonPolicy = useActionConfirmation('workflowAssignment.set');

  const members = tierSet(rows, scope, scopeId);
  const inSet = new Set(members.map((member) => member.workflowDefinitionSlug));
  const addable = definitionOptions.filter((option) => !inSet.has(option.slug));

  const [addSlug, setAddSlug] = useState('');
  const [reason, setReason] = useState('');
  const [removal, setRemoval] = useState<WorkflowAssignment | null>(null);

  const pending = create.isPending || setDefault.isPending || remove.isPending;
  const error = create.error ?? setDefault.error ?? remove.error;

  function resetErrors() {
    create.reset();
    setDefault.reset();
    remove.reset();
  }

  function handleAdd() {
    if (!addSlug || !reasonPolicy.isSatisfied(reason)) return;
    create.mutate(
      { scope, scopeId, paletteKey, workflowDefinitionSlug: addSlug, reason: reason.trim() || undefined },
      {
        onSuccess: () => {
          toast.success(members.length === 0 ? 'Workflow added as the default' : 'Workflow added to the set');
          setAddSlug('');
          setReason('');
          onChanged?.();
        },
        onError: (err) => toast.error(setErrorMessage(err, 'Could not add the workflow.')),
      },
    );
  }

  function handleMakeDefault(member: WorkflowAssignment) {
    setDefault.mutate(
      { id: member.id, etag: etagFromVersion(member.version) },
      {
        onSuccess: () => {
          toast.success(`${member.workflowDefinitionSlug} is now the default`);
          onChanged?.();
        },
        onError: (err) => {
          if (!isOccError(err)) toast.error(setErrorMessage(err, 'Could not change the default.'));
        },
      },
    );
  }

  function handleRemove() {
    if (!removal) return;
    const target = removal;
    remove.mutate(
      { id: target.id, etag: etagFromVersion(target.version) },
      {
        onSuccess: () => {
          toast.success(`${target.workflowDefinitionSlug} removed from the set`);
          setRemoval(null);
          onChanged?.();
        },
        onError: (err) => {
          setRemoval(null);
          if (!isOccError(err)) toast.error(setErrorMessage(err, 'Could not remove the workflow.'));
        },
      },
    );
  }

  return (
    <section aria-labelledby={`${uid}-heading`} className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h3 id={`${uid}-heading`} className="text-sm font-medium">
          Workflow set ({members.length})
        </h3>
        <p className="text-muted-foreground text-xs">
          The default workflow serves every consultation of this tier. The others can be chosen by slug when a consultation opens.
        </p>
      </div>

      <OccConflictAlert
        error={error}
        onReload={() => {
          resetErrors();
          onChanged?.();
        }}
      />

      {members.length === 0 ? (
        <EmptyState icon={IconListDetails} title="No workflows in this set" description="Add a workflow below. The first one becomes the default." />
      ) : (
        <ul className="flex flex-col divide-y rounded-md border">
          {members.map((member) => (
            <li key={member.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
              <span className="min-w-0 flex-1 truncate font-mono text-xs">{member.workflowDefinitionSlug}</span>
              {member.selectorTags.length > 0 ? <span className="text-muted-foreground text-xs">{member.selectorTags.join(', ')}</span> : null}
              {member.isDefault ? (
                <Badge variant="default">
                  <IconStarFilled aria-hidden className="size-3" />
                  Default
                </Badge>
              ) : (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={pending}
                  aria-label={`Make ${member.workflowDefinitionSlug} the default`}
                  onClick={() => handleMakeDefault(member)}
                >
                  <IconStar aria-hidden />
                  Make default
                </Button>
              )}
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                disabled={pending}
                aria-label={`Remove ${member.workflowDefinitionSlug} from the set`}
                onClick={() => {
                  resetErrors();
                  setRemoval(member);
                }}
              >
                <IconTrash aria-hidden />
              </Button>
            </li>
          ))}
        </ul>
      )}

      <div className="flex flex-col gap-2">
        <Label htmlFor={`${uid}-add`}>Add a workflow</Label>
        <div className="flex flex-wrap items-center gap-2">
          <Select value={addSlug} onValueChange={setAddSlug} disabled={addable.length === 0}>
            <SelectTrigger id={`${uid}-add`} className="min-w-56 flex-1">
              <SelectValue placeholder={addable.length === 0 ? 'Every published workflow is already in the set' : 'Choose a workflow'} />
            </SelectTrigger>
            <SelectContent>
              {addable.map((option) => (
                <SelectItem key={option.slug} value={option.slug}>
                  {option.name} ({option.slug})
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button type="button" size="sm" disabled={!addSlug || pending || !reasonPolicy.isSatisfied(reason)} onClick={handleAdd}>
            {create.isPending ? <Spinner /> : null}
            Add to set
          </Button>
        </div>
        <ReasonField
          actionId="workflowAssignment.set"
          id={`${uid}-reason`}
          value={reason}
          onChange={setReason}
          disabled={pending}
          hideWhenOptional
          placeholder="Why this workflow joins the set — recorded on the audit trail."
        />
      </div>

      {removal ? (
        <ConfirmDialog
          open
          onOpenChange={(open) => !open && setRemoval(null)}
          title={`Remove ${removal.workflowDefinitionSlug}?`}
          description={
            removal.isDefault && members.length > 1
              ? 'This is the default workflow. Make another workflow the default first, otherwise the removal is refused.'
              : 'The workflow leaves this tier’s set. Consultations already created keep the workflow they started with.'
          }
          confirmLabel="Remove"
          destructive
          isPending={remove.isPending}
          onConfirm={handleRemove}
        />
      ) : null}
    </section>
  );
}

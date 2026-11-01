'use client';

import { useId, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@arcaai/ui/components/shadcn/select';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { GatewayError } from '@/shared/api';
import { OccConflictAlert } from '@/shared/occ/occ-alert';
import { useUpdateDepartmentSummaryTrigger } from '../api/hooks';
import type { Department, SummaryTriggerMode } from '../api/types';

/** Radix Select reserves '', so "inherit" (null on the wire) maps through a sentinel. */
const INHERIT = '__inherit__';

const OPTIONS: { value: string; label: string }[] = [
  { value: INHERIT, label: 'Inherit from tenant' },
  { value: 'MANUAL', label: 'Manual (Generate Summary)' },
  { value: 'AUTO_ON_STOP', label: 'Automatic on stop' },
];

/**
 * TASK-1101 — the department's note-generation trigger. Saves on its own narrow OCC route
 * (PATCH :id/summary-trigger) because that route admits writers who may not edit other fields.
 * Remounted by the parent on every version change, so the draft always rebases onto the stored value.
 */
export function DepartmentSummaryTriggerField({
  department,
  etag,
  onReloadLatest,
}: {
  department: Department;
  etag: string;
  onReloadLatest: () => void;
}) {
  const uid = useId();
  const update = useUpdateDepartmentSummaryTrigger();
  const stored = department.summaryTrigger ?? INHERIT;
  const [value, setValue] = useState<string>(stored);
  const dirty = value !== stored;

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!dirty) return;
    update.mutate(
      { id: department.id, patch: { summaryTrigger: value === INHERIT ? null : (value as SummaryTriggerMode) }, etag },
      {
        onSuccess: () => toast.success('Note generation trigger updated'),
        onError: (error) => {
          if (error instanceof GatewayError && (error.isVersionConflict || error.isMissingPrecondition)) return;
          if (error instanceof GatewayError && (error.status === 403 || error.isNotFound)) {
            toast.error(error.isNotFound ? 'This department does not exist or is outside your tenant scope.' : 'You do not have permission to change this department.');
            return;
          }
          toast.error(error instanceof GatewayError ? error.message : 'Could not update the note generation trigger.');
        },
      },
    );
  }

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-2 border-t pt-4">
      <OccConflictAlert
        error={update.error}
        onReload={() => {
          update.reset();
          onReloadLatest();
        }}
      />
      <Label htmlFor={`${uid}-summary-trigger`}>Note generation trigger</Label>
      <Select name="summaryTrigger" value={value} onValueChange={setValue}>
        <SelectTrigger id={`${uid}-summary-trigger`} aria-label="Note generation trigger" aria-describedby={`${uid}-summary-trigger-help`} className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {OPTIONS.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <p id={`${uid}-summary-trigger-help`} className="text-muted-foreground text-xs">
        Manual means the note is written only when the clinician presses Generate Summary. Automatic on stop writes it when the consultation
        ends. Inherit uses the tenant setting.
      </p>
      <div className="flex justify-end">
        <Button type="submit" size="sm" disabled={!dirty || update.isPending}>
          {update.isPending ? <Spinner /> : null}
          Save note generation trigger
        </Button>
      </div>
    </form>
  );
}

'use client';

import { useState } from 'react';
import { IconPlus, IconTrash } from '@tabler/icons-react';
import { toast } from 'sonner';
import { CodeEditor, validateJson } from '@arcaai/ui';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@arcaai/ui/components/shadcn/dialog';
import { Input } from '@arcaai/ui/components/shadcn/input';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@arcaai/ui/components/shadcn/select';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { GatewayError } from '@/shared/api';
import { useCreateFixture, useDeleteFixture, useFixtures } from '../api/hooks';
import { DIALOG_SIZE_CLASS } from '@/shared/dialog/dialog-size';
import { ConfirmDialog } from '@/shared/confirm/confirm-dialog';

/** Radix Select rejects an empty-string item value. */
const NONE = '__none__';

/**
 * Per-tenant saved synthetic test input — picker + minimal create/delete manager. Moved from
 * `features/workbench/components/fixture-picker.tsx` (TASK-893) and restacked (full-width,
 * vertical) so it reads acceptably in a narrow (~360px) inspector rail instead of a full-width
 * toolbar row. Full edit-in-place is left to a follow-up; create/delete/pick cover this picker's
 * own remit — the `WorkflowTestFixtureController` PATCH route (and `useUpdateFixture`) already
 * exist for a later edit-in-place pass.
 */
export function FixturePicker({
  workflowDefinitionId,
  value,
  onChange,
}: {
  workflowDefinitionId: string | null;
  value: string | null;
  onChange: (fixtureId: string | null) => void;
}) {
  const fixturesQuery = useFixtures();
  const createFixture = useCreateFixture();
  const deleteFixture = useDeleteFixture();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [name, setName] = useState('');
  const [inputJson, setInputJson] = useState('{\n  \n}');
  /** TASK-1080 F-25 — the fixture awaiting a delete confirmation (tenant-wide: other workflows may use it). */
  const [pendingDelete, setPendingDelete] = useState<{ id: string; name: string } | null>(null);

  const fixtures = fixturesQuery.data?.data ?? [];
  // Tenant-wide fixtures (workflowDefinitionId: null) plus ones scoped to the selected definition.
  const applicable = fixtures.filter((f) => !f.workflowDefinitionId || f.workflowDefinitionId === workflowDefinitionId);

  function resetDialog() {
    setName('');
    setInputJson('{\n  \n}');
  }

  function handleCreate() {
    const validation = validateJson(inputJson);
    if (!validation.ok) {
      toast.error('Fixture input must be valid JSON.');
      return;
    }
    if (!name.trim()) {
      toast.error('Fixture name is required.');
      return;
    }
    createFixture.mutate(
      { name: name.trim(), workflowDefinitionId: workflowDefinitionId ?? undefined, input: JSON.parse(inputJson) as Record<string, unknown> },
      {
        onSuccess: (fixture) => {
          toast.success(`Fixture "${fixture.name}" saved.`);
          onChange(fixture.id);
          setDialogOpen(false);
          resetDialog();
        },
        onError: (error) => toast.error(error instanceof GatewayError ? error.message : 'Could not save the fixture.'),
      },
    );
  }

  function handleDelete(fixtureId: string) {
    deleteFixture.mutate(fixtureId, {
      onSuccess: () => {
        toast.success('Fixture deleted.');
        setPendingDelete(null);
        if (value === fixtureId) onChange(null);
      },
      onError: (error) => toast.error(error instanceof GatewayError ? error.message : 'Could not delete the fixture.'),
    });
  }

  if (fixturesQuery.isLoading) {
    return <Skeleton className="h-16 w-full" />;
  }

  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor="fixture-picker" className="text-muted-foreground text-xs">
        Fixture
      </Label>
      <div className="flex items-center gap-2">
        <Select value={value ?? NONE} onValueChange={(next) => onChange(next === NONE ? null : next)}>
          <SelectTrigger id="fixture-picker" className="w-full min-w-0">
            <SelectValue placeholder="No fixture (empty input)" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NONE}>No fixture (empty input)</SelectItem>
            {applicable.map((fixture) => (
              <SelectItem key={fixture.id} value={fixture.id}>
                {fixture.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {value && applicable.some((f) => f.id === value) ? (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="shrink-0"
            aria-label="Delete selected fixture"
            onClick={() => setPendingDelete({ id: value, name: applicable.find((f) => f.id === value)?.name ?? 'this fixture' })}
            disabled={deleteFixture.isPending}
          >
            {deleteFixture.isPending ? <Spinner className="size-4" /> : <IconTrash className="size-4" aria-hidden />}
          </Button>
        ) : null}
      </div>
      <Button type="button" variant="outline" size="sm" className="self-start" onClick={() => setDialogOpen(true)}>
        <IconPlus className="size-4" aria-hidden />
        New fixture
      </Button>
      <ConfirmDialog
        open={pendingDelete !== null}
        onOpenChange={(next) => {
          if (!next) setPendingDelete(null);
        }}
        title="Delete this fixture?"
        description={`“${pendingDelete?.name ?? ''}” is removed for everyone in this tenant, including other workflows that use it.`}
        confirmLabel="Delete fixture"
        destructive
        isPending={deleteFixture.isPending}
        onConfirm={() => {
          if (pendingDelete) handleDelete(pendingDelete.id);
        }}
      />
      <Dialog
        open={dialogOpen}
        onOpenChange={(next) => {
          setDialogOpen(next);
          if (!next) resetDialog();
        }}
      >
        <DialogContent className={DIALOG_SIZE_CLASS.md}>
          <DialogHeader>
            <DialogTitle>New fixture</DialogTitle>
            <DialogDescription>
              Synthetic test input only — do not paste real or realistic patient data. This field is encrypted at rest.
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-3">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="fixture-name">Name</Label>
              <Input id="fixture-name" value={name} onChange={(event) => setName(event.target.value)} placeholder="Two-speaker follow-up visit" />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="fixture-input">Input (JSON)</Label>
              <CodeEditor value={inputJson} onChange={setInputJson} language="json" aria-label="Fixture input JSON" className="h-48" />
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setDialogOpen(false)}>
              Cancel
            </Button>
            <Button type="button" onClick={handleCreate} disabled={createFixture.isPending}>
              {createFixture.isPending ? <Spinner className="size-4" /> : null}
              Save fixture
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

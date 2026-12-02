'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@arcaai/ui/components/shadcn/dialog';
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@arcaai/ui/components/shadcn/field';
import { Input } from '@arcaai/ui/components/shadcn/input';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { GatewayError } from '@/shared/api';
import { useUpdateInferenceEngine, type InferenceEngine } from '@/shared/ai-platform/inference-engines';
import { OccConflictAlert } from '@/shared/occ/occ-alert';
import { TasksAndFormats } from './engine-fields';

function EditForm({ engine, onClose, onReload }: { engine: InferenceEngine; onClose: () => void; onReload: () => void }) {
  const update = useUpdateInferenceEngine();
  const [name, setName] = useState(engine.name ?? '');
  const [tasks, setTasks] = useState<string[]>(engine.servedTasks);
  const [formats, setFormats] = useState<string[]>(engine.acceptedFormats);
  const [error, setError] = useState<string | null>(null);

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (tasks.length === 0) {
      setError('Choose at least one task the engine serves.');
      return;
    }
    setError(null);
    update.mutate(
      { engine, body: { name: name.trim() === '' ? null : name.trim(), servedTasks: tasks, acceptedFormats: formats } },
      {
        onSuccess: () => {
          toast.success(`Engine ${engine.slug} updated`);
          onClose();
        },
        onError: (err) => {
          if (err instanceof GatewayError && (err.isVersionConflict || err.isMissingPrecondition)) return;
          setError(err instanceof GatewayError ? err.message : 'Could not save the engine. Try again.');
        },
      },
    );
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4">
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="edit-engine-name">Name</FieldLabel>
          <Input id="edit-engine-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={255} />
          <FieldDescription>
            Slug <span className="font-mono">{engine.slug}</span>, type and mode cannot be changed.
          </FieldDescription>
        </Field>
        <TasksAndFormats tasks={tasks} formats={formats} onTasks={setTasks} onFormats={setFormats} tasksError={error === 'Choose at least one task the engine serves.' ? error : null} />
      </FieldGroup>
      <OccConflictAlert error={update.error} onReload={onReload} />
      {error && error !== 'Choose at least one task the engine serves.' ? <FieldError>{error}</FieldError> : null}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose} disabled={update.isPending}>
          Cancel
        </Button>
        <Button type="submit" disabled={update.isPending}>
          {update.isPending ? (
            <>
              <Spinner /> Saving…
            </>
          ) : (
            'Save changes'
          )}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** TASK-1188 F3 — `PATCH admin/inference-engines/:id` under If-Match (the row version read). */
export function EditEngineDialog({ engine, onClose, onReload }: { engine: InferenceEngine | null; onClose: () => void; onReload: () => void }) {
  return (
    <Dialog open={engine !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Edit engine</DialogTitle>
          <DialogDescription>Change the display name and what the engine serves.</DialogDescription>
        </DialogHeader>
        {engine ? <EditForm key={`${engine.id}:${engine.version}`} engine={engine} onClose={onClose} onReload={onReload} /> : null}
      </DialogContent>
    </Dialog>
  );
}

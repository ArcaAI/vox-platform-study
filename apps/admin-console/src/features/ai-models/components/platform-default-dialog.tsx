'use client';

import { useId, useState } from 'react';
import { toast } from 'sonner';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Checkbox } from '@arcaai/ui/components/shadcn/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@arcaai/ui/components/shadcn/dialog';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { useModels, useSetModelPlatformDefault } from '../api/hooks';
import type { AiModel, AiTaskKind } from '../api/types';
import { EDITABLE_PLATFORM_DEFAULT_TASKS, TASK_KIND_LABELS, TASK_KIND_OPTIONS } from './model-meta';

/**
 * The super-admin "platform default for task" election (README §3.7). Ticking
 * a task moves the default here — the gateway clears it from whichever row
 * held it — so the copy says so. Short confirmation-style dialog, not a
 * record editor (rule 11 §1 Dialogs).
 *
 * TASK-1166 OD-16 — only the three kinds an election can write are checkboxes. Any other kind the model
 * is the platform default for comes from a SYSTEM routing-policy default: listed read-only, never sent.
 */
export function PlatformDefaultDialog({ model, open, onOpenChange }: { model: AiModel | null; open: boolean; onOpenChange: (open: boolean) => void }) {
  const uid = useId();
  const mutation = useSetModelPlatformDefault();
  const [seededFor, setSeededFor] = useState<string | null>(null);
  const [tasks, setTasks] = useState<AiTaskKind[]>([]);
  const [acknowledged, setAcknowledged] = useState(false);
  const everyModel = useModels(open && model !== null);

  // Seed during render from the row the dialog was opened for.
  const seedKey = open && model ? model.id : null;
  if (seedKey !== seededFor) {
    setSeededFor(seedKey);
    setTasks(editableOf(model?.isPlatformDefaultFor ?? []));
    setAcknowledged(false);
  }

  // F26 — what this save changes for everyone else: who holds each newly ticked task today, and which tasks are being given up.
  const before = editableOf(model?.isPlatformDefaultFor ?? []);
  const routingPolicyKinds = TASK_KIND_OPTIONS.filter((task) => !EDITABLE_PLATFORM_DEFAULT_TASKS.includes(task) && (model?.isPlatformDefaultFor ?? []).includes(task));
  const added = tasks.filter((task) => !before.includes(task));
  const removed = before.filter((task) => !tasks.includes(task));
  const changed = added.length > 0 || removed.length > 0;
  const holders = added.flatMap((task) => {
    const holder = (Array.isArray(everyModel.data) ? everyModel.data : []).find((row) => row.id !== model?.id && row.isPlatformDefaultFor.includes(task));
    return holder ? [{ task, name: holder.name }] : [];
  });
  const ackId = `${uid}-ack`;
  const blockReason = changed && !acknowledged ? 'Confirm the change affects every tenant without its own selection.' : null;

  function toggle(task: AiTaskKind, checked: boolean) {
    setTasks((current) => (checked ? [...new Set([...current, task])] : current.filter((t) => t !== task)));
    setAcknowledged(false);
  }

  function save() {
    if (!model) return;
    mutation.mutate(
      { id: model.id, tasks },
      {
        onSuccess: () => {
          toast.success(tasks.length > 0 ? `${model.name} is now the platform default for ${tasks.map((t) => TASK_KIND_LABELS[t]).join(', ')}` : `${model.name} withdrawn from every platform default`);
          onOpenChange(false);
        },
        onError: (error) => toast.error(error.message),
      },
    );
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !mutation.isPending && onOpenChange(next)}>
      <DialogContent className="flex flex-col sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Platform default for tasks</DialogTitle>
          <DialogDescription>
            Tasks <span className="text-foreground font-medium">{model?.name}</span> is the platform default for. Ticking a task moves the default
            here from whichever model held it; every tenant without its own selection inherits it.
          </DialogDescription>
        </DialogHeader>
        <ul className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto" aria-label="Tasks">
          {EDITABLE_PLATFORM_DEFAULT_TASKS.map((task) => {
            const id = `${uid}-${task}`;
            return (
              <li key={task} className="flex items-center gap-2">
                <Checkbox id={id} checked={tasks.includes(task)} onCheckedChange={(checked) => toggle(task, checked === true)} />
                <Label htmlFor={id}>{TASK_KIND_LABELS[task]}</Label>
              </li>
            );
          })}
        </ul>
        {routingPolicyKinds.length > 0 ? (
          <div className="flex flex-col gap-1 text-sm">
            <p className="text-muted-foreground">Also the platform default for these tasks, which are set on the routing policy, not here:</p>
            <ul aria-label="Set on the routing policy" className="flex flex-wrap gap-1">
              {routingPolicyKinds.map((task) => (
                <li key={task}>
                  <Badge variant="outline">{TASK_KIND_LABELS[task]}</Badge>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {changed ? (
          <div className="flex flex-col gap-2 rounded-md border p-3 text-sm">
            {holders.length > 0 ? (
              <ul aria-label="Current holders" className="flex flex-col gap-1">
                {holders.map((holder) => (
                  <li key={holder.task}>
                    {TASK_KIND_LABELS[holder.task]} moves from <span className="font-medium">{holder.name}</span> to{' '}
                    <span className="font-medium">{model?.name}</span>.
                  </li>
                ))}
              </ul>
            ) : null}
            <p>
              Changes the platform default for {added.length + removed.length} {added.length + removed.length === 1 ? 'task' : 'tasks'}.
            </p>
            {removed.length > 0 ? <p>Withdrawn for: {removed.map((task) => TASK_KIND_LABELS[task]).join(', ')}.</p> : null}
            {model?.deploymentKind === 'CLOUD' ? <p>Cloud candidates receive pseudonymized text.</p> : null}
            <div className="flex items-start gap-2">
              <Checkbox id={ackId} checked={acknowledged} onCheckedChange={(checked) => setAcknowledged(checked === true)} />
              <Label htmlFor={ackId}>I understand every tenant without its own selection switches to this default.</Label>
            </div>
          </div>
        ) : null}
        <DialogFooter className="sm:items-center">
          {blockReason ? <p className="text-muted-foreground mr-auto text-xs">{blockReason}</p> : null}
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={mutation.isPending}>
            Cancel
          </Button>
          <Button type="button" onClick={save} disabled={mutation.isPending || model?.resourceStatus !== 'ENABLED' || blockReason !== null}>
            {mutation.isPending ? <Spinner /> : null}
            Save defaults
          </Button>
        </DialogFooter>
        {model && model.resourceStatus !== 'ENABLED' ? (
          <p className="text-muted-foreground text-xs">Only an enabled model can be a platform default.</p>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

/** The writable kinds among `kinds`, in the dialog's order. */
function editableOf(kinds: readonly AiTaskKind[]): AiTaskKind[] {
  return EDITABLE_PLATFORM_DEFAULT_TASKS.filter((task) => kinds.includes(task));
}

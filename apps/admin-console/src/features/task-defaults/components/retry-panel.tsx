'use client';

import { useId, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@arcaai/ui/components/shadcn/dialog';
import { Input } from '@arcaai/ui/components/shadcn/input';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { formatBudget, pluralize } from '@/shared/ai-platform/format';
import { useRetryBudget, useSaveRetryBudget } from '../api/hooks';
import type { RetryScope } from '../api/client';
import type { RetryBudget } from '../api/types';

export function retrySummary(retries: number, budgetMs: number): string {
  return `${pluralize(retries, 'retry', 'retries')} per candidate · ${formatBudget(budgetMs)} per request`;
}

/** Live and batch retry budget (OD-6): set per path, not per task. */
export function RetryPanel({ scope, canEdit }: { scope: RetryScope; canEdit: boolean }) {
  const retry = useRetryBudget(scope);
  const [editing, setEditing] = useState(false);
  const { budget } = retry;
  return (
    <section aria-label="Retries" className="bg-card flex flex-col gap-3 rounded-lg border p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex flex-col gap-0.5">
          <h2 className="text-sm font-medium">Retries</h2>
          <p className="text-muted-foreground text-xs">Set by path, not by task. Every task uses the budget of the path a request runs on.</p>
        </div>
        {canEdit ? (
          <Button size="sm" variant="outline" onClick={() => setEditing(true)} disabled={retry.isPending}>
            Edit retries
          </Button>
        ) : null}
      </div>
      {retry.isPending ? (
        <div role="status" aria-label="Loading retries" className="flex flex-col gap-2">
          <Skeleton className="h-5 w-full" />
          <Skeleton className="h-5 w-full" />
        </div>
      ) : (
        <dl className="flex flex-col divide-y text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2 py-1.5">
            <dt>
              <span className="text-muted-foreground mr-2 text-xs font-medium">Batch</span>Background work
            </dt>
            <dd>{retrySummary(budget.batchRetries, budget.batchBudgetMs)}</dd>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 py-1.5">
            <dt>
              <span className="text-muted-foreground mr-2 text-xs font-medium">Live</span>A clinician is waiting
            </dt>
            <dd>{retrySummary(budget.liveRetries, budget.liveBudgetMs)}</dd>
          </div>
        </dl>
      )}
      {retry.error ? <p className="text-muted-foreground text-xs">Showing the built-in budget: the saved values could not be read.</p> : null}
      {editing ? <EditRetriesDialog scope={scope} onClose={() => setEditing(false)} view={retry} /> : null}
    </section>
  );
}

interface Draft {
  batchRetries: string;
  liveRetries: string;
  batchSeconds: string;
  liveSeconds: string;
}

function EditRetriesDialog({ scope, onClose, view }: { scope: RetryScope; onClose: () => void; view: ReturnType<typeof useRetryBudget> }) {
  const uid = useId();
  const save = useSaveRetryBudget(scope);
  const { budget } = view;
  const [draft, setDraft] = useState<Draft>({
    batchRetries: String(budget.batchRetries),
    liveRetries: String(budget.liveRetries),
    batchSeconds: String(Math.round(budget.batchBudgetMs / 1000)),
    liveSeconds: String(Math.round(budget.liveBudgetMs / 1000)),
  });
  const parse = (value: string, min: number, max: number) => {
    const n = Number(value);
    return value.trim() !== '' && Number.isInteger(n) && n >= min && n <= max ? n : null;
  };
  const parsed = {
    batchRetries: parse(draft.batchRetries, 0, 3),
    liveRetries: parse(draft.liveRetries, 0, 3),
    batchSeconds: parse(draft.batchSeconds, 1, 3600),
    liveSeconds: parse(draft.liveSeconds, 1, 60),
  };
  const valid = Object.values(parsed).every((value) => value !== null);

  function submit() {
    if (!valid) return;
    const values: Partial<RetryBudget> = {
      batchRetries: parsed.batchRetries!,
      liveRetries: parsed.liveRetries!,
      batchBudgetMs: parsed.batchSeconds! * 1000,
      liveBudgetMs: parsed.liveSeconds! * 1000,
    };
    save.mutate(
      { values, etags: view.etags },
      {
        onSuccess: () => {
          toast.success('Retries saved. New requests use them within a minute.');
          onClose();
        },
      },
    );
  }

  const field = (key: keyof Draft, label: string, help: string, min: number, max: number) => (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={`${uid}-${key}`}>{label}</Label>
      <Input
        id={`${uid}-${key}`}
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        value={draft[key]}
        aria-invalid={parsed[key] === null}
        aria-describedby={`${uid}-${key}-help`}
        onChange={(event) => setDraft({ ...draft, [key]: event.target.value })}
      />
      <p id={`${uid}-${key}-help`} className={parsed[key] === null ? 'text-destructive text-sm' : 'text-muted-foreground text-xs'}>
        {parsed[key] === null ? `${label} must be a whole number from ${min} to ${max}.` : help}
      </p>
    </div>
  );

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Edit retries</DialogTitle>
          <DialogDescription>
            {scope === 'system' ? 'The platform budget every tenant inherits.' : 'The budget for your tenant. It replaces the platform budget.'}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          {field('batchRetries', 'Batch retries', 'Retries per candidate, after its first attempt.', 0, 3)}
          {field('batchSeconds', 'Batch time limit (s)', 'How long a batch request may keep starting attempts.', 1, 3600)}
          {field('liveRetries', 'Live retries', 'Retries per candidate on a path where a clinician is waiting.', 0, 3)}
          {field('liveSeconds', 'Live time limit (s)', 'How long a live request may keep starting attempts.', 1, 60)}
        </div>
        {save.error ? (
          <p role="alert" className="text-destructive text-sm">
            Nothing was saved. {save.error.message}
          </p>
        ) : null}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={!valid || save.isPending}>
            {save.isPending ? <Spinner /> : null}
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

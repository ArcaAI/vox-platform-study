'use client';

import { useId, useState } from 'react';
import { toast } from 'sonner';
import { SERVING_KINDS } from '@arcaai/types';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@arcaai/ui/components/shadcn/alert-dialog';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Checkbox } from '@arcaai/ui/components/shadcn/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@arcaai/ui/components/shadcn/dialog';
import { Input } from '@arcaai/ui/components/shadcn/input';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { Textarea } from '@arcaai/ui/components/shadcn/textarea';
import { toastResidencyError } from '@/shared/residency';
import { useDeleteVllmPool, usePutVllmPool } from '../api';
import type { VllmPoolChangeResponse, VllmPoolResidency, VllmPoolUpsertRequest } from '../api/types';
import { asVllmControlRefusal, type VllmControlRefusal } from './vllm-control-display';
import { VllmControlRefusalAlert } from './vllm-control-refusal';

const POOL_NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;

interface PoolValues {
  name: string;
  kinds: string[];
  budget: string;
  engines: string;
  reason: string;
}

function toValues(pool: VllmPoolResidency | null): PoolValues {
  return {
    name: pool?.pool ?? '',
    kinds: pool ? [...pool.acceptedKinds] : [],
    budget: pool ? String(pool.vramBudgetGiB) : '',
    engines: pool ? String(pool.maxResidentEngines) : '',
    reason: '',
  };
}

function nameError(values: PoolValues, creating: boolean): string | null {
  if (!creating || values.name === '') return null;
  return POOL_NAME.test(values.name) ? null : 'Lowercase letters, digits and hyphens; starts with a letter or digit.';
}

function budgetError(values: PoolValues): string | null {
  if (values.budget.trim() === '') return null;
  const budget = Number(values.budget);
  return Number.isFinite(budget) && budget > 0 ? null : 'The budget must be a number greater than 0.';
}

function enginesError(values: PoolValues): string | null {
  if (values.engines.trim() === '') return null;
  const engines = Number(values.engines);
  return Number.isInteger(engines) && engines >= 1 ? null : 'Max resident engines must be a whole number of at least 1.';
}

export interface VllmPoolFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** null = create a new pool. */
  pool: VllmPoolResidency | null;
  onSaved: (response: VllmPoolChangeResponse) => void;
}

/**
 * TASK-1165 AC-2 — create or edit one vLLM pool per field (kinds, budget, max engines, reason)
 * instead of the raw `vllm.pools` JSON. Pins and evictions stay with Load / Pin / Unload. A
 * capacity refusal stays in the dialog with its numbers; GPU_INVENTORY_UNAVAILABLE offers `force`
 * (audited), which needs a reason.
 */
export function VllmPoolFormDialog({ open, onOpenChange, pool, onSaved }: VllmPoolFormDialogProps) {
  const uid = useId();
  const put = usePutVllmPool();
  const creating = pool === null;
  const [values, setValues] = useState<PoolValues>(() => toValues(pool));
  const [refusal, setRefusal] = useState<VllmControlRefusal | null>(null);

  const nameErr = nameError(values, creating);
  const budgetErr = budgetError(values);
  const enginesErr = enginesError(values);
  const complete = values.name !== '' && values.kinds.length > 0 && values.budget.trim() !== '' && values.engines.trim() !== '';
  const valid = complete && !nameErr && !budgetErr && !enginesErr;
  const pending = put.isPending;
  const reason = values.reason.trim();

  function set<K extends keyof PoolValues>(key: K, value: PoolValues[K]) {
    setValues((current) => ({ ...current, [key]: value }));
    if (key !== 'reason') setRefusal(null);
  }

  function toggleKind(kind: string, checked: boolean) {
    set('kinds', checked ? SERVING_KINDS.filter((k) => k === kind || values.kinds.includes(k)) : values.kinds.filter((k) => k !== kind));
  }

  async function save(force: boolean) {
    setRefusal(null);
    const body: VllmPoolUpsertRequest = {
      acceptedKinds: values.kinds,
      vramBudgetGiB: Number(values.budget),
      maxResidentEngines: Number(values.engines),
      ...(force ? { force: true } : {}),
      ...(reason ? { reason } : {}),
    };
    try {
      const response = await put.mutateAsync({ pool: values.name, body });
      toast.success(
        response.capacity === 'forced'
          ? `Pool ${response.pool} saved without measuring GPU ${response.unavailableGpus.join(', ')}.`
          : `Pool ${response.pool} ${response.outcome === 'created' ? 'created' : 'saved'}.`,
      );
      onSaved(response);
      onOpenChange(false);
    } catch (error) {
      const named = asVllmControlRefusal(error);
      if (named) setRefusal(named);
      else toastResidencyError(error, `Couldn't save pool ${values.name}`);
    }
  }

  const title = creating ? 'New vLLM pool' : `Edit pool ${pool.pool}`;
  const field = (suffix: string) => `${uid}-${suffix}`;

  return (
    <Dialog open={open} onOpenChange={(next) => (pending ? undefined : onOpenChange(next))}>
      <DialogContent className="flex max-h-[90vh] flex-col gap-0 p-0 sm:max-w-md">
        <DialogHeader className="shrink-0 border-b p-4">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            Every replica of the pool may fill its budget with engines. A higher budget is checked against every GPU the pool is placed on.
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            if (valid && !pending) void save(false);
          }}
        >
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
            {creating ? (
              <div className="flex flex-col gap-2">
                <Label htmlFor={field('name')}>Pool name</Label>
                <Input
                  id={field('name')}
                  value={values.name}
                  onChange={(event) => set('name', event.target.value)}
                  disabled={pending}
                  autoComplete="off"
                  spellCheck={false}
                  className="font-mono"
                  aria-invalid={nameErr ? true : undefined}
                  aria-describedby={field('name-hint')}
                />
                <p id={field('name-hint')} className={nameErr ? 'text-destructive text-sm' : 'text-muted-foreground text-sm'}>
                  {nameErr ?? 'For example asr-gpu1. Placing it later needs a Service hope-vllm-<name> in the deployment repo.'}
                </p>
              </div>
            ) : null}

            <fieldset className="flex flex-col gap-2" disabled={pending}>
              <legend className="mb-2 text-sm font-medium">Accepted kinds</legend>
              <div className="flex flex-wrap gap-4">
                {SERVING_KINDS.map((kind) => (
                  <div key={kind} className="flex items-center gap-2">
                    <Checkbox id={field(`kind-${kind}`)} checked={values.kinds.includes(kind)} onCheckedChange={(checked) => toggleKind(kind, checked === true)} />
                    <Label htmlFor={field(`kind-${kind}`)} className="font-normal">
                      {kind}
                    </Label>
                  </div>
                ))}
              </div>
            </fieldset>

            <div className="flex flex-col gap-2">
              <Label htmlFor={field('budget')}>VRAM budget per replica (GiB)</Label>
              <Input
                id={field('budget')}
                type="number"
                min={0}
                step="any"
                inputMode="decimal"
                value={values.budget}
                onChange={(event) => set('budget', event.target.value)}
                disabled={pending}
                aria-invalid={budgetErr ? true : undefined}
                aria-describedby={budgetErr ? field('budget-error') : undefined}
              />
              {budgetErr ? (
                <p id={field('budget-error')} className="text-destructive text-sm">
                  {budgetErr}
                </p>
              ) : null}
            </div>

            <div className="flex flex-col gap-2">
              <Label htmlFor={field('engines')}>Max resident engines</Label>
              <Input
                id={field('engines')}
                type="number"
                min={1}
                step={1}
                inputMode="numeric"
                value={values.engines}
                onChange={(event) => set('engines', event.target.value)}
                disabled={pending}
                aria-invalid={enginesErr ? true : undefined}
                aria-describedby={enginesErr ? field('engines-error') : field('engines-hint')}
              />
              {enginesErr ? (
                <p id={field('engines-error')} className="text-destructive text-sm">
                  {enginesErr}
                </p>
              ) : (
                <p id={field('engines-hint')} className="text-muted-foreground text-sm">
                  Beyond it, the idle least-recently-used engine is evicted.
                </p>
              )}
            </div>

            {refusal ? <VllmControlRefusalAlert refusal={refusal} /> : null}

            <div className="flex flex-col gap-2">
              <Label htmlFor={field('reason')}>{refusal?.forceable ? 'Reason (required to apply without a capacity check)' : 'Reason (optional)'}</Label>
              <Textarea id={field('reason')} rows={2} value={values.reason} onChange={(event) => set('reason', event.target.value)} disabled={pending} />
              <p className="text-muted-foreground text-sm">Recorded on the audit event.</p>
            </div>
          </div>
          <DialogFooter className="shrink-0 flex-wrap items-center border-t p-4 sm:justify-end">
            <Button type="button" variant="outline" disabled={pending} onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            {refusal?.forceable ? (
              <Button type="button" variant="destructive" disabled={!valid || !reason || pending} onClick={() => void save(true)}>
                {pending ? <Spinner /> : null}
                Apply without a capacity check
              </Button>
            ) : null}
            <Button type="submit" disabled={!valid || pending}>
              {pending ? <Spinner /> : null}
              {creating ? 'Create pool' : 'Save pool'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export interface VllmPoolDeleteDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  pool: string;
  onDeleted: (response: VllmPoolChangeResponse) => void;
}

/** Delete a pool after a confirmation; POOL_IN_USE (placed, or pinning models) stays in the dialog. */
export function VllmPoolDeleteDialog({ open, onOpenChange, pool, onDeleted }: VllmPoolDeleteDialogProps) {
  const remove = useDeleteVllmPool();
  const [refusal, setRefusal] = useState<VllmControlRefusal | null>(null);
  const pending = remove.isPending;

  async function confirm() {
    setRefusal(null);
    try {
      const response = await remove.mutateAsync(pool);
      toast.success(`Pool ${pool} deleted.`);
      onDeleted(response);
      onOpenChange(false);
    } catch (error) {
      const named = asVllmControlRefusal(error);
      if (named) setRefusal(named);
      else toastResidencyError(error, `Couldn't delete pool ${pool}`);
    }
  }

  return (
    <AlertDialog open={open} onOpenChange={(next) => (pending ? undefined : onOpenChange(next))}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{`Delete pool ${pool}?`}</AlertDialogTitle>
          <AlertDialogDescription>
            It is removed from vllm.pools. A pool that is placed on a GPU or pins models cannot be deleted; remove its placement and pins first.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {refusal ? <VllmControlRefusalAlert refusal={refusal} /> : null}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
          {/* A plain button, not AlertDialogAction: a refusal must keep the dialog open. */}
          <Button variant="destructive" disabled={pending} onClick={() => void confirm()}>
            {pending ? <Spinner /> : null}
            Delete pool
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

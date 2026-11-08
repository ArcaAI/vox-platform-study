'use client';

import { useState } from 'react';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@arcaai/ui/components/shadcn/dialog';
import { Input } from '@arcaai/ui/components/shadcn/input';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { RadioGroup, RadioGroupItem } from '@arcaai/ui/components/shadcn/radio-group';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { ReasonField } from '@/shared/action-confirmations/reason-field';
import { useActionConfirmation } from '@/shared/action-confirmations/use-action-confirmation';
import { toastResidencyError } from '@/shared/residency';
import { useLoadVllmModel } from '../api';
import type { VllmPoolResidency, VllmResidencyChangeResponse } from '../api/types';
import { asVllmRefusal, vllmRefusalText, type VllmRefusal } from './vllm-residency-display';

const AUTO = '__auto__';

export interface VllmLoadDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  pools: VllmPoolResidency[];
  /** Opened from a model row: the slug is fixed and its pool pre-selected. */
  target?: { modelRef: string; pool: string } | null;
  onLoaded: (response: VllmResidencyChangeResponse) => void;
}

/**
 * Load a model on every replica of a vLLM pool (TASK-1164 AC-3). Declarative: the write pins the
 * model in `vllm.pools` and returns at once — the PANEL then waits for the replicas. A refusal
 * stays in the dialog, named (`VRAM_BUDGET_EXCEEDED`, `POOL_REQUIRED`, …).
 */
export function VllmLoadDialog({ open, onOpenChange, pools, target, onLoaded }: VllmLoadDialogProps) {
  const load = useLoadVllmModel();
  const [modelRef, setModelRef] = useState(target?.modelRef ?? '');
  const [pool, setPool] = useState(target?.pool ?? AUTO);
  const [reason, setReason] = useState('');
  const [refusal, setRefusal] = useState<VllmRefusal | null>(null);
  const policy = useActionConfirmation('modelResidency.load');

  const slug = modelRef.trim();
  const poolRequired = refusal?.code === 'POOL_REQUIRED' && pool === AUTO;
  const armed = slug.length > 0 && !poolRequired && policy.isSatisfied(reason, false);
  const pending = load.isPending;

  async function confirm() {
    setRefusal(null);
    try {
      const trimmed = reason.trim();
      const response = await load.mutateAsync({ modelRef: slug, ...(pool !== AUTO ? { pool } : {}), ...(trimmed ? { reason: trimmed } : {}) });
      onLoaded(response);
      onOpenChange(false);
    } catch (error) {
      const named = asVllmRefusal(error, slug);
      if (named) setRefusal(named);
      else toastResidencyError(error, `Couldn't load ${slug}`);
    }
  }

  const title = target ? `Load ${target.modelRef}` : 'Load a vLLM model';

  return (
    <Dialog open={open} onOpenChange={(next) => (pending ? undefined : onOpenChange(next))}>
      <DialogContent className="flex max-h-[90vh] flex-col gap-0 p-0 sm:max-w-md">
        <DialogHeader className="shrink-0 border-b p-4">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>Every replica of the pool loads it and keeps it resident.</DialogDescription>
        </DialogHeader>
        <form
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            if (armed && !pending) void confirm();
          }}
        >
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
            <div className="flex flex-col gap-2">
              <Label htmlFor="vllm-load-slug">Model slug</Label>
              <Input
                id="vllm-load-slug"
                value={modelRef}
                onChange={(event) => setModelRef(event.target.value)}
                readOnly={Boolean(target)}
                disabled={pending}
                autoComplete="off"
                spellCheck={false}
                className="font-mono"
                aria-describedby="vllm-load-slug-hint"
              />
              <p id="vllm-load-slug-hint" className="text-muted-foreground text-sm">
                The platform catalogue slug vLLM serves it under.
              </p>
            </div>
            {pools.length > 0 ? (
              <section className="flex flex-col gap-2" aria-labelledby="vllm-load-pool-h">
                <h3 id="vllm-load-pool-h" className="text-sm font-medium">
                  Pool
                </h3>
                <RadioGroup aria-labelledby="vllm-load-pool-h" value={pool} onValueChange={setPool} disabled={pending} className="gap-2">
                  {[AUTO, ...pools.map((candidate) => candidate.pool)].map((value) => (
                    <div key={value} className="flex items-center gap-2">
                      <RadioGroupItem id={`vllm-load-pool-${value}`} value={value} />
                      <Label htmlFor={`vllm-load-pool-${value}`} className="font-normal">
                        {value === AUTO ? "Automatic — the pool that accepts the model's kind" : value}
                      </Label>
                    </div>
                  ))}
                </RadioGroup>
              </section>
            ) : null}
            {refusal ? (
              <p role="alert" className="text-destructive text-sm">
                {vllmRefusalText(refusal)}
              </p>
            ) : null}
            <ReasonField actionId="modelResidency.load" value={reason} onChange={setReason} risky={false} disabled={pending} id="vllm-load-reason" />
          </div>
          <DialogFooter className="shrink-0 items-center border-t p-4 sm:justify-end">
            <Button type="button" variant="outline" disabled={pending} onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={!armed || pending}>
              {pending ? <Spinner /> : null}
              Load
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

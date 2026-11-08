'use client';

import { useState } from 'react';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@arcaai/ui/components/shadcn/dialog';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { ReasonField } from '@/shared/action-confirmations/reason-field';
import { useActionConfirmation } from '@/shared/action-confirmations/use-action-confirmation';
import { toastResidencyError } from '@/shared/residency';
import { useUnloadVllmModel } from '../api';
import type { VllmPoolModel, VllmResidencyChangeResponse } from '../api/types';
import { asVllmRefusal, vllmRefusalText, type VllmRefusal } from './vllm-residency-display';

export interface VllmUnloadDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  pool: string;
  model: VllmPoolModel;
  onUnloaded: (response: VllmResidencyChangeResponse) => void;
}

/**
 * Unload a model from every replica of a vLLM pool (TASK-1164 AC-4) — the same reason policy as
 * the per-service unload (`modelResidency.unload`): optional for an idle model, MANDATORY when the
 * unload is forced. A pinned model (known from the view, or refused 409 `ENGINE_PINNED` when the
 * view was stale) is offered "Force unload", which removes the pin in the same write.
 */
export function VllmUnloadDialog({ open, onOpenChange, pool, model, onUnloaded }: VllmUnloadDialogProps) {
  const unload = useUnloadVllmModel();
  const [reason, setReason] = useState('');
  const [refusal, setRefusal] = useState<VllmRefusal | null>(null);
  /** The gateway said pinned (409 `ENGINE_PINNED`) although the view did not — stays forced until the dialog closes. */
  const [serverPinned, setServerPinned] = useState(false);
  const force = model.pinned || serverPinned;
  const policy = useActionConfirmation('modelResidency.unload');
  const armed = policy.isSatisfied(reason, force);
  const pending = unload.isPending;

  async function confirm() {
    setRefusal(null);
    try {
      const trimmed = reason.trim();
      const response = await unload.mutateAsync({
        modelRef: model.modelRef,
        pool,
        ...(force ? { force: true } : {}),
        ...(trimmed ? { reason: trimmed } : {}),
      });
      onUnloaded(response);
      onOpenChange(false);
    } catch (error) {
      const named = asVllmRefusal(error, model.modelRef);
      if (named?.code === 'ENGINE_PINNED') setServerPinned(true);
      if (named) setRefusal(named);
      else toastResidencyError(error, `Couldn't unload ${model.modelRef}`);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (pending ? undefined : onOpenChange(next))}>
      <DialogContent className="flex max-h-[90vh] flex-col gap-0 p-0 sm:max-w-md">
        <DialogHeader className="shrink-0 border-b p-4">
          <DialogTitle>Unload {model.modelRef}</DialogTitle>
          <DialogDescription>vLLM pool {pool}</DialogDescription>
        </DialogHeader>
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
          {model.pinned ? (
            <p className="text-sm">{model.modelRef} is pinned. Force unload removes the pin and unloads it from every replica.</p>
          ) : (
            <p className="text-sm">Every replica of pool {pool} unloads it and frees its VRAM.</p>
          )}
          <p className="text-sm">It stays unloaded until it is loaded or pinned again. Requests that need it fail until then.</p>
          {refusal ? (
            <p role="alert" className="text-destructive text-sm">
              {vllmRefusalText(refusal)}
            </p>
          ) : null}
          <ReasonField actionId="modelResidency.unload" value={reason} onChange={setReason} risky={force} disabled={pending} id="vllm-unload-reason" />
        </div>
        <DialogFooter className="shrink-0 items-center border-t p-4 sm:justify-end">
          {force && !armed ? <span className="text-muted-foreground mr-auto text-xs">Enter a reason to enable force unload</span> : null}
          <Button variant="outline" disabled={pending} onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button variant="destructive" disabled={!armed || pending} onClick={() => void confirm()}>
            {pending ? <Spinner /> : null}
            {force ? 'Force unload' : 'Unload'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

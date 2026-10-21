'use client';

import { useState } from 'react';
import { IconPlayerStop } from '@tabler/icons-react';
import { toast } from 'sonner';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { GatewayError } from '@/shared/api';
import { ConfirmDialog } from '@/shared/confirm/confirm-dialog';
import { useCancelWorkflowRun } from '../api/hooks';

/**
 * F-07 — "Stop run" for a RUNNING run. Cancelling is a signal the interpreter acts on, so the
 * confirmation names what happens (work already done is kept, nothing further executes) and the
 * toast says "requested" rather than claiming the run has already stopped.
 */
export function StopRunButton({ slug, runId, status }: { slug: string; runId: string; status: string }) {
  const [open, setOpen] = useState(false);
  const cancel = useCancelWorkflowRun();
  if (status !== 'RUNNING') return null;

  async function handleConfirm() {
    try {
      await cancel.mutateAsync({ slug, runId });
      toast.success('Stop requested. The run will end shortly.');
      setOpen(false);
    } catch (error) {
      toast.error(error instanceof GatewayError ? error.message : 'Could not stop the run. Try again.');
    }
  }

  return (
    <>
      <Button type="button" variant="outline" onClick={() => setOpen(true)}>
        <IconPlayerStop aria-hidden />
        Stop run
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title="Stop this run?"
        description="Steps that already finished are kept. Nothing further will execute, and the run ends as canceled."
        confirmLabel="Stop the run"
        destructive
        isPending={cancel.isPending}
        onConfirm={handleConfirm}
      />
    </>
  );
}

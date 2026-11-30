'use client';

import { toast } from 'sonner';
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
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { GatewayError } from '@/shared/api';
import { useRetireInferenceEngine, type InferenceEngine } from '@/shared/ai-platform/inference-engines';

/** TASK-1188 F3 — `POST admin/inference-engines/:id/retire`, behind a confirmation that says what it does. */
export function RetireEngineDialog({ engine, onClose }: { engine: InferenceEngine | null; onClose: () => void }) {
  const retire = useRetireInferenceEngine();
  return (
    <AlertDialog open={engine !== null} onOpenChange={(open) => !open && !retire.isPending && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Retire {engine?.slug}?</AlertDialogTitle>
          <AlertDialogDescription>
            The connection it owns is disabled, and models on it stop being served. The engine leaves the list and stops being offered as a self-hosted choice.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={retire.isPending}>Cancel</AlertDialogCancel>
          <Button
            variant="destructive"
            disabled={retire.isPending}
            onClick={() => {
              if (!engine) return;
              retire.mutate(engine.id, {
                onSuccess: () => {
                  toast.success(`Engine ${engine.slug} retired`);
                  onClose();
                },
                onError: (error) => toast.error(error instanceof GatewayError ? error.message : 'Could not retire the engine.'),
              });
            }}
          >
            {retire.isPending ? (
              <>
                <Spinner /> Retiring…
              </>
            ) : (
              'Retire engine'
            )}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

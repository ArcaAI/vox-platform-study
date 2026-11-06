'use client';

import { useId, useState } from 'react';
import { IconCircleCheck, IconShieldLock } from '@tabler/icons-react';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@arcaai/ui/components/shadcn/dialog';
import { Input } from '@arcaai/ui/components/shadcn/input';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { DIALOG_SIZE_CLASS } from '@/shared/dialog/dialog-size';
import { useRecoverTenant } from '../api/hooks';
import { RESTORE_GAPS_NOTICE, type RecoveredTenant } from '../api/types';

export interface RecoverTenantDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  checkpointId: string;
  /** From the archive header, which is unverified. A hint only: the admin still types the key. */
  tenantKeyHint?: string | null;
}

/**
 * Re-creates a missing tenant from a READY checkpoint. Step-up: the admin's password and the
 * tenant key typed back. Rejections (400, 401, 409, 428) render in the dialog. On success the
 * dialog shows what no restore brings back and says to restore all categories next.
 */
export function RecoverTenantDialog({ open, onOpenChange, checkpointId, tenantKeyHint }: RecoverTenantDialogProps) {
  const recover = useRecoverTenant();
  const [password, setPassword] = useState('');
  const [typedKey, setTypedKey] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [recovered, setRecovered] = useState<RecoveredTenant | null>(null);
  const uid = useId();

  const armed = password.length > 0 && typedKey.trim().length > 0;

  function handleOpenChange(next: boolean) {
    if (!next) {
      setPassword('');
      setTypedKey('');
      setError(null);
      setRecovered(null);
      recover.reset();
    }
    onOpenChange(next);
  }

  function handleSubmit() {
    setError(null);
    recover.mutate(
      { checkpointId, body: { password, confirmationName: typedKey } },
      {
        onSuccess: (result) => {
          setPassword('');
          setRecovered(result);
        },
        onError: (mutationError) => setError(mutationError.message),
      },
    );
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className={DIALOG_SIZE_CLASS.sm}>
        {recovered ? (
          <>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <IconCircleCheck aria-hidden className="size-5" />
                Tenant recovered
              </DialogTitle>
              <DialogDescription>
                <span className="text-foreground font-medium">{recovered.tenantName}</span> (<span className="font-mono">{recovered.tenantKey}</span>) exists again with its
                original id and key. It has no data yet.
              </DialogDescription>
            </DialogHeader>
            <div role="status" className="flex flex-col gap-3 text-sm">
              <p>
                <span className="font-medium">Restore all categories next:</span> open the tenant&rsquo;s Checkpoints page and restore this checkpoint with every category
                ticked. The tenant stays empty until then.
              </p>
              <div className="flex flex-col gap-1">
                <p className="font-medium">A restore does not bring back</p>
                {recovered.notRestored.length > 0 ? (
                  <ul className="text-muted-foreground list-disc pl-5">
                    {recovered.notRestored.map((entry) => (
                      <li key={entry}>{entry}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-muted-foreground">Nothing was reported as missing.</p>
                )}
              </div>
              <p className="text-muted-foreground">{RESTORE_GAPS_NOTICE}</p>
            </div>
            <DialogFooter>
              <Button onClick={() => handleOpenChange(false)}>Done</Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <IconShieldLock aria-hidden className="text-destructive size-5" />
                Recover tenant
              </DialogTitle>
              <DialogDescription>
                Re-creates the missing tenant with its original id and key from this checkpoint. It does not restore any data: you restore all categories next.
              </DialogDescription>
            </DialogHeader>
            <div className="flex flex-col gap-4">
              <div className="flex flex-col gap-2">
                <Label htmlFor={`${uid}-password`}>Your password</Label>
                <Input id={`${uid}-password`} type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} />
              </div>
              <div className="flex flex-col gap-2">
                <Label htmlFor={`${uid}-key`}>
                  {tenantKeyHint ? (
                    <>
                      Type the tenant key <span className="font-mono font-medium">{tenantKeyHint}</span> to confirm
                    </>
                  ) : (
                    'Type the tenant key to confirm'
                  )}
                </Label>
                <Input id={`${uid}-key`} value={typedKey} onChange={(event) => setTypedKey(event.target.value)} autoComplete="off" />
              </div>
              {error ? (
                <p role="alert" className="text-destructive text-sm">
                  {error}
                </p>
              ) : null}
            </div>
            <DialogFooter>
              <Button variant="outline" disabled={recover.isPending} onClick={() => handleOpenChange(false)}>
                Cancel
              </Button>
              <Button disabled={!armed || recover.isPending} onClick={handleSubmit}>
                {recover.isPending ? <Spinner /> : null}
                Recover tenant
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

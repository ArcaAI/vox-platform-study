'use client';

import { useId, useState } from 'react';
import { IconAlertTriangle } from '@tabler/icons-react';
import { Alert, AlertDescription, AlertTitle } from '@arcaai/ui/components/shadcn/alert';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Checkbox } from '@arcaai/ui/components/shadcn/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@arcaai/ui/components/shadcn/dialog';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { CopyButton } from '@/shared/copy-button';
import { DIALOG_SIZE_CLASS } from '@/shared/dialog/dialog-size';

export interface ClientSecretResult {
  clientId: string;
  clientSecret: string;
  displayName: string;
  mode: 'created' | 'rotated';
}

function CredentialRow({ label, value, copyLabel }: { label: string; value: string; copyLabel: string }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-muted-foreground text-xs font-medium">{label}</span>
      <div className="bg-muted flex items-center gap-2 rounded-md p-3">
        <code className="min-w-0 flex-1 font-mono text-sm break-all">{value}</code>
        <CopyButton value={value} label={copyLabel} />
      </div>
    </div>
  );
}

/**
 * One-time credential dialog: the client secret from create/rotate is shown
 * exactly once — the caller clears it from state on close, so it can never be
 * reopened. "Done" arms only after the "I stored it" confirmation.
 */
export function ClientSecretDialog({ result, onClose }: { result: ClientSecretResult | null; onClose: () => void }) {
  const checkboxId = useId();
  const [stored, setStored] = useState(false);

  function handleOpenChange(open: boolean) {
    if (!open) {
      setStored(false);
      onClose();
    }
  }

  return (
    <Dialog open={result !== null} onOpenChange={handleOpenChange}>
      <DialogContent className={DIALOG_SIZE_CLASS.md}>
        <DialogHeader>
          <DialogTitle>{result?.mode === 'rotated' ? 'Client secret rotated' : 'Service account created'}</DialogTitle>
          <DialogDescription>
            Credentials for <span className="font-medium">{result?.displayName}</span>. Exchange them at{' '}
            <code className="font-mono">POST /api/v1/auth/service-token</code> for an <code className="font-mono">X-Service-Account-Token</code>.
          </DialogDescription>
        </DialogHeader>
        <Alert>
          <IconAlertTriangle aria-hidden />
          <AlertTitle>Store the secret now &mdash; it won&rsquo;t be shown again</AlertTitle>
          <AlertDescription>
            The platform cannot show this secret again. If it is lost, rotate the secret to issue a new one.
            {result?.mode === 'rotated' ? ' The previous secret keeps working only for the rotation overlap window.' : null}
          </AlertDescription>
        </Alert>
        <CredentialRow label="Client ID" value={result?.clientId ?? ''} copyLabel="Copy client ID" />
        <CredentialRow label="Client secret" value={result?.clientSecret ?? ''} copyLabel="Copy client secret" />
        <div className="flex items-center gap-2">
          <Checkbox id={checkboxId} checked={stored} onCheckedChange={(checked) => setStored(checked === true)} />
          <Label htmlFor={checkboxId} className="font-normal">
            I stored the client secret securely
          </Label>
        </div>
        <DialogFooter>
          <Button disabled={!stored} onClick={() => handleOpenChange(false)}>
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

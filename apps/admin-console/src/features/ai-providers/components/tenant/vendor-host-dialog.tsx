'use client';

import { useId, useState } from 'react';
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@arcaai/ui/components/shadcn/alert-dialog';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Checkbox } from '@arcaai/ui/components/shadcn/checkbox';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { StatusBadge } from '@arcaai/ui/components/shared/status-badge';
import { vendorLabelOfHost } from './endpoint-problems';

/**
 * The acknowledgement a known cloud vendor's host needs before it is saved as self-hosted (contract:
 * "an explicit acknowledgement of that exact host"). The gateway stores the acknowledged host and
 * re-checks it against the address, so the tick names the host exactly. Adding it as a cloud account
 * is the recommended way out.
 */
export function VendorHostDialog({
  host,
  tenantLabel,
  pending,
  onCancel,
  onSaveAsSelfHosted,
  onAddAsCloud,
}: {
  /** The host to acknowledge; `null` = closed. */
  host: string | null;
  tenantLabel: string;
  pending: boolean;
  onCancel: () => void;
  onSaveAsSelfHosted: (host: string) => void;
  onAddAsCloud: (host: string) => void;
}) {
  const id = useId();
  const [ticked, setTicked] = useState(false);
  const label = host ? vendorLabelOfHost(host) : 'a cloud vendor';

  function close() {
    setTicked(false);
    onCancel();
  }

  return (
    <AlertDialog open={host !== null} onOpenChange={(open) => !open && !pending && close()}>
      <AlertDialogContent className="sm:max-w-lg">
        <AlertDialogHeader>
          <AlertDialogTitle>This address belongs to {label}</AlertDialogTitle>
          <AlertDialogDescription>
            <span className="font-mono">{host}</span> is run in the vendor’s cloud. Saved as a self-hosted endpoint, it would receive raw patient data with
            no pseudonymization.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="flex flex-col gap-3 text-sm">
          <div className="flex flex-col gap-1 rounded-md border p-3">
            <StatusBadge label="Recommended" colorRole="success" className="w-fit" />
            <p>Add it as your own cloud account instead. HOPE then sends it pseudonymized text, without names or record numbers.</p>
          </div>
          <span className="flex items-start gap-2">
            <Checkbox id={`${id}-ack`} checked={ticked} onCheckedChange={(checked) => setTicked(checked === true)} />
            <Label htmlFor={`${id}-ack`} className="font-normal">
              I confirm {host} is approved by {tenantLabel} to receive raw patient data.
            </Label>
          </span>
          {!ticked ? <p className="text-muted-foreground text-xs">Tick the box to save as self-hosted. Your confirmation is recorded with your name.</p> : null}
        </div>
        <AlertDialogFooter className="gap-2">
          <Button variant="ghost" onClick={close} disabled={pending}>
            Cancel
          </Button>
          <Button
            variant="outline"
            disabled={!ticked || pending || host === null}
            onClick={() => {
              setTicked(false);
              if (host !== null) onSaveAsSelfHosted(host);
            }}
          >
            Save as self-hosted
          </Button>
          <Button
            onClick={() => {
              setTicked(false);
              if (host !== null) onAddAsCloud(host);
            }}
            disabled={pending}
          >
            Add as cloud account
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

'use client';

/**
 * TASK-1080 F-10 — confirming a Publish from a version row. Publishing FREEZES the version (it can
 * no longer be edited — changes go to a new draft) and, unless the admin says otherwise, makes it the
 * version the slug serves. The activation copy is the same consequence `ActivateVersionDialog`
 * names, so the two dialogs cannot describe one pointer move in two ways.
 */
import { useId, useState } from 'react';
import { Label, Switch } from '@arcaai/ui';
import { ConfirmDialog } from '@/shared/confirm/confirm-dialog';

export interface PublishVersionDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  itemLabel: string;
  slug: string;
  versionNumber: number;
  currentActiveVersionNumber: number | null;
  isPending?: boolean;
  onConfirm: (activate: boolean) => void | Promise<void>;
}

export function PublishVersionDialog({ open, onOpenChange, itemLabel, slug, versionNumber, currentActiveVersionNumber, isPending, onConfirm }: PublishVersionDialogProps) {
  const [activate, setActivate] = useState(true);
  const switchId = useId();
  const demoted = currentActiveVersionNumber;
  const consequences = activate
    ? [
        `v${versionNumber} becomes the active version of “${itemLabel}”.`,
        demoted === null
          ? 'No version is active today, so this is the first version this lineage will serve.'
          : `v${demoted} stops serving. It stays published and can be activated again at any time.`,
        `Every run and assignment of ${slug} follows the active version.`,
      ]
    : [
        `v${versionNumber} is published but does not serve.`,
        demoted === null ? `No version of ${slug} is active, so the slug keeps resolving to nothing.` : `v${demoted} keeps serving every run of ${slug}.`,
        'You can activate it later from this list.',
      ];

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Publish v${versionNumber}?`}
      description={`Publishing freezes v${versionNumber}: it can no longer be edited, and changes go to a new draft.`}
      body={
        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-2">
            <Switch id={switchId} checked={activate} onCheckedChange={setActivate} disabled={isPending} />
            <Label htmlFor={switchId}>{`Make v${versionNumber} the active version`}</Label>
          </div>
          <ul className="flex list-disc flex-col gap-1 pl-5">
            {consequences.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      }
      confirmLabel={`Publish v${versionNumber}`}
      isPending={isPending}
      onConfirm={() => onConfirm(activate)}
    />
  );
}

'use client';

import { IconAlertTriangle, IconInfoCircle } from '@tabler/icons-react';
import { Alert, AlertDescription, AlertTitle } from '@arcaai/ui/components/shadcn/alert';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { GatewayError } from '@/shared/api';

/**
 * Optimistic-concurrency error strip (frame 08): a version conflict (412)
 * offers reload and optional overwrite; a missing precondition (428) signals a
 * stale tab / client bug — refresh. Copy is plain language: no HTTP status
 * lines reach the admin (TASK-1080 F34).
 *
 * `editsKept` is the CALLER's promise that reloading preserves the admin's
 * unsaved edits. It defaults to false so the strip never claims it unless the
 * form really does rebase; callers that remount on reload must not pass it.
 * Renders nothing for other errors (the form's own error handling applies).
 */
export function OccConflictAlert({
  error,
  onReload,
  onOverwrite,
  editsKept = false,
}: {
  error: unknown;
  onReload: () => void;
  onOverwrite?: () => void;
  editsKept?: boolean;
}) {
  if (!(error instanceof GatewayError)) return null;

  if (error.isVersionConflict) {
    return (
      <Alert variant="destructive">
        <IconAlertTriangle aria-hidden />
        <AlertTitle>This was changed by someone else after you opened it</AlertTitle>
        <AlertDescription>
          <p>
            {editsKept
              ? 'Your unsaved edits are kept. Reload the latest version, then compare before saving over it.'
              : 'Reload the latest version to see what changed. Saving without reloading would overwrite their work.'}
          </p>
          <div className="mt-2 flex gap-2">
            <Button variant="outline" size="sm" onClick={onReload}>
              Reload latest
            </Button>
            {onOverwrite ? (
              <Button variant="destructive" size="sm" onClick={onOverwrite}>
                Overwrite anyway
              </Button>
            ) : null}
          </div>
        </AlertDescription>
      </Alert>
    );
  }

  if (error.isMissingPrecondition) {
    return (
      <Alert>
        <IconInfoCircle aria-hidden />
        <AlertTitle>This page is out of date</AlertTitle>
        <AlertDescription>
          This tab is out of sync with the server, so the save was not sent. Refresh the page and try again.
        </AlertDescription>
      </Alert>
    );
  }

  return null;
}

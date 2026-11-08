'use client';

import { IconAlertTriangle, IconRefresh } from '@tabler/icons-react';
import { Alert, AlertDescription, AlertTitle } from '@arcaai/ui/components/shadcn/alert';
import { Button } from '@arcaai/ui/components/shadcn/button';

/** An inline error for one Runtime section: what failed, why, and Try again. */
export function RuntimeInlineError({ title, error, onRetry }: { title: string; error: unknown; onRetry: () => void }) {
  const detail = error instanceof Error && error.message ? error.message : 'The request failed.';
  return (
    <Alert variant="destructive">
      <IconAlertTriangle aria-hidden />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>
        <p>{detail}</p>
        <Button variant="outline" size="sm" onClick={onRetry}>
          <IconRefresh aria-hidden />
          Try again
        </Button>
      </AlertDescription>
    </Alert>
  );
}

'use client';

import { IconAlertTriangle } from '@tabler/icons-react';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@arcaai/ui/components/shadcn/empty';

export default function ProvidersError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <IconAlertTriangle aria-hidden />
        </EmptyMedia>
        <EmptyTitle>Providers didn’t load</EmptyTitle>
        <EmptyDescription>Something went wrong while loading this page. Try again.</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button variant="outline" onClick={() => reset()}>
          Try again
        </Button>
      </EmptyContent>
    </Empty>
  );
}

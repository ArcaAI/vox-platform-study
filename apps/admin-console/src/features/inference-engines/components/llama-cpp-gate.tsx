'use client';

import { IconServer2 } from '@tabler/icons-react';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@arcaai/ui/components/shadcn/empty';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import Link from 'next/link';
import { engineHasType, useInferenceEngines } from '@/shared/ai-platform/inference-engines';

/**
 * TASK-1188 OD-7 — `/ai-services/llama-cpp` forwards to the llama.cpp provider page only while an
 * engine of type `llama-cpp` is registered; otherwise it says so. (It has no rail entry.)
 */
export function LlamaCppGate() {
  const router = useRouter();
  const engines = useInferenceEngines();
  const registered = engines.data ? engineHasType(engines.data, 'llama-cpp') : false;

  useEffect(() => {
    if (registered) router.replace('/ai-providers/llama-cpp');
  }, [registered, router]);

  if (engines.isPending || registered) {
    return (
      <div role="status" aria-label="Loading inference engines" className="flex flex-col gap-2">
        <Skeleton className="h-8 w-52" />
        <Skeleton className="h-24 w-full" />
      </div>
    );
  }
  return (
    <Empty>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <IconServer2 aria-hidden />
        </EmptyMedia>
        <EmptyTitle>llama.cpp is not registered</EmptyTitle>
        <EmptyDescription>
          {engines.isError ? 'The registered engines didn’t load.' : 'No llama.cpp engine is registered, so there is nothing to show here.'}
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button asChild variant="outline">
          <Link href="/inference-engines">View inference engines</Link>
        </Button>
      </EmptyContent>
    </Empty>
  );
}

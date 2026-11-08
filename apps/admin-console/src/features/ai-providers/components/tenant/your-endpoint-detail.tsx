'use client';

import type { ResolvedProviderScope } from '../use-provider-scope';

/** PLACEHOLDER — lane W5-C1-T builds this screen. */
export function YourEndpointDetail({ id, scope }: { id: string; scope: ResolvedProviderScope; initialTab?: string }) {
  return (
    <p>
      {id} · {scope.label}
    </p>
  );
}

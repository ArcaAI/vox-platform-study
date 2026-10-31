'use client';

import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { useSession } from '@/shared/auth/hooks';
import { PersonaControl } from './persona-control';

/**
 * TASK-1109 — the session-backed persona/impersonation chip (who the
 * playground acts as), pinned in every `PlaygroundFrame` header. It
 * self-fetches the session rather than receiving it from a server layout.
 */
export function PlaygroundIdentity() {
  const { data: session } = useSession();

  if (!session) {
    return <Skeleton className="h-9 w-64" />;
  }

  return <PersonaControl session={session} />;
}

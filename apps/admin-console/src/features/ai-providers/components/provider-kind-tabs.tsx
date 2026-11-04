'use client';

import type { ReactNode } from 'react';
import { parseAsString, useQueryState } from 'nuqs';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@arcaai/ui/components/shadcn/tabs';

/** What kind of provider this is: a server somebody runs (Self-hosted), or a vendor's account (Cloud). */
export type ProviderKind = 'self-hosted' | 'cloud';

const KINDS: readonly ProviderKind[] = ['self-hosted', 'cloud'];

/**
 * TASK-1150 AC-34 — the FIRST choice on `/ai-providers`: Self-hosted or Cloud. The service comes
 * second, inside each half (`?psvc=`, unchanged), so a deep link to a service still lands on it.
 *
 * Only the chosen half is mounted. A tenant looking at Cloud makes no Self-hosted reads, and the
 * other way round.
 *
 * `defaultKind` is per view: the tenant screen opens on Cloud (the cards it has always opened on),
 * the platform screen on Self-hosted (the built-in services it has always led with, TASK-932).
 */
export function ProviderKindTabs({ defaultKind, selfHosted, cloud }: { defaultKind: ProviderKind; selfHosted: ReactNode; cloud: ReactNode }) {
  const [kindParam, setKindParam] = useQueryState('ptype', parseAsString.withDefault(defaultKind));
  const kind = (KINDS as readonly string[]).includes(kindParam) ? (kindParam as ProviderKind) : defaultKind;

  return (
    <Tabs className="flex min-h-0 flex-1 flex-col gap-4" value={kind} onValueChange={(next) => void setKindParam(next === defaultKind ? null : next)}>
      <TabsList aria-label="Provider type">
        <TabsTrigger value="self-hosted">Self-hosted</TabsTrigger>
        <TabsTrigger value="cloud">Cloud</TabsTrigger>
      </TabsList>
      <TabsContent value="self-hosted">{selfHosted}</TabsContent>
      <TabsContent value="cloud">{cloud}</TabsContent>
    </Tabs>
  );
}

'use client';

/**
 * TASK-1142 AC-7: one column tree, two layouts.
 *
 * Below `md` the columns sit in tab panels; from `md` in resizable panels. Those are different React
 * parents, so rendering a column directly inside either would remount it on rotation: the live
 * column's elapsed timer would restart mid-recording and half-typed forms would be lost. Instead each
 * column is portalled into a stable DOM host from a fixed spot in the workspace, and the active layout
 * only decides which {@link ColumnSlot} holds that host. The React tree never changes shape.
 */

import { useLayoutEffect, useRef, useState } from 'react';

export const SCRIBE_COLUMNS = [
  { id: 'consultations', label: 'Consultations' },
  { id: 'live', label: 'Live' },
  { id: 'note', label: 'Note' },
  { id: 'attention', label: 'Attention' },
] as const;

export type ScribeColumnId = (typeof SCRIBE_COLUMNS)[number]['id'];

/** One stable host per column. Client-only: the workspace mounts after hydration (`SdkBoundary`). */
export function useColumnHosts(): Record<ScribeColumnId, HTMLElement> {
  const [hosts] = useState(() => {
    const createHost = () => {
      const host = document.createElement('div');
      host.className = 'h-full min-h-0';
      return host;
    };
    return { consultations: createHost(), live: createHost(), note: createHost(), attention: createHost() };
  });
  return hosts;
}

/**
 * The place in the active layout that holds a column's host. A layout swap commits as one step: the
 * old slot releases the host and the new slot adopts it before the browser paints.
 */
export function ColumnSlot({ host }: { host: HTMLElement }) {
  const slotRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    slotRef.current?.appendChild(host);
    return () => host.remove();
  }, [host]);

  return <div ref={slotRef} className="h-full min-h-0" />;
}

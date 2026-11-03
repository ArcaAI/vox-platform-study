'use client';

import { useEffect, useState } from 'react';

/** The clock the live views read, ticking once a second. `frozenAt` stops it, for a pause. */
export function useNow(frozenAt: number | null = null): number {
  const [now, setNow] = useState(() => Date.now());
  const frozen = frozenAt !== null;
  useEffect(() => {
    if (frozen) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [frozen]);
  return frozenAt ?? now;
}

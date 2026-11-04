'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

const DEFAULT_WINDOW_MS = 10_000;

/**
 * What a polite live region should say. A busy tenant changes state many times a minute, so one message
 * goes out per window: the first at once, the rest held and said once, as a count with the latest.
 */
export function useLiveAnnouncer(windowMs: number = DEFAULT_WINDOW_MS): { message: string; announce: (text: string) => void } {
  const [message, setMessage] = useState('');
  const lastSaidAt = useRef<number | null>(null);
  const held = useRef<{ count: number; latest: string } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const say = useCallback((text: string) => {
    lastSaidAt.current = Date.now();
    // A live region stays silent when its text does not change.
    setMessage((previous) => (previous === text ? `${text} ` : text));
  }, []);

  const announce = useCallback(
    (text: string) => {
      const sinceLast = lastSaidAt.current === null ? windowMs : Date.now() - lastSaidAt.current;
      if (sinceLast >= windowMs && !timer.current) {
        say(text);
        return;
      }
      held.current = { count: (held.current?.count ?? 0) + 1, latest: text };
      timer.current ??= setTimeout(() => {
        timer.current = null;
        const burst = held.current;
        held.current = null;
        if (burst) say(burst.count === 1 ? burst.latest : `${burst.count} more updates. Latest: ${burst.latest}`);
      }, windowMs - sinceLast);
    },
    [say, windowMs],
  );

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    },
    [],
  );

  return { message, announce };
}
